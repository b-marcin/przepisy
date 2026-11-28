import type { ListId, ProfileId, ProfilesFile, RecipeId, RecipeList } from '../../shared/recipe'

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
    profiles.push({ id: item.id, name: item.name.trim(), role: item.role })
  }
  return { schema: 1, profiles }
}

export function parseList(value: unknown): RecipeList | null {
  if (!record(value) || value.schema !== 1 || !isListId(value.id) || typeof value.title !== 'string' ||
    !value.title || value.title !== value.title.trim() || value.title.length > 40 || !Array.isArray(value.recipeIds) ||
    !value.recipeIds.every(isRecipeId) || new Set(value.recipeIds).size !== value.recipeIds.length ||
    typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt)) ||
    typeof value.updatedAt !== 'string' || !Number.isFinite(Date.parse(value.updatedAt))) return null
  return { schema: 1, id: value.id, title: value.title, recipeIds: value.recipeIds, createdAt: value.createdAt, updatedAt: value.updatedAt }
}

export function listTitle(input: string, lists: readonly RecipeList[], except?: ListId) {
  const title = input.trim()
  if (!title) return { error: 'Wpisz nazwę listy.' }
  if (title.length > 40) return { error: 'Nazwa może mieć najwyżej 40 znaków.' }
  const folded = title.toLocaleLowerCase('pl')
  if (lists.some((list) => list.id !== except && list.title.toLocaleLowerCase('pl') === folded)) {
    return { error: 'Taka nazwa już istnieje' }
  }
  return { title }
}
