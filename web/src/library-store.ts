import { clear, createStore, delMany, get, getMany, keys, set, setMany } from 'idb-keyval'
import type { ListId, Profile, ProfileId, Recipe, RecipeId, RecipeImage, RecipeList, UserData } from '../../shared/recipe'
import { isAuthError, RateLimitError, type LibrarySource, type Snapshot, type TreeSnapshot, type Write } from './source'

import { isListId, isRecipeId, listPath, listTitle, newListId, parseList, parseProfiles, profileFile, userPath } from './profiles'

export type SyncStatus =
  | { kind: 'idle' }
  | { kind: 'syncing' }
  | { kind: 'synced'; at: number }
  | { kind: 'offline'; since: number }
  | { kind: 'rateLimited'; until: number }
  | { kind: 'authError' }
  | { kind: 'error'; message: string }

interface Catalogue {
  snapshot: Snapshot
  recipes: Recipe[]
  profiles: Profile[] | null
  users: Map<ProfileId, Record<string, UserData>>
  lists: Map<ProfileId, RecipeList[]>
  images: Record<string, Blob>
}

interface LibraryState {
  catalogue: Catalogue | null
  deviceId: ProfileId | null
  previewId: ProfileId | null
  outbox: ReadonlyMap<string, Write>
  status: SyncStatus
}

interface StoredLibrary {
  snapshot: Snapshot | undefined
  tree?: TreeSnapshot
  outbox: Map<string, Write>
}

const database = createStore('przepisy', 'library')
const blobKey = (sha: string) => 'blob:' + sha
const photoLimit = 6
const imageBatchMs = 50
const retryDelayMs = 3_000

type JsonFile = { sha: string; parse: (text: string) => unknown }
const parsedOrNull = <T,>(parse: (input: unknown) => T) => (text: string) => {
  try { return parse(JSON.parse(text)) } catch { return null }
}

export function deviceProfile(state: LibraryState) {
  return state.catalogue?.profiles?.find(({ id }) => id === state.deviceId)
}

export function visibleProfiles(state: LibraryState) {
  const own = deviceProfile(state)
  return own?.role === 'admin' ? state.catalogue?.profiles ?? [] : own ? [own] : []
}

export function viewingProfile(state: LibraryState) {
  return visibleProfiles(state).find(({ id }) => id === state.previewId) ?? deviceProfile(state)
}

export function canEdit(state: LibraryState, profile = viewingProfile(state)?.id) {
  const own = deviceProfile(state)
  return !!own && own.id === profile && viewingProfile(state)?.id === own.id
}

export function pendingUser(state: LibraryState, id: RecipeId) {
  const profile = viewingProfile(state)
  const pending = profile && state.outbox.get(userPath(profile.id, id))
  return pending?.kind === 'user' ? pending.data : undefined
}

export function userFor(state: LibraryState, id: RecipeId, profile = viewingProfile(state)?.id): UserData {
  const pending = profile && state.outbox.get(userPath(profile, id))
  return (pending?.kind === 'user' ? pending.data : profile && state.catalogue?.users.get(profile)?.[id]) ?? {
    schema: 1, id, favorite: false, rating: null, note: '', cookedOn: [], updatedAt: '',
  }
}

export function recipePhoto({ catalogue }: LibraryState, { image }: Recipe): { blob?: Blob } | undefined {
  if (!image || !catalogue?.snapshot[image.path]) return undefined
  return { blob: catalogue.images[image.path] }
}

export function listsFor(state: LibraryState, profile = viewingProfile(state)?.id): RecipeList[] {
  if (!profile) return []
  const lists = new Map(state.catalogue?.lists.get(profile)?.map((list) => [list.id, list]))
  const prefix = 'profiles/' + profile + '/lists/'
  for (const [path, pending] of state.outbox) {
    if (!path.startsWith(prefix)) continue
    if (pending.kind === 'list') lists.set(pending.data.id, pending.data)
    if (pending.kind === 'delete') {
      const id = path.slice(prefix.length, -5)
      if (isListId(id)) lists.delete(id)
    }
  }
  return [...lists.values()].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
}

