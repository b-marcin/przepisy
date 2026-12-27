import type { ProfilesFile, RecipeList, UserData } from '../../shared/recipe'
import { decodeBase64, encodeBase64 } from './base64'
import { categoriesFile } from './categories'
import type { Connection } from './device'
import { mapLimited } from './map-limited'
import { assertRetains, invalidProfiles, profileFile, record, requireProfiles } from './profiles'

export type Snapshot = Record<string, string>
export type TreeSnapshot = { files: Snapshot; etag?: string }

export interface LibrarySource {
  snapshot(previous?: TreeSnapshot): Promise<TreeSnapshot>
  readonly restBudget?: { remaining: number; reset: number }
  readTexts(shas: string[]): Promise<Map<string, string>>
  readBlob(sha: string): Promise<Uint8Array<ArrayBuffer>>
  write(path: string, data: UserData | RecipeList, prevSha?: string): Promise<string>
  updateProfiles(apply: (current: ProfilesFile) => ProfilesFile): Promise<{ sha: string; file: ProfilesFile }>
  delete(path: string, prevSha: string): Promise<void>
}

export class RateLimitError extends Error {
  constructor(readonly until: number) {
    super('GitHub rate limit')
  }
}

// Parallel reads can fail for different reasons. Respect the latest retry deadline.
const retryDeadline = (error: unknown) => error instanceof RateLimitError ? error.until : 0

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
  const retryDate = retry === undefined ? Date.parse(headers.get('retry-after') ?? '') : now + retry * 1000
  if (retryDate >= now) return headers.get('x-ratelimit-remaining') === '0' ? Math.max(retryDate, reset) : retryDate
  return reset > now ? reset : now + 60_000
}

export async function readTextsViaBlobs(readBlob: LibrarySource['readBlob'], shas: string[]) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  return new Map(await mapLimited(shas, 6, async (sha): Promise<[string, string]> => {
    const bytes = await readBlob(sha)
    // Let the catalogue flag invalid UTF-8 just like other unreadable JSON.
    try { return [sha, decoder.decode(bytes)] } catch { return [sha, ''] }
  }, retryDeadline))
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

export function isRepositoryName(value: unknown): value is string {
  return typeof value === 'string' && /^[\w.-]+\/[\w.-]+$/.test(value) &&
    value.split('/').every(part => part !== '.' && part !== '..')
}

function base64Json(data: UserData | RecipeList | ProfilesFile) {
  return encodeBase64(JSON.stringify(data, null, 2) + '\n')
}

export class GitHubSource implements LibrarySource {
  private readonly token: string
  private readonly owner: string
  private readonly name: string
  private readonly root: string
  private budget?: LibrarySource['restBudget']
  private useREST = false

  constructor({ token, repo }: Connection) {
    this.token = token
    ;[this.owner, this.name] = repo.split('/')
    this.root = 'https://api.github.com/repos/' + encodeURIComponent(this.owner) + '/' + encodeURIComponent(this.name)
  }

  private async send(url: string, init?: RequestInit) {
    const headers = new Headers(init?.headers)
    headers.set('Authorization', 'Bearer ' + this.token)
    headers.set('Accept', 'application/vnd.github+json')
    const response = await fetch(url, {
      ...init,
      headers,
      cache: 'no-store',
    })
    if (response.status === 403 || response.status === 429) {
      const limited = response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0' ||
        response.headers.has('retry-after') || /rate[ _]limit/i.test(await response.text())
      if (limited) throw new RateLimitError(retryTime(response.headers))
    }
    return response
  }

  private async rest(path: string, init?: RequestInit) {
    const response = await this.send(this.root + path, init)
    this.trackBudget(response.headers)
    if (!response.ok) throw new HttpError(response.status)
    return response
  }

  private trackBudget(headers: Headers) {
    const remaining = numericHeader(headers, 'x-ratelimit-remaining')
    if (remaining === undefined) return
    const now = Date.now()
    const previousReset = this.budget?.reset ?? 0
    const reset = (numericHeader(headers, 'x-ratelimit-reset') ?? 0) * 1000 ||
      (previousReset > now ? previousReset : now + 60_000)
    if (!this.budget || reset > previousReset) this.budget = { remaining, reset }
    else if (reset === previousReset) this.budget.remaining = Math.min(remaining, this.budget.remaining)
  }

  get restBudget() { return this.budget }

