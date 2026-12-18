import { clear, delMany, get, getMany, keys, set, setMany, update } from 'idb-keyval'
import type { ListId, Profile, ProfileChange, ProfileId, Recipe, RecipeId, RecipeImage, RecipeList, UserData } from '../../shared/recipe'
import { categoriesFile, parseCategories } from './categories'
import { blobKey, database } from './library-cache'
import { Outbox, appendCooking, applyListOperations, applyUserChanges, type CookingEvent, type UserPatch, type Write } from './outbox'
import { isUserData, parseRecipe } from './records'
import { PhotoLoader } from './photo-loader'
import { HttpError, isAuthError, RateLimitError, type LibrarySource, type Snapshot, type TreeSnapshot } from './source'

import { activeProfiles, applyProfileChanges, isListId, isRecipeId, listPath, listTitle, listWithTitle, newListId, newProfileId,
  parseList, parseProfiles, profileFile, profileName, userPath, ProfileConflict, replayProfiles } from './profiles'

export type SyncStatus =
  | { kind: 'idle' }
  | { kind: 'syncing' }
  | { kind: 'synced'; at: number }
  | { kind: 'pending' }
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
  invalid: ReadonlySet<string>
}

interface LibraryState {
  catalogue: Catalogue | null
  deviceId: ProfileId | null
  previewId: ProfileId | null
  outbox: ReadonlyMap<string, Write>
  saving: ReadonlySet<string>
  saveError?: string
  profileConflict?: string
  listConflicts: ReadonlyMap<string, string>
  status: SyncStatus
}

interface StoredLibrary {
  revision?: string
  snapshot: Snapshot | undefined
  treeSnapshot?: TreeSnapshot
  treeWithCategories?: TreeSnapshot
  outbox?: Map<string, Write>
}

type PendingAction =
  | { path: string; write: Write; through?: string }
  | { path: string; received: string }
  | { path: string; conflict: string }

function sameList(a: RecipeList, b: RecipeList) {
  return a.id === b.id && a.title === b.title && a.createdAt === b.createdAt && a.updatedAt === b.updatedAt &&
    a.recipeIds.length === b.recipeIds.length && a.recipeIds.every((id, i) => id === b.recipeIds[i])
}

const treePollIntervalMs = 30_000
const retryDelayMs = 3_000
const recipeFile = /^recipes\/[^/]+\.json$/
const manageProfilesError = 'Tylko administrator może zarządzać osobami.'

export function deviceProfile(state: LibraryState) {
  return state.catalogue?.profiles?.find(({ id, archived }) => id === state.deviceId && !archived)
}

export function visibleProfiles(state: LibraryState) {
  const own = deviceProfile(state)
  if (own?.role !== 'admin') return own ? [own] : []
  const active = activeProfiles(state.catalogue?.profiles ?? [])
  if (!state.outbox.has(profileFile)) return active
  const drafts = new Map(activeProfiles(profilesFor(state) ?? []).map(person => [person.id, person]))
  const available = active.filter(person => drafts.has(person.id))
  const visible = available.map(person => drafts.get(person.id)!)
  // The conflict flag is transient. Check the names themselves even on an offline restart.
  const names = new Set(visible.map(person => person.name.toLocaleLowerCase('pl')))
  return names.size === visible.length ? visible : available
}

export function viewingProfile(state: LibraryState) {
  return visibleProfiles(state).find(({ id }) => id === (state.previewId ?? state.deviceId)) ?? deviceProfile(state)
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
  const saved = profile && state.catalogue?.users.get(profile)?.[id]
  return (pending?.kind === 'user' ? applyUserChanges(saved, pending) : saved) ?? {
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
    if (pending.kind === 'list') {
      const saved = lists.get(pending.data.id)
      lists.set(pending.data.id, saved ? applyListOperations(saved, pending) : pending.data)
    }
    if (pending.kind === 'delete' && !state.listConflicts.has(path)) {
      const id = path.slice(prefix.length, -5)
      if (isListId(id)) lists.delete(id)
    }
  }
  return [...lists.values()].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
}

export class LibraryStore {
  private state: LibraryState
  private readonly listeners = new Set<() => void>()
  private cacheRevision?: string
  private active?: Promise<boolean>
  private readonly pending: Outbox
  private generation = 0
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
    this.pending = new Outbox(namespace)
    this.state = { catalogue: null, deviceId, previewId: null, outbox: new Map(), saving: new Set(), listConflicts: new Map(), status: { kind: 'idle' } }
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

