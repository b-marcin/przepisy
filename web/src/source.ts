import type { RecipeList, UserData } from '../../shared/recipe'

export type Snapshot = Record<string, string>
export type Write = { kind: 'user'; data: UserData } | { kind: 'list'; data: RecipeList } | { kind: 'delete' }

export interface LibrarySource {
  snapshot(): Promise<Snapshot>
  readBlob(sha: string): Promise<Uint8Array<ArrayBuffer>>
  write(path: string, data: UserData | RecipeList, prevSha?: string): Promise<string>
  delete(path: string, prevSha?: string): Promise<void>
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
      ({ type, path }) => type === 'blob' && (/^(recipes|images|profiles)\//.test(path) || path === 'profiles.json'),
    ).map(({ path, sha }) => [path, sha]))
  }

  async readBlob(sha: string) {
    const blob: { content: string } = await (await this.request('/git/blobs/' + encodeURIComponent(sha))).json()
    return Uint8Array.from(atob(blob.content), (character) => character.charCodeAt(0))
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
    try {
      return await save(prevSha)
    } catch (error) {
      if (!(error instanceof HttpError) || ![409, 422].includes(error.status)) throw error
      return save(await this.currentSha(url))
    }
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
  }
}
