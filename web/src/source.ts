import type { UserData } from '../../shared/recipe'

export type Snapshot = Record<string, string>

export interface LibrarySource {
  snapshot(): Promise<Snapshot>
  readBlob(sha: string): Promise<Uint8Array<ArrayBuffer>>
  writeUserData(data: UserData, prevSha?: string): Promise<string>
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

  constructor(private readonly token: string, owner: string, repo: string) {
    this.root = 'https://api.github.com/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo)
  }

  private async request(path: string, init?: RequestInit) {
    const headers = new Headers(init?.headers)
    headers.set('Authorization', 'Bearer ' + this.token)
    headers.set('Accept', 'application/vnd.github+json')
    const response = await fetch(this.root + path, {
      ...init,
      headers,
      cache: 'no-store',
    })
    if (!response.ok) throw new HttpError(response.status)
    return response
  }

  async snapshot(): Promise<Snapshot> {
    const result: { truncated?: boolean; tree: { path: string; type: string; sha: string }[] } =
      await (await this.request('/git/trees/HEAD?recursive=1')).json()
    if (result.truncated) throw new Error('Lista plików z GitHuba jest niepełna.')
    return Object.fromEntries(result.tree.filter(
      ({ type, path }) => type === 'blob' && /^(recipes|images|user)\//.test(path),
    ).map(({ path, sha }) => [path, sha]))
  }

  async readBlob(sha: string) {
    const blob: { content: string } = await (await this.request('/git/blobs/' + encodeURIComponent(sha))).json()
    return Uint8Array.from(atob(blob.content), (character) => character.charCodeAt(0))
  }

  async writeUserData(data: UserData, prevSha?: string) {
    const path = '/contents/user/' + encodeURIComponent(data.id) + '.json'
    const save = async (sha?: string) => {
      const bytes = new TextEncoder().encode(JSON.stringify(data, null, 2) + '\n')
      const body = JSON.stringify({
        message: 'Zapisz dane przepisu: ' + data.id,
        content: btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join('')),
        sha,
      })
      const result: { content: { sha: string } } = await (await this.request(path, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body,
      })).json()
      return result.content.sha
    }
    try {
      return await save(prevSha)
    } catch (error) {
      if (!(error instanceof HttpError) || ![409, 422].includes(error.status)) throw error
      const latest = await this.request(path).then((response) => response.json() as Promise<{ sha: string }>).catch((readError: unknown) => {
        if (readError instanceof HttpError && readError.status === 404) return undefined
        throw readError
      })
      return save(latest?.sha)
    }
  }
}
