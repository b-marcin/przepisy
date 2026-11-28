import { clear, createStore, get, getMany, set } from 'idb-keyval'
import type { Recipe, RecipeId, RecipeImage, UserData } from '../../shared/recipe'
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
const imageBatchMs = 50

interface ImageFile {
  mime: RecipeImage['mime']
  paths: string[]
}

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

  private async readCatalogue(snapshot: Snapshot, allowFetch: boolean) {
    const files = Object.entries(snapshot).filter(([path]) => /^(recipes|user)\/[^/]+\.json$/.test(path))
    const json = <T,>(bytes: Uint8Array<ArrayBuffer>): T => JSON.parse(new TextDecoder().decode(bytes))
    const loaded = await mapLimited(files, readLimit, async ([path, sha]) => path.startsWith('recipes/')
      ? { kind: 'recipe' as const, recipe: await this.cached(sha, json<Recipe>, allowFetch) }
      : { kind: 'user' as const, user: await this.cached(sha, json<UserData>, allowFetch) })
    const recipes = loaded.flatMap((item) => item.kind === 'recipe' ? [item.recipe] : [])
    const users = loaded.flatMap((item) => item.kind === 'user' ? [[item.user.id, item.user] as const] : [])
    return {
      snapshot: { ...snapshot }, recipes, users: Object.fromEntries(users), images: {},
    } satisfies Catalogue
  }

  private async readCachedImages(catalogue: Catalogue) {
    const newest = [...catalogue.recipes].sort((a, b) =>
      Date.parse(b.source.capturedAt) - Date.parse(a.source.capturedAt))
    const previous = this.state.catalogue
    const files = new Map<string, ImageFile>()
    const seen = new Set<string>()
    for (const { image } of newest) {
      if (!image || seen.has(image.path)) continue
      const sha = catalogue.snapshot[image.path]
      if (!sha) continue
      seen.add(image.path)
      const existing = previous?.snapshot[image.path] === sha ? previous.images[image.path] : undefined
      if (existing) catalogue.images[image.path] = existing
      else {
        const file = files.get(sha)
        if (file) file.paths.push(image.path)
        else files.set(sha, { mime: image.mime, paths: [image.path] })
      }
    }
    if (!files.size) return []
    const blobs = await getMany<Blob>([...files.keys()].map(blobKey), database)
    return [...files].filter(([, { paths }], index) => {
      const blob = blobs[index]
      if (!blob) return true
      for (const path of paths) catalogue.images[path] = blob
      return false
    })
  }

  private async fetchImages(source: LibrarySource, files: [string, ImageFile][]) {
    let batch: Record<string, Blob> = {}
    let timer: ReturnType<typeof setTimeout> | undefined
    const flush = () => {
      timer = undefined
      const { catalogue } = this.state
      if (!catalogue || !Object.keys(batch).length) return
      this.publish({ catalogue: { ...catalogue, images: { ...catalogue.images, ...batch } } })
      batch = {}
    }
    try {
      await mapLimited(files, readLimit, async ([sha, { mime, paths }]) => {
        const blob = new Blob([await source.readBlob(sha)], { type: mime })
        await set(blobKey(sha), blob, database)
        for (const path of paths) batch[path] = blob
        timer ??= setTimeout(flush, imageBatchMs)
      })
    } finally {
      clearTimeout(timer)
      flush()
    }
  }

  private hydrate() {
    this.hydrated ??= (async () => {
      const saved = await get<StoredLibrary>(this.namespace, database)
      if (!saved) return
      this.publish({ outbox: saved.outbox })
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
      const catalogue = await this.readCatalogue(snapshot, true)
      const missingImages = await this.readCachedImages(catalogue)
      this.publish({ catalogue })
      await this.persist()
      while (!this.paused && this.state.outbox.size) {
        const first = this.state.outbox.entries().next()
        if (first.done) break
        const [id, data] = first.value
        const path = 'user/' + id + '.json'
        const current = this.state.catalogue ?? catalogue
        const sha = await source.writeUserData(data, current.snapshot[path])
        await set(blobKey(sha), data, database)
        const outbox = new Map(this.state.outbox)
        if (outbox.get(id) === data) outbox.delete(id)
        this.publish({
          catalogue: { ...current, users: { ...current.users, [id]: data }, snapshot: { ...current.snapshot, [path]: sha } },
          outbox,
        })
        await this.persist()
      }
      await this.fetchImages(source, missingImages)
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
