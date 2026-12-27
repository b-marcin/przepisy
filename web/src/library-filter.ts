import type { Recipe, UserData } from '../../shared/recipe'
import { categories } from '../../shared/categories'
import type { Catalogue } from './catalogue'
import { categoryNames } from './categories'
import { difficultyLevel, recipeSearch, reviewCount, type DifficultyLevel } from './food'

export const sorters = {
  recent: { label: 'Ostatnio dodane', compare: (a, b) => Date.parse(b.source.capturedAt) - Date.parse(a.source.capturedAt) },
  title: { label: 'Alfabetycznie', compare: (a, b) => a.title.localeCompare(b.title, 'pl') },
  cooked: { label: 'Najczęściej gotowane', compare: (a, b, user) => user(b).cookedOn.length - user(a).cookedOn.length },
  fastest: { label: 'Najkrótszy czas', compare: (a, b) => (a.times.totalMin ?? Infinity) - (b.times.totalMin ?? Infinity) },
  cookidoo: { label: 'Ocena Cookidoo', compare: (a, b) => {
    if (!a.rating || !b.rating) return Number(Boolean(b.rating)) - Number(Boolean(a.rating))
    return b.rating.value - a.rating.value || (reviewCount(b.rating.count) ?? -1) - (reviewCount(a.rating.count) ?? -1)
  } },
} satisfies Record<string, { label: string; compare: (a: Recipe, b: Recipe, user: (recipe: Recipe) => UserData) => number }>

export const buckets = [
  { value: '30', label: 'Do 30 min', match: (time: number) => time <= 30 },
  { value: '60', label: 'Do 60 min', match: (time: number) => time <= 60 },
  { value: 'long', label: 'Dłużej', description: 'Powyżej 60 min', match: (time: number) => time > 60 },
]

const difficulties: { value: DifficultyLevel; label: string }[] = [
  { value: 'easy', label: 'Łatwe' },
  { value: 'medium', label: 'Średnie' },
  { value: 'advanced', label: 'Zaawansowane' },
]

export type LibraryView = {
  query: string
  /** `open` lives here so the page keeps its height, and its scroll position, on the way back from a recipe. */
  pantry: { open: boolean; input: string; required: string[] }
  favorite: boolean
  time: string[]
  difficulty: DifficultyLevel[]
  category: string[]
  tags: string[]
  sort: keyof typeof sorters
}

export const emptyFilters = {
  query: '', pantry: { open: false, input: '', required: [] }, favorite: false, time: [], difficulty: [], category: [], tags: [],
}
let view: LibraryView = { ...emptyFilters, sort: 'recent' }
const viewListeners = new Set<() => void>()
export const getView = () => view

export function subscribeView(listener: () => void) {
  viewListeners.add(listener)
  return () => { viewListeners.delete(listener) }
}

export function updateView(change: Partial<LibraryView>) {
  view = { ...view, ...change }
  viewListeners.forEach((listener) => listener())
}

export function filterLibraryByCategory(id: string) {
  updateView({ ...emptyFilters, category: [id] })
}

export function isSort(value: unknown): value is LibraryView['sort'] {
  return typeof value === 'string' && Object.hasOwn(sorters, value)
}

export interface FilterOption<T extends string = string> { value: T; label: string; count: number }

export interface LibraryFacets {
  categories: FilterOption[]
  difficulties: FilterOption<DifficultyLevel>[]
  /** The most frequent first. */
  tags: string[]
}

function countBy<T extends string>(recipes: readonly Recipe[], values: (recipe: Recipe) => readonly T[]) {
  const counts = new Map<T, number>()
  for (const recipe of recipes) for (const value of new Set(values(recipe))) counts.set(value, (counts.get(value) ?? 0) + 1)
  return counts
}

/** The filter choices these recipes offer. */
export function libraryFacets(recipes: readonly Recipe[], lookup: Catalogue['categories']): LibraryFacets {
  const categoryCounts = countBy(recipes, ({ id }) => lookup?.get(id) ?? [])
  const difficultyCounts = countBy(recipes, ({ difficulty }) => {
    const level = difficultyLevel(difficulty)
    return level ? [level] : []
  })
  const tagCounts = countBy(recipes, ({ tags }) => tags)
  const options = <T extends string>(choices: { value: T; label: string }[], counts: ReadonlyMap<T, number>) =>
    choices.flatMap(choice => {
      const count = counts.get(choice.value)
      return count ? [{ ...choice, count }] : []
    })
  return {
    categories: options(categories.map(({ id, name }) => ({ value: id, label: name })), categoryCounts),
    difficulties: options(difficulties, difficultyCounts),
    tags: [...tagCounts.keys()].sort((a, b) => (tagCounts.get(b) ?? 0) - (tagCounts.get(a) ?? 0) || a.localeCompare(b, 'pl')),
  }
}

/** The part of a selection that still has recipes behind it. */
export function available<T extends string>(selected: readonly T[], options: readonly FilterOption<T>[]) {
  return selected.filter(value => options.some(option => option.value === value))
}

export function filterRecipes(recipes: readonly Recipe[], view: Omit<LibraryView, 'pantry'>, lookup: Catalogue['categories'],
  user: (recipe: Recipe) => UserData) {
  const { query, favorite, time, difficulty, category, tags, sort } = view
  const matches = recipeSearch(query)
  const bucket = buckets.find(({ value }) => time.includes(value))
  return recipes.filter((recipe) => {
    const ids = lookup?.get(recipe.id) ?? []
    const level = difficultyLevel(recipe.difficulty)
    return (!category.length || ids.some(id => category.includes(id))) &&
      (!favorite || user(recipe).favorite) &&
      (!bucket || recipe.times.totalMin !== null && bucket.match(recipe.times.totalMin)) &&
      tags.every(tag => recipe.tags.includes(tag)) &&
      (!difficulty.length || level !== null && difficulty.includes(level)) &&
      matches(recipe, query ? ids.map(id => categoryNames.get(id) ?? '') : [])
  }).sort((a, b) => sorters[sort].compare(a, b, user))
}
