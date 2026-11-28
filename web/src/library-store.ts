import { clear, createStore, get, set } from 'idb-keyval'
import type { Recipe, RecipeId, UserData } from '../../shared/recipe'
import { isAuthError, type LibrarySource, type Snapshot } from './source'

export type SyncStatus =
  | { kind: 'idle' }
  | { kind: 'syncing' }
  | { kind: 'synced'; at: number }
  | { kind: 'offline'; since: number }
  | { kind: 'authError' }
  | { kind: 'error'; message: string }

interface Catalogue {
  snapshot: Snapshot
  recipes: Recipe[]
  users: Record<string, UserData>
  images: Record<string, Blob>
}

interface LibraryState {
  catalogue: Catalogue | null
  outbox: ReadonlyMap<RecipeId, UserData>
  status: SyncStatus
}

interface StoredLibrary {
  snapshot: Snapshot | undefined
  outbox: Map<RecipeId, UserData>
}

const database = createStore('przepisy', 'library')
const blobKey = (sha: string) => 'blob:' + sha
const readLimit = 6

async function mapLimited<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  async function worker() {
    while (cursor < items.length) {
      const index = cursor++
      try {
        results[index] = await run(items[index])
      } catch (error) {
        cursor = items.length
        throw error
      }
    }
  }
  // Let active reads settle before a retry or cache reset can start.
  const workers = await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, worker))
  const failed = workers.find((worker) => worker.status === 'rejected')
  if (failed) throw failed.reason
  return results
}

export function userFor(state: LibraryState, id: RecipeId): UserData {
  return state.outbox.get(id) ?? state.catalogue?.users[id] ?? {
    schema: 1, id, favorite: false, rating: null, note: '', cookedOn: [], updatedAt: '',
  }
}

export class LibraryStore {
  private state: LibraryState = { catalogue: null, outbox: new Map(), status: { kind: 'idle' } }
  private readonly listeners = new Set<() => void>()
  private hydrated?: Promise<void>
  private active?: Promise<boolean>
  private persistence = Promise.resolve()
  private paused = false
  private offlineSince?: number

  constructor(
    private readonly source: Promise<LibrarySource>,
    private readonly namespace: string,
    private readonly online = () => navigator.onLine,
  ) {}

  getState = () => this.state

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private publish(patch: Partial<LibraryState>) {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach((listener) => listener())
  }

  private async cached<T>(sha: string, parse: (bytes: Uint8Array<ArrayBuffer>) => T, allowFetch: boolean): Promise<T> {
    const key = blobKey(sha)
    const existing = await get<T>(key, database)
    if (existing !== undefined) return existing
    if (!allowFetch) throw new Error('Niekompletna pamięć podręczna.')
    const value = parse(await (await this.source).readBlob(sha))
    await set(key, value, database)
    return value
  }

  private async read(snapshot: Snapshot, allowFetch: boolean): Promise<Catalogue> {
    const files = Object.entries(snapshot).filter(([path]) => /^(recipes|user)\/[^/]+\.json$/.test(path))
    const json = <T,>(bytes: Uint8Array<ArrayBuffer>): T => JSON.parse(new TextDecoder().decode(bytes))
    const loaded = await mapLimited(files, readLimit, async ([path, sha]) => path.startsWith('recipes/')
      ? { kind: 'recipe' as const, recipe: await this.cached(sha, json<Recipe>, allowFetch) }
      : { kind: 'user' as const, user: await this.cached(sha, json<UserData>, allowFetch) })
    const recipes = loaded.flatMap((item) => item.kind === 'recipe' ? [item.recipe] : [])
    const users = loaded.flatMap((item) => item.kind === 'user' ? [[item.user.id, item.user] as const] : [])
    const images = await mapLimited(recipes, readLimit, async ({ image }) => {
      const sha = image && snapshot[image.path]
      if (!image || !sha) return null
      const blob = await this.cached(sha, (bytes) => new Blob([bytes], { type: image.mime }), allowFetch)
      return [image.path, blob] as const
    })
    return { snapshot, recipes, users: Object.fromEntries(users), images: Object.fromEntries(images.filter((image) => image !== null)) }
  }

  private hydrate() {
    this.hydrated ??= (async () => {
      const saved = await get<StoredLibrary>(this.namespace, database)
      if (!saved) return
      this.publish({ outbox: saved.outbox })
      if (saved.snapshot) {
        const catalogue = await this.read(saved.snapshot, false).catch(() => null)
        this.publish({ catalogue })
      }
    })()
    return this.hydrated
  }

  private persist() {
    const saved: StoredLibrary = {
      snapshot: this.state.catalogue?.snapshot,
      outbox: new Map(this.state.outbox),
    }
    const write = this.persistence.then(() => set(this.namespace, saved, database))
    this.persistence = write.catch(() => {})
    return write
  }

  async edit(id: RecipeId, change: Partial<Pick<UserData, 'favorite' | 'rating' | 'note' | 'cookedOn'>>) {
    try {
      await this.hydrate()
      if (this.paused) return
      const outbox = new Map(this.state.outbox)
      outbox.set(id, { ...userFor(this.state, id), ...change, updatedAt: new Date().toISOString() })
      this.publish({ outbox })
      await this.persist()
      await this.sync()
    } catch (error) {
      this.failed(error)
    }
  }

  private failed(error: unknown) {
    if (!this.online() || error instanceof TypeError) {
      this.offlineSince ??= Date.now()
      this.publish({ status: { kind: 'offline', since: this.offlineSince } })
    } else {
      this.publish({ status: isAuthError(error) ? { kind: 'authError' } : {
        kind: 'error', message: error instanceof Error ? error.message : 'Nie udało się zsynchronizować biblioteki.',
      } })
    }
  }

  sync = (): Promise<boolean> => {
    if (this.paused) return Promise.resolve(false)
    return this.active ??= this.refreshPending()
  }

  private async refreshPending() {
    try {
      let synced: boolean
      do {
        synced = await this.refresh()
      } while (synced && !this.paused && this.state.outbox.size)
      return synced
    } finally {
      this.active = undefined
    }
  }

  private async refresh() {
    try {
      await this.hydrate()
      if (this.paused) return false
      if (!this.online()) throw new TypeError('Offline')
      this.publish({ status: { kind: 'syncing' } })
      const source = await this.source
      const snapshot = await source.snapshot()
      const catalogue = await this.read(snapshot, true)
      this.publish({ catalogue })
      await this.persist()
      while (!this.paused && this.state.outbox.size) {
        const first = this.state.outbox.entries().next()
        if (first.done) break
        const [id, data] = first.value
        const path = 'user/' + id + '.json'
        const sha = await source.writeUserData(data, catalogue.snapshot[path])
        await set(blobKey(sha), data, database)
        catalogue.users[id] = data
        catalogue.snapshot[path] = sha
        const outbox = new Map(this.state.outbox)
        if (outbox.get(id) === data) outbox.delete(id)
        this.publish({ catalogue: { ...catalogue }, outbox })
        await this.persist()
      }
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
      await this.active
      await this.persistence
      await clear(database)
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
    refresh()
    window.addEventListener('online', refresh)
    window.addEventListener('offline', offline)
    document.addEventListener('visibilitychange', refreshOnVisible)
    return () => {
      window.removeEventListener('online', refresh)
      window.removeEventListener('offline', offline)
      document.removeEventListener('visibilitychange', refreshOnVisible)
    }
  }
}