  private async readJson(shas: string[], allowFetch: boolean) {
    const keys = [...new Set(shas)]
    const cached = await getMany<unknown>(keys.map(blobKey), database)
    const values = new Map(keys.map((sha, index) => [sha, cached[index]]))
    const missing = keys.filter(sha => values.get(sha) === undefined)
    if (!missing.length) return values
    if (!allowFetch) throw new Error('Niekompletna pamięć podręczna.')
    const texts = await (await this.source).readTexts(missing)
    await setMany(missing.map((sha): [string, unknown] => {
      const text = texts.get(sha)
      if (text === undefined) throw new Error('Brak pliku ' + sha + '.')
      let value: unknown
      try { value = JSON.parse(text) } catch { value = null }
      values.set(sha, value)
      return [blobKey(sha), value]
    }), database)
    return values
  }

  private async readCatalogue(snapshot: Snapshot, allowFetch: boolean): Promise<Catalogue> {
    const invalid = new Set<string>()
    const previous = this.state.catalogue
    const profileSha = snapshot[profileFile]
    const categorySha = snapshot[categoriesFile]
    const files = Object.entries(snapshot)
    const recipeFiles = files.filter(([path]) => recipeFile.test(path))
    const unchanged = previous && recipeFiles.length === previous.recipes.length &&
      recipeFiles.every(([path, sha]) => previous.snapshot[path] === sha)
    const core = await this.readJson([
      ...[profileSha, categorySha].filter(Boolean),
      ...(unchanged ? [] : recipeFiles.map(([, sha]) => sha)),
    ], allowFetch)
    const profiles = parseProfiles(core.get(profileSha))?.profiles ?? null
    const categories = previous && previous.snapshot[categoriesFile] === categorySha
      ? previous.categories : parseCategories(core.get(categorySha))
    const recipes = unchanged ? previous.recipes : recipeFiles.flatMap(([path, sha]) => {
      const recipe = parseRecipe(core.get(sha), path)
      if (!recipe) invalid.add(path)
      return recipe ?? []
    })
    const active = activeProfiles(profiles ?? [])
    const own = active.find(({ id }) => id === this.state.deviceId)
    const allowed = new Map((own?.role === 'admin' ? active : own ? [own] : []).map(({ id }) => [
      'profiles/' + id + '/', id,
    ]))
    const scoped: Snapshot = {}
    const users = new Map<ProfileId, Record<string, UserData>>()
    const lists = new Map<ProfileId, RecipeList[]>()
    const reads = []
    for (const [path, sha] of files) {
      if (path === profileFile || path === categoriesFile || path.startsWith('images/') || recipeFile.test(path)) scoped[path] = sha
      const match = /^(profiles\/[^/]+\/)(user|lists)\/([^/]+)\.json$/.exec(path)
      const profile = match && allowed.get(match[1])
      if (!match || !profile) continue
      const [, , folder, id] = match
      if (folder === 'user' ? !isRecipeId(id) : !isListId(id)) continue
      scoped[path] = sha
      reads.push({ path, sha, profile, folder, id })
    }
    const values = await this.readJson(reads.map(read => read.sha), allowFetch)
    for (const { path, sha, profile, folder, id } of reads) {
      const value = values.get(sha)
      if (folder === 'user') {
        if (!isUserData(value, id)) { invalid.add(path); continue }
        const data = users.get(profile) ?? {}
        data[id] = value
        users.set(profile, data)
      } else {
        const list = parseList(value)
        if (list?.id !== id) { invalid.add(path); continue }
        const entries = lists.get(profile) ?? []
        entries.push(list)
        lists.set(profile, entries)
      }
    }
    return { snapshot: scoped, profiles, recipes, categories, users, lists, images: {}, invalid }
  }

  requestPhoto(image: RecipeImage): () => void {
    return this.photos.request(image)
  }

