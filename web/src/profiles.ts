import type { ListId, Profile, ProfileChange, ProfileId, ProfilesFile, RecipeId, RecipeList } from '../../shared/recipe'

export const favoriteListId = 'ulubione'

export function isProfileId(value: unknown): value is ProfileId {
  return typeof value === 'string' && /^[a-z0-9-]+$/.test(value)
}

export function isRecipeId(value: unknown): value is RecipeId {
  return typeof value === 'string' && /^r\d+$/.test(value)
}

export function isListId(value: unknown): value is ListId {
  return typeof value === 'string' && value !== favoriteListId && /^[a-zA-Z0-9_-]+$/.test(value)
}

export function newListId(): ListId {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'
  const id = Array.from(crypto.getRandomValues(new Uint8Array(10)), (byte) => alphabet[byte & 31]).join('')
  if (!isListId(id)) throw new Error('Nie udało się utworzyć identyfikatora listy.')
  return id
}

export const profileFile = 'profiles.json'
export const invalidProfiles = 'Plik profiles.json jest nieprawidłowy. Nic nie zapisano.'
export const userPath = (profile: ProfileId, id: RecipeId) => 'profiles/' + profile + '/user/' + id + '.json'
export const listPath = (profile: ProfileId, id: ListId) => 'profiles/' + profile + '/lists/' + id + '.json'

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function parseProfiles(value: unknown): ProfilesFile | null {
  if (!record(value) || value.schema !== 1 || !Array.isArray(value.profiles) || !value.profiles.length) return null
  const profiles: ProfilesFile['profiles'] = []
  const entries: unknown[] = value.profiles
  for (const item of entries) {
    if (!record(item) || !isProfileId(item.id) || typeof item.name !== 'string' || !item.name.trim() ||
      (item.role !== 'admin' && item.role !== 'member') || profiles.some(({ id }) => id === item.id)) return null
    profiles.push({ id: item.id, name: item.name.trim(), role: item.role, ...(item.archived === true && { archived: true }) })
  }
  return { schema: 1, profiles }
}

export function requireProfiles(text: string): ProfilesFile {
  try {
    const file = parseProfiles(JSON.parse(text))
    if (file) return file
  } catch {
    throw new Error(invalidProfiles)
  }
  throw new Error(invalidProfiles)
}

export function activeProfiles(profiles: readonly Profile[]) {
  return profiles.filter(({ archived }) => !archived)
}

export class ProfileConflict extends Error {}

export function applyProfileChanges(file: ProfilesFile, changes: readonly ProfileChange[]): ProfilesFile {
  const profiles = [...file.profiles]
  const collisions = new Set<ProfileId>()
  const allocated = new Set(file.profiles.map(person => person.id))
  for (const change of changes) {
    if (change.kind !== 'add') continue
    if (allocated.has(change.id)) collisions.add(change.id)
    allocated.add(change.id)
  }
  // A later rename can free a name that blocked an add during conflict replay.
  let previous: Profile[]
  do {
    previous = [...profiles]
    for (const change of changes) {
      if (collisions.has(change.id)) continue
      const index = profiles.findIndex(({ id }) => id === change.id)
      const profile = profiles[index]
      switch (change.kind) {
        case 'add':
          if (!profile && !profiles.some(({ name }) => name.toLocaleLowerCase('pl') === change.name.toLocaleLowerCase('pl'))) {
            profiles.push({ id: change.id, name: change.name, role: 'member' })
          }
          break
        case 'rename':
          if (profile) profiles[index] = { ...profile, name: change.name }
          break
        case 'archive':
          if (profile?.role === 'member') {
            const { id, name, role } = profile
            profiles[index] = change.archived ? { id, name, role, archived: true } : { id, name, role }
          }
          break
        default: {
          const exhaustive: never = change
          throw new Error('Nieznana zmiana profilu: ' + exhaustive)
        }
      }
    }
  } while (profiles.length !== previous.length || profiles.some(({ name }, index) => name !== previous[index].name))
  return { ...file, profiles }
}

