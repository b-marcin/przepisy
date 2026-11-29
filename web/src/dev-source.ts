import type { ProfilesFile, RecipeList, UserData } from '../../shared/recipe'
import { assertRetains, invalidProfiles, profileFile, requireProfiles } from './profiles'
import { readTextsViaBlobs, type LibrarySource, type Snapshot, type TreeSnapshot } from './source'

const endpoint = import.meta.env.BASE_URL + '__fixtures/'

export class DevSource implements LibrarySource {
  private readonly writes = new Map<string, { sha: string; bytes: Uint8Array<ArrayBuffer> } | null>()

  async snapshot(): Promise<TreeSnapshot> {
    const response = await fetch(endpoint + 'snapshot')
    if (!response.ok) throw new Error('Nie udało się otworzyć danych testowych.')
    const files: Snapshot = await response.json()
    for (const [path, write] of this.writes) {
      if (write) files[path] = write.sha
      else delete files[path]
    }
    return { files }
  }

  async readBlob(sha: string) {
    const local = [...this.writes.values()].find((write) => write?.sha === sha)
    if (local) return local.bytes
    const response = await fetch(endpoint + 'blob/' + sha)
    if (!response.ok) throw new Error('Brak pliku testowego.')
    return new Uint8Array(await response.arrayBuffer())
  }

  readTexts(shas: string[]) {
    return readTextsViaBlobs((sha) => this.readBlob(sha), shas)
  }

  private async makeBlob(data: UserData | RecipeList | ProfilesFile) {
    const bytes = new TextEncoder().encode(JSON.stringify(data))
    const digest = await crypto.subtle.digest('SHA-1', bytes)
    const sha = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
    return { sha, bytes }
  }

  async write(path: string, data: UserData | RecipeList) {
    const blob = await this.makeBlob(data)
    this.writes.set(path, blob)
    return blob.sha
  }

  async updateProfiles(apply: (current: ProfilesFile) => ProfilesFile) {
    for (;;) {
      const local = this.writes.get(profileFile)
      const sha = local?.sha ?? (await this.snapshot()).files[profileFile]
      if (!sha) throw new Error(invalidProfiles)
      const bytes = local?.bytes ?? await this.readBlob(sha)
      const current = requireProfiles(new TextDecoder().decode(bytes))
      const file = apply(structuredClone(current))
      assertRetains(current, file)
      const blob = await this.makeBlob(file)
      if (local !== this.writes.get(profileFile)) continue
      this.writes.set(profileFile, blob)
      return { sha: blob.sha, file }
    }
  }

  async delete(path: string) {
    this.writes.set(path, null)
  }
}
