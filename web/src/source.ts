import type { RecipeList, UserData } from '../../shared/recipe'

export type Snapshot = Record<string, string>
export type TreeSnapshot = { files: Snapshot; etag?: string }
export type Write = { kind: 'user'; data: UserData } | { kind: 'list'; data: RecipeList } | { kind: 'delete' }

export interface LibrarySource {
  snapshot(previous?: TreeSnapshot): Promise<Snapshot>
  readonly treeSnapshot?: TreeSnapshot
  readonly photosPausedUntil?: number
  readTexts(shas: string[]): Promise<Map<string, string>>
  readBlob(sha: string): Promise<Uint8Array<ArrayBuffer>>
  write(path: string, data: UserData | RecipeList, prevSha?: string): Promise<string>
  delete(path: string, prevSha?: string): Promise<void>
}

export class RateLimitError extends Error {
  constructor(readonly until: number) {
    super(rateLimitLabel(until))
  }
}

export function rateLimitLabel(until: number) {
  return 'Dostęp będzie wznowiony o ' + new Intl.DateTimeFormat('pl-PL', {
    hour: '2-digit', minute: '2-digit',
  }).format(until)
}

function numericHeader(headers: Headers, name: string) {
  const value = headers.get(name)
  if (!value || !/^\d+$/.test(value)) return undefined
  const number = Number(value)
  return Number.isSafeInteger(number) ? number : undefined
}

function retryTime(headers: Headers) {
  const now = Date.now()
  const retry = numericHeader(headers, 'retry-after')
  const reset = (numericHeader(headers, 'x-ratelimit-reset') ?? 0) * 1000
  if (retry !== undefined) return now + retry * 1000
  return reset > now ? reset : now + 60_000
}

export async function mapLimited<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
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
  const workers = await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, worker))
  const failed = workers.find((worker) => worker.status === 'rejected')
  if (failed) throw failed.reason
  return results
}
export class HttpError extends Error {
  constructor(readonly status: number) {
    super(status === 401 ? 'GitHub odrzucił token.' :
      status === 403 || status === 404 ? 'Brak dostępu do repozytorium.' :
      'GitHub zwrócił błąd (' + status + ').')
  }
}

export function isAuthError(error: unknown) {
  return error instanceof HttpError && [401, 403, 404].includes(error.status)
}

export class GitHubSource implements LibrarySource {
  private readonly root: string
  private tree?: TreeSnapshot
  private treeRequest?: Promise<Snapshot>
  private treeFailed = false
  private nextTreePoll = 0
  private restBudget?: { remaining: number; reset: number }
  private restPause = 0
  private useREST = false
  private textRequests: Promise<unknown> = Promise.resolve()

  constructor(private readonly token: string, private readonly owner: string, private readonly repo: string) {
    this.root = 'https://api.github.com/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo)
  }

  private async request(path: string, init?: RequestInit, graphql = false) {
    const headers = new Headers(init?.headers)
    headers.set('Authorization', 'Bearer ' + this.token)
    headers.set('Accept', 'application/vnd.github+json')
    const response = await fetch(graphql ? 'https://api.github.com/graphql' : this.root + path, {
      ...init,
      headers,
      cache: 'no-store',
    })
    if (!graphql) this.trackBudget(response.headers)
    if (response.status === 403 || response.status === 429) {
      const limited = response.headers.get('x-ratelimit-remaining') === '0' ||
        response.headers.has('retry-after') || /rate[ _]limit/i.test(await response.text())
      if (limited) {
        const until = retryTime(response.headers)
        if (!graphql) this.restPause = Math.max(this.restPause, until)
        throw new RateLimitError(until)
      }
    }
    if (!response.ok && (response.status !== 304 || graphql)) throw new HttpError(response.status)
    return response
  }

  private trackBudget(headers: Headers) {
    const remaining = numericHeader(headers, 'x-ratelimit-remaining')
    if (remaining === undefined) return
    const now = Date.now()
    const previousReset = this.restBudget?.reset ?? 0
    const reset = (numericHeader(headers, 'x-ratelimit-reset') ?? 0) * 1000 ||
      (previousReset > now ? previousReset : now + 60_000)
    if (!this.restBudget || reset > this.restBudget.reset) this.restBudget = { remaining, reset }
    else if (reset === this.restBudget.reset) this.restBudget.remaining = Math.min(remaining, this.restBudget.remaining)
  }

  get photosPausedUntil() {
    return Math.max(this.restPause, (this.restBudget?.remaining ?? Infinity) < 300 ? this.restBudget?.reset ?? 0 : 0)
  }

  get treeSnapshot() { return this.tree }

  async snapshot(previous?: TreeSnapshot): Promise<Snapshot> {
    if (this.treeRequest) return this.treeRequest
    this.tree ??= previous
    if (Date.now() < this.nextTreePoll && this.tree && !this.treeFailed) return this.tree.files
    this.treeRequest = this.pollTree()
    try {
      const files = await this.treeRequest
      this.treeFailed = false
      return files
    } catch (error) {
      this.treeFailed = true
      throw error
    } finally {
      this.treeRequest = undefined
    }
  }