  private async hydrate() {
    // A different tab can publish a newer snapshot while this instance is idle.
    const saved = await get<StoredLibrary>(this.namespace, database)
    await this.pending.load(saved?.outbox)
    this.publishPending()
    if (!saved || (this.state.catalogue && saved.revision === this.cacheRevision)) return
    this.cacheRevision = saved.revision
    const legacyTree = saved.treeWithCategories
    this.tree = saved.treeSnapshot ?? (legacyTree && { files: legacyTree.files })
    const catalogue = saved.snapshot && await this.readCatalogue(saved.snapshot, false).catch(() => null)
    if (!catalogue) return
    await this.photos.readCachedImages(catalogue)
    this.publish({ catalogue })
  }

  private async persist(catalogue = this.state.catalogue, tree = this.tree) {
    const revision = crypto.randomUUID()
    const saved: StoredLibrary = {
      revision,
      snapshot: catalogue?.snapshot,
      treeSnapshot: tree,
    }
    // A delayed response must not roll back a newer tab's cache without Web Locks.
    await update<StoredLibrary>(this.namespace, current => {
      if (current?.revision !== this.cacheRevision) {
        this.lastTreePoll = -Infinity
        throw new Error('Biblioteka zmieniła się w innej karcie. Ponów synchronizację.')
      }
      return saved
    }, database)
    this.cacheRevision = revision
  }

  private publishPending(patch: Partial<LibraryState> = {}) {
    const outbox = this.pending.view()
    const status = outbox.size && this.state.status.kind === 'synced' ? { kind: 'pending' as const } : this.state.status
    const profileConflict = outbox.has(profileFile) ? this.state.profileConflict : undefined
    this.publish({ status, profileConflict, ...patch, outbox, saving: this.pending.saving })
  }

  async discardListConflict(path: string) {
    const revision = this.pending.revision(path)
    if (!this.running() || !canEdit(this.state) || !this.state.listConflicts.has(path) || !revision) return
    await this.pending.acknowledge(path, revision)
    const listConflicts = new Map(this.state.listConflicts)
    listConflicts.delete(path)
    this.publishPending({ listConflicts })
    void this.sync()
  }

  async discardProfileConflict() {
    const revision = this.pending.revision(profileFile)
    if (!this.running() || !canManageProfiles(this.state) || !this.state.profileConflict || !revision) return
    await this.pending.acknowledge(profileFile, revision)
    this.publishPending({ profileConflict: undefined })
    void this.sync()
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
    const saving = this.pending.enqueue(path, write)
    this.publishPending({ saveError: undefined })
    try {
      await saving
    } catch (error) {
      this.publishPending({ saveError: 'Nie udało się zapisać zmiany na urządzeniu. Spróbuj ponownie.' })
      this.failed(error)
      return false
    }
    this.publishPending()
    if (!this.online()) this.failed(new TypeError('Offline'))
    else void this.sync()
    return true
  }

  private queueProfileChange(change: ProfileChange) {
    void this.queue(profileFile, { kind: 'profiles', changes: [change] })
    return {}
  }

  addProfile(name: string): { error?: string } {
    if (!this.running() || !canManageProfiles(this.state)) return { error: manageProfilesError }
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
    if (!this.running() || !canManageProfiles(this.state)) return { error: manageProfilesError }
    const profiles = profilesFor(this.state) ?? []
    if (!profiles.some(person => person.id === id)) return { error: 'Taki profil już nie istnieje.' }
    const checked = profileName(name, profiles, id)
    if (checked.error !== undefined) return { error: checked.error }
    return this.queueProfileChange({ kind: 'rename', id, name: checked.name })
  }

  setProfileArchived(id: ProfileId, archived: boolean): { error?: string } {
    if (!this.running() || !canManageProfiles(this.state)) return { error: manageProfilesError }
    const profile = profilesFor(this.state)?.find(person => person.id === id)
    if (!profile) return { error: 'Taki profil już nie istnieje.' }
    if (profile.role === 'admin') {
      return { error: 'Nie można ukryć administratora.' }
    }
    return this.queueProfileChange({ kind: 'archive', id, archived })
  }

  recordCooking(id: RecipeId, date: string) {
    return this.saveUser(id, {}, [{ id: crypto.randomUUID(), date }])
  }

  edit(id: RecipeId, change: UserPatch) {
    return this.saveUser(id, change)
  }

