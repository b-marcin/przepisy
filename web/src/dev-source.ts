import type { UserData } from '../../shared/recipe'
import type { LibrarySource, Snapshot } from './source'

const endpoint = import.meta.env.BASE_URL + '__fixtures/'

export class DevSource implements LibrarySource {
  private readonly writes = new Map<string, { sha: string; bytes: Uint8Array<ArrayBuffer> }>()

  async snapshot(): Promise<Snapshot> {
    const response = await fetch(endpoint + 'snapshot')
    if (!response.ok) throw new Error('Nie udało się otworzyć danych testowych.')
    const fixtures: Snapshot = await response.json()
    return { ...fixtures, ...Object.fromEntries([...this.writes].map(([path, { sha }]) => [path, sha])) }
  }

  async readBlob(sha: string) {
    const local = [...this.writes.values()].find((write) => write.sha === sha)
    if (local) return local.bytes
    const response = await fetch(endpoint + 'blob/' + sha)
    if (!response.ok) throw new Error('Brak pliku testowego.')
    return new Uint8Array(await response.arrayBuffer())
  }

  async writeUserData(data: UserData) {
    const bytes = new TextEncoder().encode(JSON.stringify(data))
    const digest = await crypto.subtle.digest('SHA-1', bytes)
    const sha = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
    this.writes.set('user/' + data.id + '.json', { sha, bytes })
    return sha
  }
}
