import type { RecipeList, UserData } from '../../shared/recipe'
import { mapLimited, type LibrarySource, type Snapshot } from './source'

const endpoint = import.meta.env.BASE_URL + '__fixtures/'

export class DevSource implements LibrarySource {
  private readonly writes = new Map<string, { sha: string; bytes: Uint8Array<ArrayBuffer> } | null>()

  async snapshot(): Promise<Snapshot> {
    const response = await fetch(endpoint + 'snapshot')
    if (!response.ok) throw new Error('Nie udało się otworzyć danych testowych.')
    const fixtures: Snapshot = await response.json()
    for (const [path, write] of this.writes) {
      if (write) fixtures[path] = write.sha
      else delete fixtures[path]
    }
    return fixtures
  }

  async readBlob(sha: string) {
    const local = [...this.writes.values()].find((write) => write?.sha === sha)
    if (local) return local.bytes
    const response = await fetch(endpoint + 'blob/' + sha)
    if (!response.ok) throw new Error('Brak pliku testowego.')
    return new Uint8Array(await response.arrayBuffer())
  }

  async readTexts(shas: string[]) {
    const decoder = new TextDecoder()
    return new Map(await mapLimited(shas, 6, async (sha) => [sha, decoder.decode(await this.readBlob(sha))]))
  }

  async write(path: string, data: UserData | RecipeList) {
    const bytes = new TextEncoder().encode(JSON.stringify(data))
    const digest = await crypto.subtle.digest('SHA-1', bytes)
    const sha = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
    this.writes.set(path, { sha, bytes })
    return sha
  }

  async delete(path: string) {
    this.writes.set(path, null)
  }
}
