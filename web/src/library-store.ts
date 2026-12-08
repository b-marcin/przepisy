import { clear, delMany, get, getMany, keys, set, setMany } from 'idb-keyval'
import type { ListId, Profile, ProfileChange, ProfileId, Recipe, RecipeId, RecipeImage, RecipeList, UserData } from '../../shared/recipe'
import { categoriesFile, parseCategories } from './categories'
import { blobKey, database } from './library-cache'
import { PhotoLoader } from './photo-loader'
import { isAuthError, RateLimitError, type LibrarySource, type Snapshot, type TreeSnapshot, type Write } from './source'

import { activeProfiles, applyProfileChanges, isListId, isRecipeId, listPath, listTitle, newListId, newProfileId,
  parseList, parseProfiles, profileFile, profileName, userPath } from './profiles'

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
  categories: ReturnType<typeof parseCategories>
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
  treeSnapshot?: TreeSnapshot
  treeWithCategories?: TreeSnapshot
  outbox: Map<string, Write>
}

const treePollIntervalMs = 30_000
const retryDelayMs = 3_000
const recipeFile = /^recipes\/[^/]+\.json$/
const manageProfilesError = 'Tylko administrator może zarządzać osobami.'

type JsonFile = { sha: string; parse: (text: string) => unknown }
const parsedOrNull = <T,>(parse: (input: unknown) => T) => (text: string) => {
  try { return parse(JSON.parse(text)) } catch { return null }
}

export function deviceProfile(state: LibraryState) {
  return state.catalogue?.profiles?.find(({ id, archived }) => id === state.deviceId && !archived)
}

export function visibleProfiles(state: LibraryState) {
  const own = deviceProfile(state)
  return own?.role === 'admin' ? activeProfiles(state.catalogue?.profiles ?? []) : own ? [own] : []
}

export function viewingProfile(state: LibraryState) {
  return visibleProfiles(state).find(({ id }) => id === state.previewId) ?? deviceProfile(state)
}

export function canEdit(state: LibraryState, profile = viewingProfile(state)?.id) {
  const own = deviceProfile(state)
  return !!own && own.id === profile && viewingProfile(state)?.id === own.id
}

export function canManageProfiles(state: LibraryState) {
  return deviceProfile(state)?.role === 'admin' && canEdit(state)
}

