import type { Ingredient, Recipe, Step } from '../../shared/recipe'

export function normalize(value: string) {
  return value.toLocaleLowerCase('pl').normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ł', 'l')
}

export type DifficultyLevel = 'easy' | 'medium' | 'advanced'

const difficultyLevels = new Map<string, DifficultyLevel>([
  ['latwy', 'easy'], ['latwe', 'easy'], ['easy', 'easy'], ['einfach', 'easy'],
  ['sredni', 'medium'], ['srednie', 'medium'], ['medium', 'medium'], ['mittel', 'medium'],
  ['zaawansowany', 'advanced'], ['zaawansowane', 'advanced'], ['trudny', 'advanced'],
  ['advanced', 'advanced'], ['difficult', 'advanced'], ['aufwendig', 'advanced'],
])

export function difficultyLevel(label: string | null): DifficultyLevel | null {
  return difficultyLevels.get(normalize((label ?? '').trim())) ?? null
}

const searchText = new WeakMap<Recipe, string>()

export function recipeSearch(query: string) {
  const terms = normalize(query.trim()).split(/\s+/).filter(Boolean)
  return (recipe: Recipe, categoryLabels: readonly string[] = []) => {
    if (!terms.length) return true
    let searchable = searchText.get(recipe)
    if (searchable === undefined) {
      searchable = normalize([
        recipe.title, ...recipe.tags,
        ...recipe.ingredientGroups.flatMap(({ items }) => items.flatMap(({ text, note }) => [text, note])),
      ].join(' '))
      searchText.set(recipe, searchable)
    }
    const categoryText = categoryLabels.length ? normalize(categoryLabels.join(' ')) : ''
    return terms.every((term) => searchable.includes(term) || categoryText.includes(term))
  }
}

const plurals = new Intl.PluralRules('pl')
const ratingFormat = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 1 })
const compactReviews = new Intl.NumberFormat('pl-PL', { notation: 'compact', maximumFractionDigits: 1 })

export function reviewCount(label: string): number | null {
  const text = label.trim()
  const compact = /^(\d+(?:[.,]\d+)?)\s*([KM])$/i.exec(text)
  const count = compact
    ? Math.round(Number(compact[1].replace(',', '.')) * (compact[2].toUpperCase() === 'K' ? 1_000 : 1_000_000))
    : /^(?:\d+|\d{1,3}([.,\s])\d{3}(?:\1\d{3})*)$/.test(text) ? Number(text.replace(/[.,\s]/g, '')) : NaN
  return Number.isSafeInteger(count) ? count : null
}

export function ratingLabel(value: number) {
  return ratingFormat.format(value)
}

export function reviewLabel(count: number, { compact = true, noun = true } = {}) {
  const abbreviated = compact && count >= 1000
  const value = abbreviated ? compactReviews.format(count) : String(count)
  if (!noun) return value
  const plural = abbreviated ? 'many' : plurals.select(count)
  return value + ' ' + (plural === 'one' ? 'ocena' : plural === 'few' ? 'oceny' : 'ocen')
}

export function recipeCount(count: number) {
  const plural = plurals.select(count)
  return count + ' ' + (plural === 'one' ? 'przepis' : plural === 'few' ? 'przepisy' : 'przepisów')
}

export function minutesLabel(minutes: number) {
  const hours = Math.floor(minutes / 60)
  const remaining = minutes % 60
  return hours ? hours + ' godz.' + (remaining ? ' ' + remaining + ' min' : '') : remaining + ' min'
}

export function durationLabel(seconds: number) {
  const minutes = Math.floor(seconds / 60)
  const remaining = seconds % 60
  return minutes ? minutesLabel(minutes) + (remaining ? ' ' + remaining + ' s' : '') : remaining + ' s'
}

const unitPattern = 'godz(?:in[ayę]?)?\\.?|hours?|hrs?\\.?|Std\\.?|h|min(?:ut[ayę]?|utes?|s)?\\.?|sek(?:und[ayę]?)?\\.?|sec(?:onds?|s)?\\.?|s'
const amountPattern = '(?:(?:\\d+\\s+)?\\d+\\s*/\\s*\\d+|\\d+(?:[.,]\\d+)?)'
const quantity = amountPattern + '(?:\\s*[–—-]\\s*' + amountPattern + ')?'
const part = '(' + quantity + ')\\s*(' + unitPattern + ')(?![\\p{L}\\d])'
const durationPattern = new RegExp('(?<![\\p{L}\\d.,])(?:' + part + ')(?:\\s+(?:' + part + '))*', 'giu')

function durationAmount(value: string) {
  const text = value.trim()
  const fraction = /^(?:(\d+)\s+)?(\d+)\s*\/\s*(\d+)$/.exec(text)
  if (!fraction) return Number(text.replace(',', '.'))
  const [, whole = '0', numerator, denominator] = fraction
  return Number(whole) + Number(numerator) / Number(denominator)
}

export function detectDurations(text: string) {
  return Array.from(text.matchAll(durationPattern), (match) => ({
    text: match[0].replace(/\.$/, ''),
    index: match.index,
    seconds: Array.from(match[0].matchAll(new RegExp(part, 'giu')), ([, amount, unit]) => {
      const factor = /^(g|h|std)/i.test(unit) ? 3600 : /^min/i.test(unit) ? 60 : 1
      return Math.max(...amount.split(/[–—-]/).map(durationAmount)) * factor
    }).reduce((sum, seconds) => sum + seconds, 0),
  })).filter(({ seconds }) => Number.isFinite(seconds) && seconds > 0)
}

const ignored = new Set(['oraz', 'niesolonego', 'mielonego', 'suszonego', 'pieczony', 'pieczenia', 'lyzeczki',
  'lyzeczka', 'lyzki', 'lyzka', 'czubate', 'sliced', 'into', 'with', 'from', 'chopped', 'sztuki'])

function stems(text: string) {
  return (normalize(text).match(/[a-z]+/g) ?? [])
    .filter((word) => word.length >= 3 && !ignored.has(word))
    .map((word) => word.replace(/(?:owego|ego|owej|iego|ami|ach|ow|iem|om|em|ie|y|a|u|o|e|i|s)$/, (suffix) =>
      word.length - suffix.length >= 3 ? '' : suffix,
    ).replace(/^masel$/, 'masl').replace(/^cukier$/, 'cukr').replace(/^jajek$/, 'jajk'))
}

export function matchesIngredient(ingredient: Ingredient, step: Step) {
  const words = new Set(stems(step.segments.map((segment) =>
    segment.kind === 'text' ? segment.text : '').join(' ')))
  return stems(ingredient.text).some((stem) => words.has(stem))
}

export function today() {
  const date = new Date()
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((value) => String(value).padStart(2, '0')).join('-')
}