  async snapshot(previous?: TreeSnapshot): Promise<TreeSnapshot> {
    const response = await this.send(this.root + '/git/trees/HEAD?recursive=1', {
      headers: previous?.etag ? { 'If-None-Match': previous.etag } : undefined,
    })
    this.trackBudget(response.headers)
    if (response.status === 304 && previous) return previous
    if (!response.ok) throw new HttpError(response.status)
    const result: { truncated?: boolean; tree: { path: string; type: string; sha: string }[] } =
      await response.json()
    if (result.truncated) throw new Error('Lista plików z GitHuba jest niepełna.')
    const files = Object.fromEntries(result.tree.filter(
      ({ type, path }) => type === 'blob' && (/^(recipes|images|profiles)\//.test(path) || path === profileFile || path === categoriesFile),
    ).map(({ path, sha }) => [path, sha]))
    return { files, etag: response.headers.get('etag') ?? undefined }
  }

  async readBlob(sha: string) {
    const blob: { content: string } = await (await this.rest('/git/blobs/' + encodeURIComponent(sha))).json()
    return decodeBase64(blob.content)
  }

  async readTexts(requested: string[]) {
    const shas = [...new Set(requested)]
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
      }, retryDeadline)
    }
    const missing = shas.filter((sha) => !texts.has(sha))
    const fallback = await readTextsViaBlobs((sha) => this.readBlob(sha), missing)
    return new Map([...texts, ...fallback])
  }

  private async graphqlTexts(shas: string[]) {
    const fields = shas.map((sha, index) =>
      'b' + index + ': object(oid: ' + JSON.stringify(sha) + ') { ... on Blob { oid isTruncated text } }')
    const query = 'query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ' +
      fields.join('\n') + ' } }'
    const response = await this.send('https://api.github.com/graphql', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables: { owner: this.owner, name: this.name } }),
    })
    if (!response.ok) throw new HttpError(response.status)
    const result: {
      errors?: { type?: string }[]
      data?: { repository?: Record<string, { oid?: unknown; isTruncated?: unknown; text?: unknown } | null> | null }
    } = await response.json()
    if (result.errors?.some(({ type }) => type === 'RATE_LIMITED')) throw new RateLimitError(retryTime(response.headers))
    const repository = result.data?.repository
    if (!repository) throw new Error('Brak danych z GitHub GraphQL.')
    const texts = new Map<string, string>()
    shas.forEach((sha, index) => {
      const blob = repository['b' + index]
      // GitHub cuts large files short here. Those are read through REST with the other missing ones.
      if (blob?.oid === sha && !blob.isTruncated && typeof blob.text === 'string') texts.set(sha, blob.text.replace(/^\uFEFF/, ''))
    })
    return texts
  }

  private async putContent(url: string, message: string, content: string, sha?: string) {
    const result: { content: { sha: string } } = await (await this.rest(url, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, content, sha }),
    })).json()
    return result.content.sha
  }

  async write(path: string, data: UserData | RecipeList, prevSha?: string) {
    return this.putContent('/contents/' + path, 'Zapisz ' + path, base64Json(data), prevSha)
  }

  private async readProfiles() {
    const response = await this.rest('/contents/' + profileFile)
    const body = await response.text()
    try {
      const result: unknown = JSON.parse(body)
      if (!record(result) || typeof result.sha !== 'string' || !result.sha || typeof result.content !== 'string') {
        return null
      }
      return { sha: result.sha, file: requireProfiles(new TextDecoder('utf-8', { fatal: true }).decode(decodeBase64(result.content))) }
    } catch {
      return null
    }
  }

  async inviteProfiles(): Promise<ProfilesFile | null> {
    try {
      return (await this.readProfiles())?.file ?? null
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 404) throw error
      // GitHub also returns 404 for inaccessible private repositories.
      await this.rest('')
      return null
    }
  }

  async updateProfiles(apply: (current: ProfilesFile) => ProfilesFile) {
    const url = '/contents/' + profileFile
    for (let attempt = 1; ; attempt++) {
      const result = await this.readProfiles().catch((error: unknown) => {
        if (error instanceof HttpError && error.status === 404) return null
        throw error
      })
      if (!result) throw new Error(invalidProfiles)
      const { sha, file: current } = result
      const file = apply(structuredClone(current))
      assertRetains(current, file)
      try {
        return { sha: await this.putContent(url, 'Zaktualizuj profile', base64Json(file), sha), file }
      } catch (error) {
        if (attempt === 3 || !(error instanceof HttpError) || ![409, 422].includes(error.status)) throw error
      }
    }
  }

  async delete(path: string, prevSha: string) {
    await this.rest('/contents/' + path, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Usuń ' + path, sha: prevSha }),
    })
  }
}