  private async saveUser(id: RecipeId, change: UserPatch, cooks?: CookingEvent[]) {
    const profile = this.state.deviceId
    if (!this.running() || !profile || !canEdit(this.state, profile)) return false
    if (this.state.catalogue?.invalid.has(userPath(profile, id))) {
      this.publish({ saveError: 'Nieprawidłowy plik danych przepisu. Nie zapisano zmiany.' })
      return false
    }
    const updated = { ...userFor(this.state, id), ...change, updatedAt: new Date().toISOString() }
    const data = cooks ? appendCooking(updated, cooks) : updated
    return this.queue(userPath(profile, id), { kind: 'user', data, patch: change, cooks })
  }

  async saveList(profile: ProfileId, draft: { title: string; recipeIds?: RecipeId[]; id?: ListId }): Promise<{ id: ListId; error?: never } | { id?: never; error: string }> {
    if (!this.running() || !canEdit(this.state, profile)) return { error: 'Profil jest dostępny tylko do podglądu.' }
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
    const saved = await this.queue(listPath(profile, id), {
      kind: 'list', data, operations: existing ? [{ title: data.title, recipeIds: draft.recipeIds }] : undefined,
    })
    if (!saved) return { error: 'Nie udało się zapisać listy na urządzeniu.' }
    return { id }
  }

  async setListRecipe(profile: ProfileId, id: ListId, recipe: RecipeId, included: boolean) {
    if (!this.running() || !canEdit(this.state, profile)) return
    const list = listsFor(this.state, profile).find((entry) => entry.id === id)
    if (!list || list.recipeIds.includes(recipe) === included) return
    const recipeIds = included ? [...list.recipeIds, recipe] : list.recipeIds.filter((entry) => entry !== recipe)
    await this.queue(listPath(profile, id), {
      kind: 'list', operations: [{ recipe, included }], data: { ...list, recipeIds, updatedAt: new Date().toISOString() },
    })
  }

  async deleteList(profile: ProfileId, id: ListId) {
    if (!this.running() || !canEdit(this.state, profile) || !listsFor(this.state, profile).some((list) => list.id === id)) return
    const path = listPath(profile, id)
    const pending = this.state.outbox.get(path)
    // A pending creation displays its local copy, even if a different file now occupies the path.
    const sha = pending?.kind === 'list' && !pending.operations ? undefined : this.state.catalogue?.snapshot[path]
    return this.queue(path, { kind: 'delete', sha })
  }