export function replayProfiles(file: ProfilesFile, changes: readonly ProfileChange[]) {
  const additions = changes.filter(change => change.kind === 'add')
  if (new Set(additions.map(change => change.id)).size !== additions.length) {
    throw new ProfileConflict('Dwie osoby mają ten sam identyfikator.')
  }
  const result = applyProfileChanges(file, changes)
  for (const change of additions) {
    const existing = file.profiles.find(person => person.id === change.id)
    if (existing) {
      const expected = applyProfileChanges({ schema: 1, profiles: [] }, changes.filter(item => item.id === change.id)).profiles[0]
      if (existing.role !== 'member' || existing.name !== expected.name || existing.archived !== expected.archived) {
        throw new ProfileConflict('Identyfikator osoby jest już zajęty: ' + change.id)
      }
    } else if (!result.profiles.some(person => person.id === change.id)) {
      throw new ProfileConflict('Taka osoba już istnieje: ' + change.name)
    }
  }
  for (const change of changes) {
    const target = result.profiles.find(person => person.id === change.id)
    if (!target) throw new ProfileConflict('Profil już nie istnieje: ' + change.id)
    if (change.kind === 'archive' && target.role !== 'member') {
      throw new ProfileConflict('Nie można zmienić widoczności administratora: ' + target.name)
    }
  }
  assertRetains(file, result)
  return result
}

export function assertRetains(before: ProfilesFile, after: ProfilesFile) {
  const next = parseProfiles(after)
  const roles = new Map(next?.profiles.map(({ id, role }) => [id, role]))
  if (!next || before.profiles.some(({ id, role }) => roles.get(id) !== role) ||
    next.profiles.filter(({ role }) => role === 'admin').length !== before.profiles.filter(({ role }) => role === 'admin').length ||
    !activeProfiles(next.profiles).some(({ role }) => role === 'admin')) {
    throw new Error('Zmiana naruszyłaby skład osób w profiles.json. Nic nie zapisano.')
  }
  for (const { id, name } of next.profiles) {
    if (before.profiles.some((profile) => profile.id === id && profile.name === name)) continue
    const checked = profileName(name, next.profiles, id)
    if (checked.error !== undefined) throw new ProfileConflict(checked.error)
  }
}

export function newProfileId(name: string, taken: ReadonlySet<string>): ProfileId {
  const base = name.toLocaleLowerCase('pl').normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/g, 'l')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'osoba'
  let id = base + '-' + crypto.randomUUID()
  while (taken.has(id)) id = base + '-' + crypto.randomUUID()
  if (!isProfileId(id)) throw new Error('Nie udało się utworzyć identyfikatora osoby.')
  return id
}

export function profileName(input: string, profiles: readonly Profile[], except?: ProfileId) {
  const name = input.trim()
  if (!name) return { error: 'Wpisz imię.' }
  if (name.length > 40) return { error: 'Imię może mieć najwyżej 40 znaków.' }
  const folded = name.toLocaleLowerCase('pl')
  if (profiles.some((profile) => profile.id !== except && profile.name.toLocaleLowerCase('pl') === folded)) {
    return { error: 'Taka osoba już istnieje.' }
  }
  return { name }
}

export function parseList(value: unknown): RecipeList | null {
  if (!record(value) || value.schema !== 1 || !isListId(value.id) || typeof value.title !== 'string' ||
    !value.title || value.title !== value.title.trim() || value.title.length > 40 || !Array.isArray(value.recipeIds) ||
    !value.recipeIds.every(isRecipeId) || new Set(value.recipeIds).size !== value.recipeIds.length ||
    typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt)) ||
    typeof value.updatedAt !== 'string' || !Number.isFinite(Date.parse(value.updatedAt))) return null
  return { schema: 1, id: value.id, title: value.title, recipeIds: value.recipeIds, createdAt: value.createdAt, updatedAt: value.updatedAt }
}

export function listWithTitle(title: string, lists: readonly RecipeList[], except?: ListId) {
  const folded = title.toLocaleLowerCase('pl')
  return lists.find(list => list.id !== except && list.title.toLocaleLowerCase('pl') === folded)
}

export function listTitle(input: string, lists: readonly RecipeList[], except?: ListId) {
  const title = input.trim()
  if (!title) return { error: 'Wpisz nazwę listy.' }
  if (title.length > 40) return { error: 'Nazwa może mieć najwyżej 40 znaków.' }
  if (title.toLocaleLowerCase('pl') === favoriteListId || listWithTitle(title, lists, except)) {
    return { error: 'Taka nazwa już istnieje' }
  }
  return { title }
}
