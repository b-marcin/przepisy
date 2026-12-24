import { expect, it } from 'vitest'
import type { Recipe, RecipeId, UserData } from '../../shared/recipe'
import { available, emptyFilters, filterRecipes, libraryFacets, type LibraryView } from './library-filter'

import fixture from '../../fixtures/data/recipes/r900001.json?raw'

function recipe(id: string, fields: Partial<Recipe>): Recipe {
  return { ...JSON.parse(fixture), id, tags: [], difficulty: null, rating: null, times: { prepMin: null, totalMin: null }, ...fields }
}
const soup = 'VrkNavCategory-RPF-002', bread = 'VrkNavCategory-RPF-014'
const recipes = [
  recipe('r1', { title: 'Żurek', difficulty: 'łatwy', tags: ['obiad', 'obiad'], times: { prepMin: 5, totalMin: 30 } }),
  recipe('r2', { title: 'Chleb', difficulty: 'easy', tags: ['obiad', 'pieczywo'], times: { prepMin: 5, totalMin: 90 } }),
  recipe('r3', { title: 'Tort', difficulty: 'nieznany' }),
]
const lookup = new Map([['r1' as RecipeId, [soup]], ['r2' as RecipeId, [bread, soup]]])
const favorites = new Set(['r2'])
const user = ({ id }: Recipe): UserData => ({
  schema: 1, id, favorite: favorites.has(id), rating: null, note: '', cookedOn: id === 'r3' ? ['2026-01-01'] : [], updatedAt: '',
})
const find = (view: Partial<LibraryView>, categories: typeof lookup | null = lookup) =>
  filterRecipes(recipes, { ...emptyFilters, sort: 'title', ...view }, categories, user).map(({ id }) => id)

it('sorts recent captures by time even when their ISO timestamps use different offsets', () => {
  const captures = ['2026-03-10T12:00:00+02:00', '2026-03-10T11:00:00Z'].map((capturedAt, i) =>
    recipe('r' + i, { source: { ...recipes[0].source, capturedAt } }))
  const sorted = filterRecipes(captures, { ...emptyFilters, sort: 'recent' }, null, user)
  expect(sorted.map(({ id }) => id)).toEqual(['r1', 'r0'])
})

it('offers only choices that have recipes, with counts per recipe', () => {
  const facets = libraryFacets(recipes, lookup)
  expect(facets.categories.map(({ value, count }) => [value, count])).toEqual([[soup, 2], [bread, 1]])
  expect(facets.difficulties).toEqual([{ value: 'easy', label: 'Łatwe', count: 2 }])
  expect(facets.tags).toEqual(['obiad', 'pieczywo'])
  expect(libraryFacets(recipes, null).categories).toEqual([])
})

it('ignores a selected choice whose last recipe is gone', () => {
  const { categories } = libraryFacets(recipes.slice(0, 1), lookup)
  expect(available([bread, soup], categories)).toEqual([soup])
})

it.each<[string, Partial<LibraryView>, string[]]>([
  ['any selected category', { category: [soup, bread] }, ['r2', 'r1']],
  ['a category name in the search', { query: 'pieczywo' }, ['r2']],
  ['a title without diacritics', { query: 'zurek' }, ['r1']],
  ['difficulty', { difficulty: ['easy'] }, ['r2', 'r1']],
  ['total time, without recipes that have none', { time: ['60'] }, ['r1']],
  ['every selected tag', { tags: ['obiad', 'pieczywo'] }, ['r2']],
  ['favourites', { favorite: true }, ['r2']],
  ['nothing, most cooked first', { sort: 'cooked' }, ['r3', 'r1', 'r2']],
])('filters by %s', (_name, view, expected) => {
  expect(find(view)).toEqual(expected)
})