export class LibraryStore {
  private state: LibraryState
  private readonly listeners = new Set<() => void>()
  private hydrated?: Promise<void>
  private active?: Promise<boolean>
  private persistence = Promise.resolve()
  private paused = false
  private stopped = false
  private offlineSince?: number
  private tree?: TreeSnapshot
  private limitedUntil?: number
  private retryTimer?: ReturnType<typeof setTimeout>
  private readonly photoInterests = new Set<{ image: RecipeImage }>()
  private readonly photoReads = new Map<string, Promise<void>>()
  private readonly failedPhotos = new Set<string>()
  private photoBatch = new Map<string, Blob>()
  private photoBatchTimer?: ReturnType<typeof setTimeout>
  private photoWakeTimer?: ReturnType<typeof setTimeout>

  constructor(
    private readonly source: Promise<LibrarySource>,
    private readonly namespace: string,
    private readonly online = () => navigator.onLine,
    deviceId: ProfileId | null = null,
  ) {
    this.state = { catalogue: null, deviceId, previewId: null, outbox: new Map(), status: { kind: 'idle' } }
  }

  getState = () => this.state

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private publish(patch: Partial<LibraryState>) {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach((listener) => listener())
  }

  private async readJson(files: JsonFile[], allowFetch: boolean) {
    const keys = files.map(({ sha }) => blobKey(sha))
    const values = await getMany<unknown>(keys, database)
    const missing = new Map<string, JsonFile>()
    files.forEach((file, index) => {
      if (values[index] === undefined) missing.set(file.sha, file)
    })
    if (!missing.size) return values
    if (!allowFetch) throw new Error('Niekompletna pamięć podręczna.')
    const texts = await (await this.source).readTexts([...missing.keys()])
    const fetched = new Map<string, unknown>()
    for (const [sha, { parse }] of missing) {
      const text = texts.get(sha)
      if (text === undefined) throw new Error('Brak pliku ' + sha + '.')
      fetched.set(sha, parse(text))
    }
    await setMany([...fetched].map(([sha, value]) => [blobKey(sha), value]), database)
    return files.map(({ sha }, index) => values[index] === undefined ? fetched.get(sha) : values[index])
  }

