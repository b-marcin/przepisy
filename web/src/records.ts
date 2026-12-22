import type { Recipe, UserData } from '../../shared/recipe'
import { isRecipeId, record } from './profiles'

const text = (value: unknown) => typeof value === 'string'
const optionalText = (value: unknown) => value === null || text(value)
const amount = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0
const all = (value: unknown, check: (item: unknown) => boolean) => Array.isArray(value) && value.every(check)
const date = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value))

function segment(value: unknown) {
  if (!record(value)) return false
  if (value.kind === 'text') return text(value.text)
  const s = value.setting
  return value.kind === 'tm' && record(s) && text(s.raw) &&
    (s.durationSec === null || amount(s.durationSec)) && optionalText(s.speed) &&
    optionalText(s.temperature) && typeof s.reverse === 'boolean' &&
    (s.mode === null || s.mode === 'dough' || s.mode === 'turbo' || s.mode === 'steam' || s.mode === 'other') &&
    all(s.glyphs, text)
}

function isRecipe(value: unknown): value is Recipe {
  if (!record(value) || value.schema !== 1 || !isRecipeId(value.id) ||
      typeof value.title !== 'string' || !value.title.trim() || typeof value.lang !== 'string' ||
      !record(value.source) || value.source.site !== 'cookidoo' || typeof value.source.url !== 'string' ||
      URL.parse(value.source.url)?.protocol !== 'https:' || !date(value.source.capturedAt)) return false
  const { times, servings, rating, image, nutrition } = value
  return record(times) && (times.totalMin === null || amount(times.totalMin)) &&
    (times.prepMin === null || amount(times.prepMin)) && optionalText(value.difficulty) && optionalText(value.country) &&
    (servings === null || record(servings) && amount(servings.amount) && text(servings.unit)) &&
    (rating === null || record(rating) && amount(rating.value) && text(rating.count)) &&
    (image === null || record(image) && typeof image.path === 'string' && image.path.startsWith('images/') &&
      text(image.mime) && (image.width === null || amount(image.width)) && (image.height === null || amount(image.height))) &&
    (nutrition === null || record(nutrition) && optionalText(nutrition.per) &&
      all(nutrition.items, item => record(item) && text(item.name) && text(item.value))) &&
    [value.tags, value.devices, value.utensils, value.appliances, value.tips].every(items => all(items, text)) &&
    Array.isArray(value.ingredientGroups) && value.ingredientGroups.length > 0 &&
    value.ingredientGroups.every(group => record(group) && optionalText(group.title) &&
      Array.isArray(group.items) && group.items.length > 0 && group.items.every(item =>
        record(item) && text(item.text) && optionalText(item.note) &&
        (item.icon == null || typeof item.icon === 'string' && URL.parse(item.icon)?.origin === 'https://assets.tmecosys.com'))) &&
    all(value.stepGroups, group => record(group) && optionalText(group.title) &&
      all(group.steps, step => record(step) && all(step.segments, segment)))
}

export function parseRecipe(value: unknown, path: string): Recipe | null {
  if (!isRecipe(value) || path !== 'recipes/' + value.id + '.json') return null
  try {
    const [lang] = Intl.getCanonicalLocales(value.lang.replaceAll('_', '-'))
    return lang === value.lang ? value : { ...value, lang }
  } catch {
    return null
  }
}

export function isUserData(value: unknown, id: string): value is UserData {
  return record(value) && value.schema === 1 && value.id === id && isRecipeId(id) &&
    typeof value.favorite === 'boolean' && text(value.note) && date(value.updatedAt) &&
    (value.rating === null || typeof value.rating === 'number' && [1, 2, 3, 4, 5].includes(value.rating)) &&
    (value.cookingEventIds === undefined || all(value.cookingEventIds, text)) &&
    all(value.cookedOn, entry => typeof entry === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry) &&
      date(entry) && new Date(entry).toISOString().slice(0, 10) === entry)
}