  private failed(error: unknown) {
    if (error instanceof RateLimitError) {
      this.limitedUntil = Math.max(this.limitedUntil ?? 0, error.until)
      this.publish({ status: { kind: 'rateLimited', until: this.limitedUntil } })
      this.scheduleRetry()
    } else if (this.limitedUntil !== undefined) {
      return
    } else if (!this.online() || error instanceof TypeError) {
      this.lastTreePoll = -Infinity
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
    if (!this.active) {
      const generation = this.generation
      const run = () => this.refreshPending(generation)
      const task = navigator.locks ? navigator.locks.request('przepisy:sync:' + this.namespace, run) : run()
      this.active = task.finally(() => {
        this.active = undefined
        if (generation !== this.generation && this.running()) void this.sync()
        else void this.photos.drain()
      })
    }
    return this.active
  }

  private nextWrite(profile = this.state.deviceId, blocked = new Set<string>()): PendingAction | undefined {
    if (!this.running() || !profile || !canEdit(this.state, profile)) return undefined
    const lists = this.state.catalogue?.lists.get(profile) ?? []
    const waiting = new Map<string, string>()
    let ready: PendingAction | undefined
    let duplicate: PendingAction | undefined
    for (const [path, write] of this.state.outbox) {
      if (blocked.has(path) || this.state.saving.has(path)) continue
      if (write.kind === 'profiles' && !canManageProfiles(this.state)) continue
      if (write.kind === 'list') {
        const { id, title } = write.data
        const saved = !write.operations && lists.find(list => list.id === id)
        if (saved) {
          // A lost response may concern a creation followed by more local edits.
          for (const version of this.pending.listRevisions(path)) {
            if (sameList(saved, version.write.data)) return { path, received: version.revision }
          }
          return { path, conflict: 'Lista „' + title + '” ma inną wersję na innym urządzeniu. Zachowano lokalną kopię.' }
        }
        if (!write.operations || write.operations.some(op => 'title' in op)) {
          const owner = listWithTitle(title, lists, id)
          if (owner) {
            waiting.set(path, listPath(profile, owner.id))
            duplicate ??= { path, conflict: 'Lista „' + title + '” już istnieje. Zmień nazwę lokalnej listy.' }
            continue
          }
          // A later list may reuse the temporary name needed to complete a swap.
          ready ??= { path, write }
          continue
        }
      }
      return { path, write }
    }

    // Break a cycle with an intermediate name the user actually chose.
    for (const [path, owner] of waiting) {
      const seen = new Set<string>()
      let next: string | undefined = owner
      while (next && next !== path && !seen.has(next)) {
        seen.add(next)
        next = waiting.get(next)
      }
      if (next !== path) continue
      for (const { revision, write } of this.pending.listRevisions(path)) {
        if (write.operations?.some(op => 'title' in op) && !listWithTitle(write.data.title, lists)) {
          return { path, write, through: revision }
        }
      }
    }
    return ready ?? duplicate
  }

  private async refreshPending(generation: number, retried = new Set<string>()): Promise<boolean> {
    const currentSession = () => this.running() && this.generation === generation
    try {
      await this.hydrate()
      if (!currentSession()) return false
      if (!this.online()) throw new TypeError('Offline')
      this.publish({ status: { kind: 'syncing' } })
      const source = await this.source
      if (!currentSession()) return false
      // Only a read-only refresh may reuse the polling interval. Confirm the
      // active profile and file versions for the revisions about to be sent.
      const checked = new Map([...this.state.outbox.keys()].map(path => [path, this.pending.revision(path)]))
      const previous = this.tree
      const refreshTree = !previous || checked.size > 0 || Date.now() - this.lastTreePoll >= treePollIntervalMs
      if (refreshTree) this.lastTreePoll = -Infinity
      const tree = refreshTree ? await source.snapshot(previous) : previous
      if (!currentSession()) return false
      const catalogue = await this.readCatalogue(tree.files, true)
      await this.photos.readCachedImages(catalogue)
      if (!currentSession()) return false
      const profile = this.state.deviceId
      const listConflicts = new Map<string, string>()
      if (profile && catalogue.profiles?.some(person => person.id === profile && !person.archived)) {
        for (const [path, write] of this.state.outbox) {
          const sha = catalogue.snapshot[path]
          if (write.kind === 'list' && write.operations && !sha) {
            listConflicts.set(path, 'Lista „' + write.data.title + '” została usunięta na innym urządzeniu. Zachowano lokalną kopię.')
          } else if (write.kind === 'delete' && sha && sha !== write.sha) {
            const list = catalogue.lists.get(profile)?.find(item => listPath(profile, item.id) === path)
            listConflicts.set(path, 'Lista „' + (list?.title ?? path) + '” zmieniła się na innym urządzeniu. Nie usunięto jej.')
          }
        }
      }
      this.publish({ catalogue, listConflicts: new Map(listConflicts) })
      // Reuse a poll only once its catalogue is available offline.
      if (previous !== tree) await this.persist(catalogue, tree)
      this.tree = tree
      if (refreshTree) this.lastTreePoll = Date.now()
      const blocked = new Set([...catalogue.invalid, ...listConflicts.keys()].filter(path => this.state.outbox.has(path)))
      while (profile && currentSession()) {
        await this.pending.settle()
        if (!currentSession()) return false
        if (!this.online()) throw new TypeError('Offline')
        const pending = this.nextWrite(profile, blocked)
        if (!pending) break
        const { path } = pending
        const revision = this.pending.revision(path)
        if (!revision) break
        if (checked.get(path) !== revision) return this.refreshPending(generation, retried)
        if ('conflict' in pending) {
          blocked.add(path)
          listConflicts.set(path, pending.conflict)
          this.publish({ listConflicts: new Map(listConflicts) })
          continue
        }
        if ('received' in pending) {
          // The matching remote snapshot is already durable. Keep later revisions queued.
          await this.pending.acknowledge(path, pending.received)
          if (!currentSession()) return false
          this.publishPending()
          continue
        }
        const { write } = pending
        const current = this.state.catalogue ?? catalogue
        const updated: Catalogue = { ...current, snapshot: { ...current.snapshot } }
        const files: Snapshot = { ...this.tree.files }
        if (write.kind === 'profiles') {
          let result
          try {
            result = await source.updateProfiles((file) => {
              if (!currentSession() || !canManageProfiles(this.state) ||
                  !file.profiles.some(person => person.id === profile && !person.archived && person.role === 'admin')) {
                throw new Error(manageProfilesError)
              }
              return replayProfiles(file, write.changes)
            })
          } catch (error) {
            if (!(error instanceof ProfileConflict)) throw error
            blocked.add(path)
            this.publish({ profileConflict: error.message })
            continue
          }
          this.publish({ profileConflict: undefined })
          const { sha, file } = result
          files[profileFile] = updated.snapshot[profileFile] = sha
          updated.profiles = file.profiles
          await set(blobKey(sha), file, database)
        } else {
          try {
            await this.sendChange(source, profile, path, write, current, updated, files)
          } catch (error) {
            if (!currentSession() || !(error instanceof HttpError) || retried.has(path) ||
                !([409, 422].includes(error.status) || error.status === 404 && write.kind === 'delete')) throw error
            retried.add(path)
            return this.refreshPending(generation, retried)
          }
        }
        if (!currentSession()) return false
        this.tree = { files }
        // A crash between these transactions may replay an edit. It must
        // never leave the old snapshot as the only copy available offline.
        await this.persist(updated)
        if (!currentSession()) return false
        await this.pending.acknowledge(path, pending.through ?? revision)
        if (!currentSession()) return false
        this.publishPending({ catalogue: updated })
        if (write.kind === 'profiles') {
          const scoped = await this.readCatalogue(files, true)
          await this.photos.readCachedImages(scoped)
          if (!currentSession()) return false
          this.publish({ catalogue: scoped })
          await this.persist()
        }
      }
      if (!currentSession() || this.limitedUntil !== undefined) return false
      if (blocked.size) {
        this.failed(new Error(this.state.profileConflict ?? (listConflicts.size
          ? 'Lokalne zmiany list wymagają decyzji.' : 'Nieprawidłowy plik: ' + [...blocked].join(', '))))
        return false
      }
      this.photos.retryFailed()
      this.offlineSince = undefined
      this.publish({ status: this.state.outbox.size ? { kind: 'pending' } : { kind: 'synced', at: Date.now() } })
      await this.pending.settle()
      if (!currentSession()) return false
      return this.nextWrite() ? this.refreshPending(generation) : !this.state.outbox.size
    } catch (error) {
      if (currentSession()) this.failed(error)
      return false
    }
  }

  private async sendChange(source: LibrarySource, profile: ProfileId, path: string,
    write: Exclude<Write, { kind: 'profiles' }>, current: Catalogue, updated: Catalogue, files: Snapshot) {
    if (write.kind === 'delete') {
      if (write.sha && current.snapshot[path] === write.sha) await source.delete(path, write.sha)
      delete updated.snapshot[path]
      delete files[path]
      updated.lists = new Map(current.lists).set(profile,
        (current.lists.get(profile) ?? []).filter(({ id }) => listPath(profile, id) !== path))
      return
    }

    const lists = current.lists.get(profile) ?? []
    const list = write.kind === 'list' ? lists.find(item => item.id === write.data.id) : undefined
    const data = write.kind === 'user'
      ? applyUserChanges(current.users.get(profile)?.[write.data.id], write)
      : list ? applyListOperations(list, write) : write.data
    const sha = await source.write(path, data, current.snapshot[path])
    files[path] = updated.snapshot[path] = sha
    if ('favorite' in data) {
      updated.users = new Map(current.users).set(profile, { ...current.users.get(profile), [data.id]: data })
    } else {
      updated.lists = new Map(current.lists).set(profile, [...lists.filter(item => item.id !== data.id), data])
    }
    await set(blobKey(sha), data, database)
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
      await this.pending.settle()
      this.tree = undefined
      this.limitedUntil = undefined
      if (preserveOutbox) {
        const blobs = (await keys(database)).filter((key) => typeof key === 'string' && key.startsWith('blob:'))
        await delMany(blobs, database)
      } else await clear(database)
      if (!preserveOutbox) this.cacheRevision = undefined
      this.publish({
        catalogue: null,
        listConflicts: new Map(),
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
      this.generation++
      this.stopped = true
      this.stopFetching()
      window.removeEventListener('online', refresh)
      window.removeEventListener('offline', offline)
      document.removeEventListener('visibilitychange', refreshOnVisible)
    }
  }
}
