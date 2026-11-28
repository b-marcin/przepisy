import { getMany, set } from 'idb-keyval'
import type { Recipe, RecipeImage } from '../../shared/recipe'
import { blobKey, database } from './library-cache'
import { RateLimitError, type LibrarySource, type Snapshot } from './source'

const photoLimit = 6
const reservedRequests = 300
const imageBatchMs = 50
const budgetGraceMs = 3_000

type PhotoCatalogue = { snapshot: Snapshot; recipes: readonly Recipe[]; images: Record<string, Blob> }

function imagePathsBySha({ recipes, snapshot }: PhotoCatalogue) {
  const files = new Map<string, string[]>()
  for (const { image } of recipes) {
    const sha = image && snapshot[image.path]
    if (!image || !sha) continue
    const paths = files.get(sha) ?? []
    paths.push(image.path)
    files.set(sha, paths)
  }
  return files
}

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
    catalogue: () => PhotoCatalogue | null
    onRateLimit: (error: RateLimitError) => void
    publish: (images: Record<string, Blob>) => void
  }) {}

  async readCachedImages(catalogue: PhotoCatalogue) {
    const previous = this.options.catalogue()
    const missing: [string, string[]][] = []
    for (const [sha, paths] of imagePathsBySha(catalogue)) {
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

  request(image: RecipeImage): () => void {
    const interest = { image }
    this.interests.add(interest)
    this.drain()
    return () => { this.interests.delete(interest) }
  }

  async drain() {
    if (!this.interests.size || !this.options.canFetch()) return
    const source = await this.options.source.catch(() => null)
    const catalogue = this.options.catalogue()
    if (!source || !catalogue || !this.options.canFetch()) return
    for (const { image: { path, mime } } of this.interests) {
      if (this.reads.size >= photoLimit) break
      const sha = catalogue.snapshot[path]
      if (!sha || catalogue.images[path] || this.reads.has(sha) || this.batch.has(sha) || this.failed.has(sha)) continue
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
      if (!this.options.catalogue()) return
      this.batch.set(sha, blob)
      this.batchTimer ??= setTimeout(() => this.publishBatch(), imageBatchMs)
    } catch (error) {
      if (error instanceof RateLimitError) this.options.onRateLimit(error)
      else this.failed.add(sha)
    } finally {
      this.reads.delete(sha)
      this.drain()
    }
  }

  private publishBatch() {
    this.batchTimer = undefined
    const catalogue = this.options.catalogue()
    const images: Record<string, Blob> = {}
    if (catalogue) for (const [sha, paths] of imagePathsBySha(catalogue)) {
      const blob = this.batch.get(sha)
      if (blob) for (const path of paths) images[path] = blob
    }
    this.batch.clear()
    if (catalogue) this.options.publish(images)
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
