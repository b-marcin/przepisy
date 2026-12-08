import type { ProfileChange, ProfilesFile, RecipeList, UserData } from '../../shared/recipe'
import { categoriesFile } from './categories'
import { mapLimited } from './map-limited'
import { assertRetains, invalidProfiles, profileFile, record, requireProfiles } from './profiles'

export type Snapshot = Record<string, string>
export type TreeSnapshot = { files: Snapshot; etag?: string }
export type Write = { kind: 'user'; data: UserData } | { kind: 'list'; data: RecipeList } | { kind: 'delete' } |
  { kind: 'profiles'; changes: ProfileChange[] }

export interface LibrarySource {
  snapshot(previous?: TreeSnapshot): Promise<TreeSnapshot>
  readonly restBudget?: { remaining: number; reset: number }
  readTexts(shas: string[]): Promise<Map<string, string>>
  readBlob(sha: string): Promise<Uint8Array<ArrayBuffer>>
  write(path: string, data: UserData | RecipeList, prevSha?: string): Promise<string>
  updateProfiles(apply: (current: ProfilesFile) => ProfilesFile): Promise<{ sha: string; file: ProfilesFile }>
  delete(path: string, prevSha?: string): Promise<void>
}

export class RateLimitError extends Error {
  constructor(readonly until: number) {
    super('GitHub rate limit')
  }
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

export async function readTextsViaBlobs(readBlob: LibrarySource['readBlob'], shas: string[]) {
  const decoder = new TextDecoder()
  return new Map(await mapLimited(shas, 6, async (sha) => [sha, decoder.decode(await readBlob(sha))]))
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

function base64Json(data: UserData | RecipeList | ProfilesFile) {
  const bytes = new TextEncoder().encode(JSON.stringify(data, null, 2) + '\n')
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
}

export class GitHubSource implements LibrarySource {
  private readonly root: string
  private budget?: LibrarySource['restBudget']
  private useREST = false

  constructor(private readonly token: string, private readonly owner: string, private readonly repo: string) {
    this.root = 'https://api.github.com/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo)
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
    return Uint8Array.from(atob(blob.content), (character) => character.charCodeAt(0))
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
      })
    }
    const missing = shas.filter((sha) => !texts.has(sha))
    const fallback = await readTextsViaBlobs((sha) => this.readBlob(sha), missing)
    return new Map([...texts, ...fallback])
  }

  private async graphqlTexts(shas: string[]) {
    const fields = shas.map((sha, index) =>
      'b' + index + ': object(oid: ' + JSON.stringify(sha) + ') { ... on Blob { oid text } }')
    const query = 'query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ' +
      fields.join('\n') + ' } }'
    const response = await this.send('https://api.github.com/graphql', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables: { owner: this.owner, name: this.repo } }),
    })
    if (!response.ok) throw new HttpError(response.status)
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
    return texts
  }

  private async currentSha(path: string) {
    try {
      const result: { sha: string } = await (await this.rest(path)).json()
      return result.sha
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return undefined
      throw error
    }
  }

  private async putContent(url: string, message: string, content: string, sha?: string) {
    const result: { content: { sha: string } } = await (await this.rest(url, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, content, sha }),
    })).json()
    return result.content.sha
  }

  async write(path: string, data: UserData | RecipeList, prevSha?: string) {
    const url = '/contents/' + path
    const content = base64Json(data)
    const save = (sha?: string) => this.putContent(url, 'Zapisz ' + path, content, sha)
    try {
      return await save(prevSha)
    } catch (error) {
      if (!(error instanceof HttpError) || ![409, 422].includes(error.status)) throw error
      return save(await this.currentSha(url))
    }
  }

  private async readProfiles() {
    const response = await this.rest('/contents/' + profileFile)
    const body = await response.text()
    try {
      const result: unknown = JSON.parse(body)
      if (!record(result) || typeof result.sha !== 'string' || !result.sha || typeof result.content !== 'string') {
        return null
      }
      const bytes = Uint8Array.from(atob(result.content.replace(/\s/g, '')), (character) => character.charCodeAt(0))
      return { sha: result.sha, file: requireProfiles(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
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

  async delete(path: string, prevSha?: string) {
    const url = '/contents/' + path
    const remove = async (sha?: string) => {
      if (!sha) return
      await this.rest(url, {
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
  }
}
