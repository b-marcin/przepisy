import { clear, delMany, get, getMany, keys, set, setMany, update } from 'idb-keyval'
import type { ListId, ProfileChange, ProfileId, RecipeId, RecipeImage, RecipeList, UserData } from '../../shared/recipe'
import { readCatalogue, withFile, type Catalogue } from './catalogue'
import { blobKey, database } from './library-cache'
import { canEdit, canManageProfiles, deviceProfile, listsFor, profilesFor, userFor, visibleProfiles, type LibraryState } from './library-state'
import { Outbox, appendCooking, applyListOperations, applyUserChanges, type CookingEvent, type UserPatch, type Write } from './outbox'
import { PhotoLoader } from './photo-loader'
import { listPath, listTitle, newListId, newProfileId, profileFile, profileName, ProfileConflict, replayProfiles, userPath } from './profiles'
import { planSend, type SendPlan } from './send-plan'
import { HttpError, isAuthError, RateLimitError, type LibrarySource, type Snapshot, type TreeSnapshot } from './source'

interface StoredLibrary {
  revision?: string
  snapshot: Snapshot | undefined
  treeSnapshot?: TreeSnapshot
  /** Written by versions before the outbox had its own key. */
  outbox?: Map<string, Write>
}

/** One run of the sender. It ends when the store stops, pauses or gets a new session. */
interface Session {
  alive: () => boolean
  /** Waits for a step of the run, and abandons the run if it ended in the meantime. */
  live: <T>(work: Promise<T>) => Promise<T>
  /** Paths already sent again after GitHub reported a newer version. */
  retried: Set<string>
}

/** What a sent change leaves behind: the file's new version, if it still exists, and the records it replaced. */
type Sent = { sha?: string; records: Partial<Catalogue> }