  private async readCatalogue(snapshot: Snapshot, allowFetch: boolean): Promise<Catalogue> {
    const profileSha = snapshot[profileFile]
    const recipeFiles = Object.entries(snapshot).filter(([path]) => /^recipes\/[^/]+\.json$/.test(path))
    const recipeJson = recipeFiles.map(([, sha]) => ({ sha, parse: JSON.parse }))
    let configuration = profileSha ? await get<ReturnType<typeof parseProfiles>>(blobKey(profileSha), database) : null
    let recipes: Recipe[] | undefined
    if (profileSha && configuration === undefined) {
      const [profile, ...ordered] = await this.readJson([
        { sha: profileSha, parse: parsedOrNull(parseProfiles) }, ...recipeJson,
      ], allowFetch)
      configuration = profile as ReturnType<typeof parseProfiles>
      recipes = ordered as Recipe[]
    }
    const profiles = configuration?.profiles ?? null
    const own = profiles?.find(({ id }) => id === this.state.deviceId)
    const allowed = new Map((own?.role === 'admin' ? profiles ?? [] : own ? [own] : []).map(({ id }) => [
      'profiles/' + id + '/', id,
    ]))
    const scoped: Snapshot = {}
    const reads: (JsonFile & { use: (value: unknown) => void })[] = []
    const users = new Map<ProfileId, Record<string, UserData>>()
    const lists = new Map<ProfileId, RecipeList[]>()
    for (const [path, sha] of Object.entries(snapshot)) {
      if (path === profileFile || /^images\//.test(path)) scoped[path] = sha
      if (/^recipes\/[^/]+\.json$/.test(path)) {
        scoped[path] = sha
      }
      const match = /^(profiles\/[^/]+\/)(user|lists)\/([^/]+)\.json$/.exec(path)
      const profile = match && allowed.get(match[1])
      if (!match || !profile) continue
      const [, , folder, id] = match
      if (folder === 'user' && isRecipeId(id)) {
        scoped[path] = sha
        const data = users.get(profile) ?? {}
        users.set(profile, data)
        reads.push({ sha, parse: JSON.parse, use: (value) => { data[id] = value as UserData } })
      }
      if (folder === 'lists' && isListId(id)) {
        scoped[path] = sha
        const entries = lists.get(profile) ?? []
        lists.set(profile, entries)
        reads.push({ sha, parse: parsedOrNull(parseList), use: (value) => {
          const list = value as ReturnType<typeof parseList>
          if (list?.id === id) entries.push(list)
        } })
      }
    }
    const newRecipes = recipes ? [] : recipeJson
    const values = await this.readJson([...newRecipes, ...reads], allowFetch)
    reads.forEach(({ use }, index) => use(values[index + newRecipes.length]))
    return { snapshot: scoped, profiles, recipes: recipes ?? values.slice(0, newRecipes.length) as Recipe[], users, lists, images: {} }
  }

  private async readCachedImages(catalogue: Catalogue) {
    const files = new Map<string, string[]>()
    for (const { image } of catalogue.recipes) {
      const sha = image && catalogue.snapshot[image.path]
      if (!image || !sha) continue
      const paths = files.get(sha) ?? []
      paths.push(image.path)
      files.set(sha, paths)
    }
    const previous = this.state.catalogue
    const missing: [string, string[]][] = []
    for (const [sha, paths] of files) {
      const blob = paths.map((path) => previous?.snapshot[path] === sha ? previous.images[path] : undefined).find(Boolean)
      if (blob) for (const path of paths) catalogue.images[path] = blob
      else missing.push([sha, paths])
    }
    if (!missing.length) return
    const blobs = await getMany<Blob>(missing.map(([sha]) => blobKey(sha)), database)
    missing.forEach(([, paths], index) => {
      const blob = blobs[index]
      if (blob) for (const path of paths) catalogue.images[path] = blob
    })
  }

  requestPhoto(image: RecipeImage) {
    const interest = { image }
    this.photoInterests.add(interest)
    this.drainPhotos()
    return () => { this.photoInterests.delete(interest) }
  }

  private drainPhotos() {
    if (!this.photoInterests.size || this.paused || this.stopped || this.active || !this.online() || this.limitedUntil !== undefined) return
    void this.source.then((source) => {
      const { catalogue } = this.state
      if (!catalogue || this.paused || this.stopped || this.active || !this.online() || this.limitedUntil !== undefined) return
      for (const { image: { path, mime } } of this.photoInterests) {
        if (this.photoReads.size >= photoLimit) break
        const sha = catalogue.snapshot[path]
        if (!sha || catalogue.images[path] || this.photoReads.has(sha) || this.photoBatch.has(sha) || this.failedPhotos.has(sha)) continue
        const until = source.photosPausedUntil ?? 0
        if (until > Date.now()) {
          this.photoWakeTimer ??= setTimeout(() => {
            this.photoWakeTimer = undefined
            this.drainPhotos()
          }, until - Date.now() + retryDelayMs)
          break
        }
        const read = this.fetchPhoto(source, sha, mime)
        this.photoReads.set(sha, read)
      }
    }, () => {})
  }

  private async fetchPhoto(source: LibrarySource, sha: string, mime: RecipeImage['mime']) {
    try {
      const blob = new Blob([await source.readBlob(sha)], { type: mime })
      await set(blobKey(sha), blob, database)
      this.photoBatch.set(sha, blob)
      this.photoBatchTimer ??= setTimeout(() => {
        this.photoBatchTimer = undefined
        const { catalogue } = this.state
        const batch = this.photoBatch
        this.photoBatch = new Map()
        if (!catalogue || this.paused || this.stopped) return
        const images = { ...catalogue.images }
        for (const { image } of catalogue.recipes) {
          const blob = image && batch.get(catalogue.snapshot[image.path])
          if (image && blob) images[image.path] = blob
        }
        this.publish({ catalogue: { ...catalogue, images } })
      }, imageBatchMs)
    } catch (error) {
      if (error instanceof RateLimitError) this.failed(error)
      else this.failedPhotos.add(sha)
    } finally {
      this.photoReads.delete(sha)
      this.drainPhotos()
    }
  }

  private hydrate() {
    this.hydrated ??= (async () => {
      const saved = await get<StoredLibrary>(this.namespace, database)
      if (!saved) return
      this.publish({ outbox: saved.outbox })
      this.tree = saved.tree
      if (saved.snapshot) {
        const catalogue = await this.readCatalogue(saved.snapshot, false).catch(() => null)
        if (catalogue) {
          await this.readCachedImages(catalogue)
          this.publish({ catalogue })
        }
      }
    })()
    return this.hydrated
  }

  private persist() {
    const saved: StoredLibrary = {
      snapshot: this.state.catalogue?.snapshot,
      tree: this.tree,
      outbox: new Map(this.state.outbox),
    }
    const write = this.persistence.then(() => set(this.namespace, saved, database))
    this.persistence = write.catch(() => {})
    return write
  }

  view(profile: ProfileId | null) {
    const own = deviceProfile(this.state)
    if (!profile || profile === own?.id) {
      this.publish({ previewId: null })
      if (this.state.outbox.size) void this.sync()
    } else if (own?.role === 'admin' && visibleProfiles(this.state).some(({ id }) => id === profile)) {
      this.publish({ previewId: profile })
    }
  }

  private async queue(path: string, write: Write) {
    const outbox = new Map(this.state.outbox)
    outbox.set(path, write)
    this.publish({ outbox })
    try {
      await this.persist()
      await this.sync()
    } catch (error) {
      this.failed(error)
    }
  }

  async edit(id: RecipeId, change: Partial<Pick<UserData, 'favorite' | 'rating' | 'note' | 'cookedOn'>>) {
    const profile = this.state.deviceId
    if (this.paused || !profile || !canEdit(this.state, profile)) return
    const data = { ...userFor(this.state, id), ...change, updatedAt: new Date().toISOString() }
    await this.queue(userPath(profile, id), { kind: 'user', data })
  }

  async saveList(profile: ProfileId, draft: { title: string; recipeIds?: RecipeId[]; id?: ListId }): Promise<{ id: ListId; error?: never } | { id?: never; error: string }> {
    if (this.paused || !canEdit(this.state, profile)) return { error: 'Profil jest dostępny tylko do podglądu.' }
    const lists = listsFor(this.state, profile)
    const existing = lists.find(({ id }) => id === draft.id)
    if (draft.id && !existing) return { error: 'Lista jest już niedostępna.' }
    const checked = listTitle(draft.title, lists, draft.id)
    if (checked.error !== undefined) return { error: checked.error }
    const now = new Date().toISOString()
    let id = draft.id ?? newListId()
    while (!draft.id && lists.some((list) => list.id === id)) id = newListId()
    const data: RecipeList = {
      schema: 1, id, title: checked.title, recipeIds: [...new Set(draft.recipeIds ?? existing?.recipeIds ?? [])],
      createdAt: existing?.createdAt ?? now, updatedAt: now,
    }
    void this.queue(listPath(profile, id), { kind: 'list', data })
    return { id }
  }

  async setListRecipe(profile: ProfileId, id: ListId, recipe: RecipeId, included: boolean) {
    if (this.paused || !canEdit(this.state, profile)) return
    const list = listsFor(this.state, profile).find((entry) => entry.id === id)
    if (!list || list.recipeIds.includes(recipe) === included) return
    const recipeIds = included ? [...list.recipeIds, recipe] : list.recipeIds.filter((entry) => entry !== recipe)
    await this.queue(listPath(profile, id), {
      kind: 'list', data: { ...list, recipeIds, updatedAt: new Date().toISOString() },
    })
  }

  async deleteList(profile: ProfileId, id: ListId) {
    if (this.paused || !canEdit(this.state, profile) || !listsFor(this.state, profile).some((list) => list.id === id)) return
    await this.queue(listPath(profile, id), { kind: 'delete' })
  }

  private failed(error: unknown) {
    if (error instanceof RateLimitError) {
      this.limitedUntil = Math.max(this.limitedUntil ?? 0, error.until)
      this.publish({ status: { kind: 'rateLimited', until: this.limitedUntil } })
      this.scheduleRetry()
    } else if (this.limitedUntil !== undefined) {
      return
    } else if (!this.online() || error instanceof TypeError) {
      this.offlineSince ??= Date.now()
      this.publish({ status: { kind: 'offline', since: this.offlineSince } })
    } else {
      this.publish({ status: isAuthError(error) ? { kind: 'authError' } : {
        kind: 'error', message: error instanceof Error ? error.message : 'Nie udało się zsynchronizować biblioteki.',
      } })
    }
  }

  private scheduleRetry() {
    clearTimeout(this.retryTimer)
    if (this.limitedUntil === undefined || this.paused || this.stopped) return
    this.retryTimer = setTimeout(() => { void this.sync() }, Math.max(0, this.limitedUntil + retryDelayMs - Date.now()))
  }

  sync = (): Promise<boolean> => {
    if (this.paused || this.stopped) return Promise.resolve(false)
    if (this.limitedUntil !== undefined) {
      if (Date.now() < this.limitedUntil + retryDelayMs) return Promise.resolve(false)
      this.limitedUntil = undefined
      clearTimeout(this.retryTimer)
    }
    return this.active ??= this.refreshPending()
  }

  private async refreshPending() {
    try {
      let synced: boolean
      do {
        synced = await this.refresh()
      } while (synced && !this.paused && canEdit(this.state) && this.state.outbox.size)
      return synced
    } finally {
      this.active = undefined
      this.drainPhotos()
    }
  }

  private async refresh() {
    try {
      await this.hydrate()
      if (this.paused) return false
      if (!this.online()) throw new TypeError('Offline')
      this.publish({ status: { kind: 'syncing' } })
      const source = await this.source
      const snapshot = await source.snapshot(this.tree)
      const catalogue = await this.readCatalogue(snapshot, true)
      await this.readCachedImages(catalogue)
      this.tree = source.treeSnapshot
      this.publish({ catalogue })
      await this.persist()
      const profile = this.state.deviceId
      while (!this.paused && profile && canEdit(this.state, profile) && this.state.outbox.size) {
        const first = this.state.outbox.entries().next()
        if (first.done) break
        const [path, write] = first.value
        const current = this.state.catalogue ?? catalogue
        const updated: Catalogue = { ...current, snapshot: { ...current.snapshot } }
        if (write.kind === 'delete') {
          await source.delete(path, current.snapshot[path])
          delete updated.snapshot[path]
          updated.lists = new Map(current.lists).set(profile,
            (current.lists.get(profile) ?? []).filter(({ id }) => listPath(profile, id) !== path))
        } else {
          const sha = await source.write(path, write.data, current.snapshot[path])
          await set(blobKey(sha), write.data, database)
          updated.snapshot[path] = sha
          if (write.kind === 'user') {
            updated.users = new Map(current.users).set(profile, { ...current.users.get(profile), [write.data.id]: write.data })
          } else {
            const data = write.data
            updated.lists = new Map(current.lists).set(profile,
              [...(current.lists.get(profile) ?? []).filter(({ id }) => id !== data.id), data])
          }
        }
        const outbox = new Map(this.state.outbox)
        if (outbox.get(path) === write) outbox.delete(path)
        this.tree = source.treeSnapshot
        this.publish({ catalogue: updated, outbox })
        await this.persist()
      }
      if (this.limitedUntil !== undefined) return false
      this.failedPhotos.clear()
      this.offlineSince = undefined
      this.publish({ status: { kind: 'synced', at: Date.now() } })
      return true
    } catch (error) {
      this.failed(error)
      return false
    }
  }

  async reset(preserveOutbox: boolean) {
    this.paused = true
    try {
      await this.hydrate()
      await this.active
      await Promise.all(this.photoReads.values())
      await this.persistence
      clearTimeout(this.retryTimer)
      clearTimeout(this.photoWakeTimer)
      clearTimeout(this.photoBatchTimer)
      this.photoWakeTimer = this.photoBatchTimer = undefined
      this.photoBatch.clear()
      this.tree = undefined
      this.limitedUntil = undefined
      if (preserveOutbox) {
        const blobs = (await keys(database)).filter((key) => typeof key === 'string' && key.startsWith('blob:'))
        await delMany(blobs, database)
      } else await clear(database)
      this.hydrated = undefined
      this.publish({
        catalogue: null,
        status: { kind: 'idle' },
        outbox: preserveOutbox ? this.state.outbox : new Map(),
      })
      if (preserveOutbox) await this.persist()
    } finally {
      this.paused = false
    }
  }

  watch() {
    const refreshOnVisible = () => { if (document.visibilityState === 'visible') void this.sync() }
    const refresh = () => { void this.sync() }
    const offline = () => { this.failed(new TypeError('Offline')) }
    this.stopped = false
    this.scheduleRetry()
    refresh()
    window.addEventListener('online', refresh)
    window.addEventListener('offline', offline)
    document.addEventListener('visibilitychange', refreshOnVisible)
    return () => {
      this.stopped = true
      clearTimeout(this.retryTimer)
      clearTimeout(this.photoWakeTimer)
      this.photoWakeTimer = undefined
      window.removeEventListener('online', refresh)
      window.removeEventListener('offline', offline)
      document.removeEventListener('visibilitychange', refreshOnVisible)
    }
  }
}
