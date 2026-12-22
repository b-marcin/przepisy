import { getMany, set } from 'idb-keyval'
import type { Recipe, RecipeImage } from '../../shared/recipe'
import { blobKey, database } from './library-cache'
import { RateLimitError, type LibrarySource, type Snapshot } from './source'

const photoLimit = 6
const reservedRequests = 300
const photoBatchMs = 50
const budgetGraceMs = 3_000

type Photos = ReadonlyMap<string, Blob>

export class PhotoLoader {
  private readonly interests = new Set<{ image: RecipeImage }>()
  private readonly reads = new Map<string, Promise<void>>()
  private readonly failed = new Set<string>()
  private readonly batch = new Map<string, Blob>()
  private batchTimer?: ReturnType<typeof setTimeout>
  private wakeTimer?: ReturnType<typeof setTimeout>

  constructor(private readonly options: {
    source: Promise<LibrarySource>
    canFetch: () => boolean
    snapshot: () => Snapshot | undefined
    photos: () => Photos
    onRateLimit: (error: RateLimitError) => void
    publish: (photos: Photos) => void
  }) {}

  /** The photos these recipes use that are already on this device. */
  async cached(recipes: readonly Recipe[], snapshot: Snapshot): Promise<Photos> {
    const shas = [...new Set(recipes.flatMap(({ image }) => (image && snapshot[image.path]) ?? []))]
    const loaded = this.options.photos()
    const missing = shas.filter(sha => !loaded.has(sha))
    const blobs = missing.length ? await getMany<Blob | undefined>(missing.map(blobKey), database) : []
    const stored = new Map(missing.map((sha, index) => [sha, blobs[index]]))
    // Read the loaded photos again: more may have arrived while the database was read.
    const current = this.options.photos()
    return new Map(shas.flatMap((sha): [string, Blob][] => {
      const blob = current.get(sha) ?? stored.get(sha)
      return blob ? [[sha, blob]] : []
    }))
  }

  request(image: RecipeImage): () => void {
    const interest = { image }
    this.interests.add(interest)
    void this.drain()
    return () => { this.interests.delete(interest) }
  }

  async drain() {
    if (!this.interests.size || !this.options.canFetch()) return
    const source = await this.options.source.catch(() => null)
    const snapshot = this.options.snapshot()
    if (!source || !snapshot || !this.options.canFetch()) return
    for (const { image: { path, mime } } of this.interests) {
      if (this.reads.size >= photoLimit) break
      const sha = snapshot[path]
      if (!sha || this.options.photos().has(sha) || this.reads.has(sha) || this.batch.has(sha) || this.failed.has(sha)) continue
      const budget = source.restBudget
      if (budget && budget.remaining < reservedRequests && budget.reset > Date.now()) {
        this.wakeTimer ??= setTimeout(() => {
          this.wakeTimer = undefined
          void this.drain()
        }, budget.reset - Date.now() + budgetGraceMs)
        break
      }
      this.reads.set(sha, this.fetchPhoto(source, sha, mime))
    }
  }

  private async fetchPhoto(source: LibrarySource, sha: string, mime: RecipeImage['mime']) {
    try {
      const blob = new Blob([await source.readBlob(sha)], { type: mime })
      await set(blobKey(sha), blob, database)
      if (!this.options.snapshot()) return
      this.batch.set(sha, blob)
      this.batchTimer ??= setTimeout(() => this.publishBatch(), photoBatchMs)
    } catch (error) {
      if (error instanceof RateLimitError) this.options.onRateLimit(error)
      else this.failed.add(sha)
    } finally {
      this.reads.delete(sha)
      void this.drain()
    }
  }

  private publishBatch() {
    this.batchTimer = undefined
    const photos = new Map(this.batch)
    this.batch.clear()
    if (this.options.snapshot()) this.options.publish(photos)
  }

  retryFailed() { this.failed.clear() }

  async settle() { await Promise.all(this.reads.values()) }

  stop() {
    clearTimeout(this.wakeTimer)
    clearTimeout(this.batchTimer)
    this.wakeTimer = this.batchTimer = undefined
    this.batch.clear()
  }
}