  private async pollTree() {
    const wait = this.nextTreePoll - Date.now()
    if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait))
    this.nextTreePoll = Date.now() + 30_000
    const response = await this.request('/git/trees/HEAD?recursive=1', {
      headers: this.tree?.etag ? { 'If-None-Match': this.tree.etag } : undefined,
    })
    if (response.status === 304 && this.tree) return this.tree.files
    const result: { truncated?: boolean; tree: { path: string; type: string; sha: string }[] } =
      await response.json()
    if (result.truncated) throw new Error('Lista plików z GitHuba jest niepełna.')
    const files = Object.fromEntries(result.tree.filter(
      ({ type, path }) => type === 'blob' && (/^(recipes|images|profiles)\//.test(path) || path === 'profiles.json'),
    ).map(({ path, sha }) => [path, sha]))
    this.tree = { files, etag: response.headers.get('etag') ?? undefined }
    return files
  }

  async readBlob(sha: string) {
    const blob: { content: string } = await (await this.request('/git/blobs/' + encodeURIComponent(sha))).json()
    return Uint8Array.from(atob(blob.content), (character) => character.charCodeAt(0))
  }

  readTexts(shas: string[]): Promise<Map<string, string>> {
    const run = this.textRequests.then(() => this.fetchTexts([...new Set(shas)]))
    this.textRequests = run.catch(() => {})
    return run
  }

  private async fetchTexts(shas: string[]) {
    const texts = new Map<string, string>()
    if (!this.useREST) {
      const batches: string[][] = []
      for (let start = 0; start < shas.length; start += 100) batches.push(shas.slice(start, start + 100))
      await mapLimited(batches, 2, async (batch) => {
        if (this.useREST) return
        try {
          const values = await this.graphqlTexts(batch)
          for (const [sha, value] of values) texts.set(sha, value)
        } catch (error) {
          if (error instanceof RateLimitError) throw error
          this.useREST = true
        }
      })
    }
    const decoder = new TextDecoder()
    await mapLimited(shas.filter((sha) => !texts.has(sha)), 6, async (sha) => {
      texts.set(sha, decoder.decode(await this.readBlob(sha)))
    })
    return texts
  }

  private async graphqlTexts(shas: string[]) {
    const fields = shas.map((sha, index) =>
      'b' + index + ': object(oid: ' + JSON.stringify(sha) + ') { ... on Blob { oid text } }')
    const query = 'query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ' +
      fields.join('\n') + ' } }'
    const response = await this.request('', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables: { owner: this.owner, name: this.repo } }),
    }, true)
    const result: {
      errors?: { type?: string }[]
      data?: { repository?: Record<string, { oid?: unknown; text?: unknown } | null> | null }
    } = await response.json()
    if (result.errors?.some(({ type }) => type === 'RATE_LIMITED')) throw new RateLimitError(retryTime(response.headers))
    const repository = result.data?.repository
    if (!repository) throw new Error('Brak danych z GitHub GraphQL.')
    const texts = new Map<string, string>()
    shas.forEach((sha, index) => {
      const blob = repository['b' + index]
      if (blob?.oid === sha && typeof blob.text === 'string') texts.set(sha, blob.text.replace(/^\uFEFF/, ''))
    })
    if (texts.size < shas.length) this.useREST = true
    return texts
  }

  private async currentSha(path: string) {
    try {
      const result: { sha: string } = await (await this.request(path)).json()
      return result.sha
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return undefined
      throw error
    }
  }

  async write(path: string, data: UserData | RecipeList, prevSha?: string) {
    const url = '/contents/' + path
    const bytes = new TextEncoder().encode(JSON.stringify(data, null, 2) + '\n')
    const content = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
    const save = async (sha?: string) => {
      const result: { content: { sha: string } } = await (await this.request(url, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Zapisz ' + path, content, sha }),
      })).json()
      return result.content.sha
    }
    let sha: string
    try {
      sha = await save(prevSha)
    } catch (error) {
      if (!(error instanceof HttpError) || ![409, 422].includes(error.status)) throw error
      sha = await save(await this.currentSha(url))
    }
    if (this.tree) this.tree = { ...this.tree, files: { ...this.tree.files, [path]: sha } }
    return sha
  }

  async delete(path: string, prevSha?: string) {
    const url = '/contents/' + path
    const remove = async (sha?: string) => {
      if (!sha) return
      await this.request(url, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Usuń ' + path, sha }),
      })
    }
    try {
      await remove(prevSha ?? await this.currentSha(url))
    } catch (error) {
      if (!(error instanceof HttpError) || ![404, 409, 422].includes(error.status)) throw error
      await remove(await this.currentSha(url))
    }
    if (this.tree) {
      const files = { ...this.tree.files }
      delete files[path]
      this.tree = { ...this.tree, files }
    }
  }
}
