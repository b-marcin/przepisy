import { useSyncExternalStore } from 'react'
import type { ListId, ProfileId, RecipeId } from '../../shared/recipe'

import { favoriteListId, isListId, isProfileId, isRecipeId } from './profiles'

type Route =
  | { kind: 'library' }
  | { kind: 'settings' }
  | { kind: 'lists' }
  | { kind: 'list'; profile: ProfileId; id: ListId | typeof favoriteListId }
  | { kind: 'recipe'; id: RecipeId }
  | { kind: 'cook'; id: RecipeId; step: number }
  | { kind: 'missing' }

const routes: { pattern: RegExp; resolve: (match: RegExpExecArray, query: URLSearchParams) => Route }[] = [
  { pattern: /^\/$/, resolve: () => ({ kind: 'library' }) },
  { pattern: /^\/listy$/, resolve: () => ({ kind: 'lists' }) },
  { pattern: /^\/listy\/([^/]+)\/([^/]+)$/, resolve: ([, profile, id]) =>
    isProfileId(profile) && (id === favoriteListId || isListId(id)) ? { kind: 'list', profile, id } : { kind: 'missing' } },
  { pattern: /^\/ustawienia$/, resolve: () => ({ kind: 'settings' }) },
  { pattern: /^\/r\/([^/]+)$/, resolve: ([, id]) => isRecipeId(id) ? { kind: 'recipe', id } : { kind: 'missing' } },
  { pattern: /^\/r\/([^/]+)\/cook$/, resolve: ([, id], query) => {
    const step = Number(query.get('krok'))
    return isRecipeId(id) ? { kind: 'cook', id, step: Number.isSafeInteger(step) && step > 0 ? step : 1 } : { kind: 'missing' }
  } },
]

export const libraryHref = '#/'
export const listsHref = '#/listy'
export const listHref = (profile: ProfileId, id: ListId | typeof favoriteListId) => listsHref + '/' + profile + '/' + id
export const settingsHref = '#/ustawienia'
export const recipeHref = (id: RecipeId) => '#/r/' + id
export const cookHref = (id: RecipeId, step = 1) => recipeHref(id) + '/cook?krok=' + step

function subscribe(listener: () => void) {
  window.addEventListener('hashchange', listener)
  return () => window.removeEventListener('hashchange', listener)
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => location.hash)
  const [path, query] = (hash.slice(1) || '/').split('?')
  for (const { pattern, resolve } of routes) {
    const match = pattern.exec(path)
    if (match) return resolve(match, new URLSearchParams(query))
  }
  return { kind: 'missing' }
}