const treePollIntervalMs = 30_000
const retryDelayMs = 3_000
const manageProfilesError = 'Tylko administrator może zarządzać osobami.'
const noConflicts: SendPlan = { conflicts: new Map() }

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
    this.state = { catalogue: null, photos: new Map(), deviceId, previewId: null, outbox: new Map(), saving: new Set(), listConflicts: new Map(), status: { kind: 'idle' } }
    this.photos = new PhotoLoader({
      source,
      canFetch: () => this.running() && !this.active && this.limitedUntil === undefined && this.online(),
      snapshot: () => this.running() ? this.state.catalogue?.snapshot : undefined,
      photos: () => this.state.photos,
      onRateLimit: (error) => this.failed(error),
      publish: (photos) => this.publish({ photos: new Map([...this.state.photos, ...photos]) }),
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
    if (this.limitedUntil !== undefined) throw new RateLimitError(this.limitedUntil)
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

  private async load(snapshot: Snapshot, allowFetch: boolean) {
    const { deviceId, catalogue: previous } = this.state
    const catalogue = await readCatalogue(snapshot, { deviceId, previous, readJson: (shas) => this.readJson(shas, allowFetch) })
    return { catalogue, photos: await this.photos.cached(catalogue.recipes, catalogue.snapshot) }
  }

  requestPhoto(image: RecipeImage): () => void {
    return this.photos.request(image)
  }

  private async hydrate() {
    // A different tab can publish a newer snapshot while this instance is idle.
    const saved = await get<StoredLibrary>(this.namespace, database)
    await this.pending.load(saved?.outbox)
    this.publishPending()
    if (!saved) return
    if (this.state.catalogue && this.tree && saved.revision === this.cacheRevision) {
      // Another tab can resolve a conflict without replacing the snapshot.
      if (this.state.listConflicts.size || this.state.outbox.size) {
        this.publish({ listConflicts: this.plan(this.state.catalogue).conflicts })
      }
      return
    }
    this.cacheRevision = saved.revision
    this.tree = saved.treeSnapshot
    if (!saved.snapshot) {
      // Another tab cleared the blobs. Reusing the in-memory recipes would skip caching them again.
      this.publish({ catalogue: null, photos: new Map(), listConflicts: new Map() })
      return
    }
    const loaded = await this.load(saved.snapshot, false).catch(() => null)
    if (loaded) this.publish({ ...loaded, listConflicts: this.plan(loaded.catalogue).conflicts })
    else this.tree = undefined // Keep the old view, but retry reading the new revision next time.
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
    // The outbox combines successful revisions. A staged edit can still fail independently.
    const base = userFor({ ...this.state, outbox: new Map() }, id, profile)
    const updated = { ...base, ...change, updatedAt: new Date().toISOString() }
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
      const run = () => this.run(generation)
      const task = navigator.locks ? navigator.locks.request('przepisy:sync:' + this.namespace, run) : run()
      this.active = task.finally(() => {
        this.active = undefined
        if (generation !== this.generation && this.running()) void this.sync()
        else void this.photos.drain()
      })
    }
    return this.active
  }

  private async run(generation: number): Promise<boolean> {
    const alive = () => this.running() && this.generation === generation
    const session: Session = {
      alive, retried: new Set(),
      async live(work) {
        const result = await work
        if (!alive()) throw new Error('Synchronizacja została przerwana.')
        return result
      },
    }
    try {
      for (;;) {
        const result = await this.pass(session)
        if (result !== 'again') return result
      }
    } catch (error) {
      if (alive()) this.failed(error)
      return false
    }
  }

  /** Refreshes the library, then sends every change it can. New edits and rejected versions need another pass. */
  private async pass({ alive, live, retried }: Session): Promise<boolean | 'again'> {
    await live(this.hydrate())
    if (this.limitedUntil !== undefined) return false
    if (!this.online()) throw new TypeError('Offline')
    this.publish({ status: { kind: 'syncing' } })
    const source = await live(this.source)
    // Send only the revisions known before the refresh, which confirms the active profile and the file versions for them.
    const checked = new Map([...this.state.outbox.keys()].map(path => [path, this.pending.revision(path)]))
    let catalogue = await this.pull(source, live, checked.size > 0)
    let profileConflict: string | undefined

    for (;;) {
      await live(this.pending.settle())
      // An in-flight photo may have hit the limit during the refresh or the preceding write.
      if (this.limitedUntil !== undefined) return false
      if (!this.online()) throw new TypeError('Offline')
      const { next, conflicts } = this.plan(catalogue, !!profileConflict)
      this.publish({ listConflicts: conflicts })
      if (!next) break
      const { path } = next
      const revision = this.pending.revision(path)
      if (checked.get(path) !== revision || !revision) return 'again'
      if ('received' in next) {
        // The matching remote snapshot is already durable. Keep later revisions queued.
        await live(this.pending.acknowledge(path, next.received, catalogue.snapshot[path]))
        this.publishPending()
        continue
      }

      const { write, through = revision } = next
      let sent: Sent
      try {
        sent = await live(this.send(source, path, write, catalogue, alive))
      } catch (error) {
        if (!alive()) throw error
        if (error instanceof ProfileConflict) {
          profileConflict = error.message
          this.publish({ profileConflict })
          continue
        }
        const outdated = error instanceof HttpError && write.kind !== 'profiles' &&
          ([409, 422].includes(error.status) || error.status === 404 && write.kind === 'delete')
        if (!outdated || retried.has(path)) throw error
        retried.add(path)
        return 'again'
      }
      this.tree = { files: withFile(this.tree?.files ?? {}, path, sent.sha) }
      catalogue = { ...catalogue, ...sent.records, snapshot: withFile(catalogue.snapshot, path, sent.sha) }
      // A crash between these transactions may replay an edit. It must
      // never leave the old snapshot as the only copy available offline.
      await live(this.persist(catalogue))
      await live(this.pending.acknowledge(path, through, sent.sha))
      this.publishPending({ catalogue })
      if (write.kind === 'profiles') {
        // The new roles and archived profiles decide which files this device may read.
        try {
          const loaded = await live(this.load(this.tree.files, true))
          catalogue = loaded.catalogue
          this.publish({ ...loaded, profileConflict: undefined })
          await live(this.persist())
        } catch (error) {
          // The cached snapshot still covers the old set of profiles. Retry the full refresh.
          this.lastTreePoll = -Infinity
          throw error
        }
      }
    }

    const { listConflicts, outbox } = this.state
    const invalid = [...catalogue.invalid].filter(path => outbox.has(path))
    const problem = profileConflict ?? (listConflicts.size ? 'Lokalne zmiany list wymagają decyzji.'
      : invalid.length ? 'Nieprawidłowy plik: ' + invalid.join(', ') : undefined)
    if (problem) throw new Error(problem)
    this.photos.retryFailed()
    this.offlineSince = undefined
    this.publish({ status: outbox.size ? { kind: 'pending' } : { kind: 'synced', at: Date.now() } })
    await live(this.pending.settle())
    const late = this.plan(catalogue)
    if (late.next || late.conflicts.size) {
      retried.clear()
      return 'again'
    }
    return !this.state.outbox.size
  }

  /** Brings the catalogue up to date. Only a read-only refresh may reuse the polling interval. */
  private async pull(source: LibrarySource, live: Session['live'], fresh: boolean) {
    const previous = this.tree
    const poll = !previous || fresh || Date.now() - this.lastTreePoll >= treePollIntervalMs
    if (poll) this.lastTreePoll = -Infinity
    const tree = poll ? await live(source.snapshot(previous)) : previous
    const loaded = await live(this.load(tree.files, true))
    this.publish({ ...loaded, listConflicts: this.plan(loaded.catalogue).conflicts })
    // Reuse a poll only once its catalogue is available offline.
    if (previous !== tree) await live(this.persist(loaded.catalogue, tree))
    this.tree = tree
    if (poll) this.lastTreePoll = Date.now()
    return loaded.catalogue
  }

  private plan(catalogue: Catalogue, holdProfiles = false): SendPlan {
    const state = { ...this.state, catalogue }
    const own = deviceProfile(state)
    if (!own) return noConflicts
    const editable = canEdit(state)
    return planSend(state.outbox, catalogue, own.id, {
      sendable: (path) => editable && !state.saving.has(path) &&
        (path !== profileFile || !holdProfiles && canManageProfiles(state)),
      versions: (path) => this.pending.listRevisions(path),
    })
  }

  private async send(source: LibrarySource, path: string, write: Write, catalogue: Catalogue, alive: Session['alive']): Promise<Sent> {
    const { users, lists, snapshot } = catalogue
    const profile = this.state.deviceId
    if (!profile) throw new Error('Urządzenie nie ma profilu.')
    const ownLists = lists.get(profile) ?? []
    const otherLists = ownLists.filter(({ id }) => listPath(profile, id) !== path)
    switch (write.kind) {
      case 'profiles': {
        const { sha, file } = await source.updateProfiles((file) => {
          if (!alive() || !canManageProfiles(this.state) ||
              !file.profiles.some(person => person.id === profile && !person.archived && person.role === 'admin')) {
            throw new Error(manageProfilesError)
          }
          for (const change of write.changes) {
            if (change.kind !== 'add' || file.profiles.some(person => person.id === change.id)) continue
            // Files may have appeared since the profile was added offline.
            if (Object.keys(this.tree!.files).some(path => path.startsWith('profiles/' + change.id + '/'))) {
              throw new ProfileConflict('Identyfikator osoby ma już zapisane dane: ' + change.id)
            }
          }
          return replayProfiles(file, write.changes)
        })
        await set(blobKey(sha), file, database)
        return { sha, records: { profiles: file.profiles } }
      }
      case 'delete': {
        if (write.sha && snapshot[path] === write.sha) await source.delete(path, write.sha)
        return { records: { lists: new Map(lists).set(profile, otherLists) } }
      }
      case 'user': {
        const own = users.get(profile)
        const saved = own?.[write.data.id]
        const data = applyUserChanges(saved, write)
        const sha = await this.upload(source, path, data, snapshot[path], saved)
        return { sha, records: { users: new Map(users).set(profile, { ...own, [data.id]: data }) } }
      }
      case 'list': {
        const saved = ownLists.find(({ id }) => id === write.data.id)
        const data = saved ? applyListOperations(saved, write) : write.data
        const sha = await this.upload(source, path, data, snapshot[path], saved)
        return { sha, records: { lists: new Map(lists).set(profile, [...otherLists, data]) } }
      }
    }
  }

  private async upload(source: LibrarySource, path: string, data: UserData | RecipeList, previous?: string, saved?: UserData | RecipeList) {
    // A lost response can leave the merged edit, including its timestamp, on GitHub already.
    if (previous && saved?.updatedAt === data.updatedAt && JSON.stringify(saved) === JSON.stringify(data)) return previous
    const sha = await source.write(path, data, previous)
    await set(blobKey(sha), data, database)
    return sha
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
        const stored = await keys(database)
        const blobs = stored.filter((key) => typeof key === 'string' && key.startsWith('blob:'))
        await delMany(blobs, database)
        // Blobs are shared across profiles. Invalidate their snapshots too, retaining any unmigrated edits.
        for (const key of stored) {
          if (typeof key !== 'string' || key === this.namespace || key.startsWith('blob:') || key.startsWith('outbox:')) continue
          await update<StoredLibrary | undefined>(key, saved => saved?.snapshot ? {
            revision: crypto.randomUUID(), snapshot: undefined, outbox: saved?.outbox,
          } : saved, database)
        }
      } else await clear(database)
      if (!preserveOutbox) this.cacheRevision = undefined
      this.publish({
        catalogue: null,
        photos: new Map(),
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