export function profilesFor(state: LibraryState) {
  const profiles = state.catalogue?.profiles
  const pending = state.outbox.get(profileFile)
  return profiles && pending?.kind === 'profiles'
    ? applyProfileChanges({ schema: 1, profiles }, pending.changes).profiles : profiles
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
  private lastTreePoll = -Infinity
  private limitedUntil?: number
  private retryTimer?: ReturnType<typeof setTimeout>
  private readonly photos: PhotoLoader

  constructor(
    private readonly source: Promise<LibrarySource>,
    private readonly namespace: string,
    private readonly online = () => navigator.onLine,
    deviceId: ProfileId | null = null,
  ) {
    this.state = { catalogue: null, deviceId, previewId: null, outbox: new Map(), status: { kind: 'idle' } }
    this.photos = new PhotoLoader({
      source,
      canFetch: () => this.running() && !this.active && this.limitedUntil === undefined && this.online(),
      catalogue: () => this.paused || this.stopped ? null : this.state.catalogue,
      onRateLimit: (error) => this.failed(error),
      publish: (images) => {
        const { catalogue } = this.state
        if (catalogue) this.publish({ catalogue: { ...catalogue, images: { ...catalogue.images, ...images } } })
      },
    })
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
    const cached = await getMany<unknown>(files.map(({ sha }) => blobKey(sha)), database)
    const values = new Map(files.map(({ sha }, index) => [sha, cached[index]]))
    const missing = new Map(files.filter(({ sha }) => values.get(sha) === undefined).map(({ sha, parse }) => [sha, parse]))
    if (!missing.size) return values
    if (!allowFetch) throw new Error('Niekompletna pamięć podręczna.')
    const texts = await (await this.source).readTexts([...missing.keys()])
    const fetched = [...missing].map(([sha, parse]): [string, unknown] => {
      const text = texts.get(sha)
      if (text === undefined) throw new Error('Brak pliku ' + sha + '.')
      const value = parse(text)
      values.set(sha, value)
      return [blobKey(sha), value]
    })
    await setMany(fetched, database)
    return values
  }

  private async readCatalogue(snapshot: Snapshot, allowFetch: boolean): Promise<Catalogue> {
    const profileSha = snapshot[profileFile]
    const categorySha = snapshot[categoriesFile]
    const files = Object.entries(snapshot)
    const recipeFiles = files.filter(([path]) => recipeFile.test(path))
    const core = await this.readJson([
      ...(profileSha ? [{ sha: profileSha, parse: parsedOrNull(parseProfiles) }] : []),
      ...(categorySha ? [{ sha: categorySha, parse: parsedOrNull((value) => value) }] : []),
      ...recipeFiles.map(([, sha]) => ({ sha, parse: JSON.parse })),
    ], allowFetch)
    const configuration = core.get(profileSha) as ReturnType<typeof parseProfiles>
    const categories = parseCategories(core.get(categorySha))
    const recipes = recipeFiles.map(([, sha]) => core.get(sha) as Recipe)
    const profiles = configuration?.profiles ?? null
    const active = activeProfiles(profiles ?? [])
    const own = active.find(({ id }) => id === this.state.deviceId)
    const allowed = new Map((own?.role === 'admin' ? active : own ? [own] : []).map(({ id }) => [
      'profiles/' + id + '/', id,
    ]))
    const scoped: Snapshot = {}
    const reads: (JsonFile & { use: (value: unknown) => void })[] = []
    const users = new Map<ProfileId, Record<string, UserData>>()
    const lists = new Map<ProfileId, RecipeList[]>()
    for (const [path, sha] of files) {
      if (path === profileFile || path === categoriesFile || path.startsWith('images/') || recipeFile.test(path)) scoped[path] = sha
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
    const values = await this.readJson(reads, allowFetch)
    reads.forEach(({ sha, use }) => use(values.get(sha)))
    return { snapshot: scoped, profiles, recipes, categories, users, lists, images: {} }
  }

  requestPhoto(image: RecipeImage): () => void {
    return this.photos.request(image)
  }

  private hydrate() {
    this.hydrated ??= (async () => {
      const saved = await get<StoredLibrary>(this.namespace, database)
      if (!saved) return
      this.publish({ outbox: saved.outbox })
      // Older versions kept the server's ETag even after patching its files locally.
      const legacyTree = saved.treeWithCategories
      this.tree = saved.treeSnapshot ?? (legacyTree && { files: legacyTree.files })
      const catalogue = saved.snapshot && await this.readCatalogue(saved.snapshot, false).catch(() => null)
      if (!catalogue) return
      await this.photos.readCachedImages(catalogue)
      this.publish({ catalogue })
    })().catch((error: unknown) => {
      this.hydrated = undefined
      throw error
    })
    return this.hydrated
  }

  private persist() {
    const saved: StoredLibrary = {
      snapshot: this.state.catalogue?.snapshot,
      treeSnapshot: this.tree,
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
    const pending = outbox.get(path)
    if (write.kind === 'profiles' && pending?.kind === 'profiles') {
      write = { kind: 'profiles', changes: [...pending.changes, ...write.changes] }
    }
    outbox.set(path, write)
    this.publish({ outbox })
    try {
      await this.persist()
      await this.sync()
    } catch (error) {
      this.failed(error)
    }
  }

  private queueProfileChange(change: ProfileChange) {
    void this.queue(profileFile, { kind: 'profiles', changes: [change] })
    return {}
  }

  addProfile(name: string): { error?: string } {
    if (this.paused || !canManageProfiles(this.state)) return { error: manageProfilesError }
    const profiles = profilesFor(this.state) ?? []
    const checked = profileName(name, profiles)
    if (checked.error !== undefined) return { error: checked.error }
    const taken = new Set<string>(profiles.map(({ id }) => id))
    for (const path of Object.keys(this.tree?.files ?? {})) {
      const match = /^profiles\/([^/]+)\//.exec(path)
      if (match) taken.add(match[1])
    }
    return this.queueProfileChange({ kind: 'add', id: newProfileId(checked.name, taken), name: checked.name })
  }

  renameProfile(id: ProfileId, name: string): { error?: string } {
    if (this.paused || !canManageProfiles(this.state)) return { error: manageProfilesError }
    const checked = profileName(name, profilesFor(this.state) ?? [], id)
    if (checked.error !== undefined) return { error: checked.error }
    return this.queueProfileChange({ kind: 'rename', id, name: checked.name })
  }

  setProfileArchived(id: ProfileId, archived: boolean): { error?: string } {
    if (this.paused || !canManageProfiles(this.state)) return { error: manageProfilesError }
    if (profilesFor(this.state)?.some((profile) => profile.id === id && profile.role === 'admin')) {
      return { error: 'Nie można ukryć administratora.' }
    }
    return this.queueProfileChange({ kind: 'archive', id, archived })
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

  private running() {
    return !this.paused && !this.stopped
  }

  private scheduleRetry() {
    clearTimeout(this.retryTimer)
    if (this.limitedUntil === undefined || !this.running()) return
    this.retryTimer = setTimeout(() => { void this.sync() }, Math.max(0, this.limitedUntil + retryDelayMs - Date.now()))
  }

  sync = (): Promise<boolean> => {
    if (!this.running()) return Promise.resolve(false)
    if (this.limitedUntil !== undefined) {
      if (Date.now() < this.limitedUntil + retryDelayMs) return Promise.resolve(false)
      this.limitedUntil = undefined
      clearTimeout(this.retryTimer)
    }
    return this.active ??= this.refreshPending()
  }

  private nextWrite(profile = this.state.deviceId) {
    if (this.paused || !profile || !canEdit(this.state, profile)) return undefined
    for (const entry of this.state.outbox) {
      if (entry[1].kind !== 'profiles' || canManageProfiles(this.state)) return entry
    }
  }

  private async refreshPending() {
    try {
      let synced: boolean
      do {
        synced = await this.refresh()
      } while (synced && this.nextWrite())
      return synced
    } finally {
      this.active = undefined
      this.photos.drain()
    }
  }

  private async refresh() {
    try {
      await this.hydrate()
      if (this.paused) return false
      if (!this.online()) throw new TypeError('Offline')
      this.publish({ status: { kind: 'syncing' } })
      const source = await this.source
      if (!this.tree || Date.now() - this.lastTreePoll >= treePollIntervalMs) {
        this.tree = await source.snapshot(this.tree)
        this.lastTreePoll = Date.now()
      }
      const catalogue = await this.readCatalogue(this.tree.files, true)
      await this.photos.readCachedImages(catalogue)
      this.publish({ catalogue })
      await this.persist()
      const profile = this.state.deviceId
      while (profile) {
        const pending = this.nextWrite(profile)
        if (!pending) break
        const [path, write] = pending
        const current = this.state.catalogue ?? catalogue
        const updated: Catalogue = { ...current, snapshot: { ...current.snapshot } }
        const files: Snapshot = { ...this.tree.files }
        if (write.kind === 'profiles') {
          const { sha, file } = await source.updateProfiles((current) => applyProfileChanges(current, write.changes))
          files[profileFile] = updated.snapshot[profileFile] = sha
          updated.profiles = file.profiles
          await set(blobKey(sha), file, database)
        } else if (write.kind === 'delete') {
          await source.delete(path, current.snapshot[path])
          delete updated.snapshot[path]
          delete files[path]
          updated.lists = new Map(current.lists).set(profile,
            (current.lists.get(profile) ?? []).filter(({ id }) => listPath(profile, id) !== path))
        } else {
          const sha = await source.write(path, write.data, current.snapshot[path])
          files[path] = updated.snapshot[path] = sha
          if (write.kind === 'user') {
            updated.users = new Map(current.users).set(profile, { ...current.users.get(profile), [write.data.id]: write.data })
          } else {
            const data = write.data
            updated.lists = new Map(current.lists).set(profile,
              [...(current.lists.get(profile) ?? []).filter(({ id }) => id !== data.id), data])
          }
          await set(blobKey(sha), write.data, database)
        }
        this.tree = { files }
        const outbox = new Map(this.state.outbox)
        const queued = outbox.get(path)
        if (queued === write) outbox.delete(path)
        else if (queued?.kind === 'profiles' && write.kind === 'profiles') {
          outbox.set(path, { kind: 'profiles', changes: queued.changes.slice(write.changes.length) })
        }
        this.publish({ catalogue: updated, outbox })
        await this.persist()
        if (write.kind === 'profiles') {
          const scoped = await this.readCatalogue(files, true)
          await this.photos.readCachedImages(scoped)
          this.publish({ catalogue: scoped })
          await this.persist()
        }
      }
      if (this.limitedUntil !== undefined) return false
      this.photos.retryFailed()
      this.offlineSince = undefined
      this.publish({ status: { kind: 'synced', at: Date.now() } })
      return true
    } catch (error) {
      this.failed(error)
      return false
    }
  }

  private stopFetching() {
    clearTimeout(this.retryTimer)
    this.photos.stop()
  }

  async reset(preserveOutbox: boolean) {
    this.paused = true
    this.stopFetching()
    try {
      await this.hydrate()
      await this.active
      await this.photos.settle()
      await this.persistence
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
      this.stopFetching()
      window.removeEventListener('online', refresh)
      window.removeEventListener('offline', offline)
      document.removeEventListener('visibilitychange', refreshOnVisible)
    }
  }
}
