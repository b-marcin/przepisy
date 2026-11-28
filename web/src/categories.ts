import { categories } from '../../shared/categories'
import type { CategoriesFile, RecipeId } from '../../shared/recipe'
import { isRecipeId, record } from './profiles'

export const categoriesFile = 'categories.json'
export const categoryNames = new Map(categories.map(({ id, name }) => [id, name]))

export function parseCategories(value: unknown): ReadonlyMap<RecipeId, readonly string[]> | null {
  if (!record(value) || value.schema !== 1 || !record(value.recipes) || Array.isArray(value.recipes)) return null

  const recipes = new Map<RecipeId, CategoriesFile['recipes'][string]>()
  for (const [id, ids] of Object.entries(value.recipes)) {
    if (!isRecipeId(id) || !Array.isArray(ids) || !ids.every((id: unknown) => typeof id === 'string')) return null
    recipes.set(id, [...new Set(ids.filter((id) => categoryNames.has(id)))])
  }
  return recipes
}
