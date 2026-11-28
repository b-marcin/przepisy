import { useLayoutEffect, useSyncExternalStore } from 'react'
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

function parseRoute(hash: string): Route {
  const [path, query] = (hash.slice(1) || '/').split('?')
  for (const { pattern, resolve } of routes) {
    const match = pattern.exec(path)
    if (match) return resolve(match, new URLSearchParams(query))
  }
  return { kind: 'missing' }
}

export type ListRoute = Extract<Route, { kind: 'library' | 'lists' | 'list' }>

export function listRouteHref(route: Route) {
  switch (route.kind) {
    case 'library': return libraryHref
    case 'lists': return listsHref
    case 'list': return listHref(route.profile, route.id)
  }
}

export function routeKey(route: Route) {
  return listRouteHref(route) ?? (route.kind === 'recipe' || route.kind === 'cook' ? route.kind + '/' + route.id : route.kind)
}

const listeners = new Set<() => void>()
const positions = new Map<string, number>()
let navigation: { hash: string; route: Route; origin: ListRoute | null } = {
  hash: location.hash, route: parseRoute(location.hash), origin: null,
}

function readOrigin(): ListRoute | null {
  const state: unknown = history.state
  if (!state || typeof state !== 'object' || !('przepisyFrom' in state) || typeof state.przepisyFrom !== 'string') return null
  const route = parseRoute(state.przepisyFrom)
  return route.kind === 'library' || route.kind === 'lists' || route.kind === 'list' ? route : null
}

history.scrollRestoration = 'manual'
if (navigation.route.kind === 'recipe') history.replaceState({ przepisyFrom: null }, '')
window.addEventListener('hashchange', () => {
  const hash = location.hash
  const route = parseRoute(hash)
  // Back and Forward retain the source recorded when a recipe entry was created.
  if (route.kind === 'recipe' && history.state === null) {
    history.replaceState({ przepisyFrom: listRouteHref(navigation.route) ?? null }, '')
  }
  navigation = { hash, route, origin: route.kind === 'recipe' ? readOrigin() : null }
  listeners.forEach((listener) => listener())
})

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useRoute() {
  return useSyncExternalStore(subscribe, () => navigation)
}

export function useRouteScroll(route: Route, ready: boolean) {
  const href = listRouteHref(route)
  const key = routeKey(route)
  const restore = !!href && ready

  useLayoutEffect(() => {
    if (!href || !restore) {
      window.scrollTo(0, 0)
      return
    }
    const max = document.documentElement.scrollHeight - document.documentElement.clientHeight
    window.scrollTo(0, Math.min(positions.get(href) ?? 0, Math.max(0, max)))
    const remember = () => {
      // A queued scroll event can arrive after the browser changes the URL.
      if (location.hash === navigation.hash && listRouteHref(navigation.route) === href) positions.set(href, window.scrollY)
    }
    remember()
    window.addEventListener('scroll', remember, { passive: true })
    return () => window.removeEventListener('scroll', remember)
  }, [key, href, restore])
}
