import type { Ingredient, Recipe, Step } from '../../shared/recipe'
import { fractionValue, quantityPattern, rangeSeparator } from './quantity'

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

export function minutesLabel(minutes: number): string {
  if (Number.isFinite(minutes) && !Number.isInteger(minutes)) return durationLabel(minutes * 60)
  const hours = Math.floor(minutes / 60)
  const remaining = minutes % 60
  return hours ? hours + ' godz.' + (remaining ? ' ' + remaining + ' min' : '') : remaining + ' min'
}

export function durationLabel(seconds: number) {
  const milliseconds = Math.round(seconds * 1000)
  const minutes = Math.floor(milliseconds / 60_000)
  const remaining = milliseconds % 60_000 / 1000
  const label = remaining.toLocaleString('pl') + ' s'
  return minutes ? minutesLabel(minutes) + (remaining ? ' ' + label : '') : label
}

const unitPattern = 'godz(?:in[ayę]?)?\\.?|hours?|hrs?\\.?|Std\\.?|Stunden?|h|min(?:ut[ayę]?|ute[ns]?|s)?\\.?|sek(?:und(?:[ayę]|en?)?)?\\.?|sec(?:onds?|s)?\\.?|s'
const rangeEnd = '(?:' + rangeSeparator.source + quantityPattern + ')?'
const quantity = quantityPattern + rangeEnd
// Prefer explicit units in "1h20–30 min", but treat "1h30–2h" as two whole durations.
const compactHours = '\\d+h[0-5]\\d(?![\\p{L}\\d])(?!' + rangeEnd + '\\s*(?:min|sek|sec|s\\b))'
const part = quantity + '\\s*(?:' + unitPattern + ')(?!\\p{L})'
const duration = '(?:' + compactHours + '|' + part + '(?:\\s*' + part + ')*(?!\\d))'
const durationPattern = new RegExp('(?<![\\p{L}\\d.,])(' + duration + ')(?:' + rangeSeparator.source + '(' + duration + '))?', 'giu')
const partPattern = new RegExp('(' + quantity + ')\\s*(' + unitPattern + ')(?!\\p{L})', 'giu')
const speedNumber = '(?:(?:\\d+\\s+)?1\\s*[/⁄]\\s*2|(?:\\d+\\s*)?½|\\d+(?:[.,]\\d+)?)'
const speedBeforeTime = new RegExp('\\b(?:obr\\.|speed|stufe)\\s*' + speedNumber + '(?:\\s*[-–—]\\s*' + speedNumber + ')?\\s*(?=/)', 'giu')

function durationAmount(value: string) {
  return fractionValue(value) ?? Number(value.trim().replace(',', '.'))
}

function boundSeconds(bound: string) {
  const clock = /^(\d+)h([0-5]\d)$/i.exec(bound)
  if (clock) return Number(clock[1]) * 3600 + Number(clock[2]) * 60
  let seconds = 0
  for (const [, amount, unit] of bound.matchAll(partPattern)) {
    const factor = /^(g|h|st)/i.test(unit) ? 3600 : /^min/i.test(unit) ? 60 : 1
    seconds += Math.max(...amount.split(rangeSeparator).map(durationAmount)) * factor
  }
  return Math.round(seconds * 1000) / 1000
}

export function detectDurations(text: string) {
  // The slash after a speed separates settings. Keep the offsets into the original step.
  const timed = text.replace(speedBeforeTime, speed => ' '.repeat(speed.length))
  return Array.from(timed.matchAll(durationPattern), (match) => ({
    text: match[0].replace(/\.$/, ''),
    index: match.index,
    seconds: Math.max(boundSeconds(match[1]), match[2] ? boundSeconds(match[2]) : 0),
  })).filter(({ seconds }) => Number.isFinite(seconds) && seconds > 0)
}

const ignored = new Set(['oraz', 'niesolonego', 'mielonego', 'suszonego', 'pieczony', 'pieczenia', 'lyzeczki',
  'lyzeczka', 'lyzki', 'lyzka', 'czubate', 'sliced', 'into', 'with', 'from', 'chopped', 'sztuki'])
const measures = new Set(['lyzk', 'lyzeczk', 'szczypt', 'szklank', 'sztuk', 'zabk', 'peczk', 'puszk',
  'cup', 'tbsp', 'tsp', 'tablespoon', 'teaspoon', 'pinch', 'gram', 'milliliter', 'millilitre'])

function stems(text: string) {
  return (normalize(text).match(/[a-z]+/g) ?? [])
    .filter((word) => word.length >= 3 && !ignored.has(word))
    // Keep flour separate from poppy seeds, and drop the fleeting e in czosnek, jabłek and jajek.
    .map(word => /^mak[aei]$/.test(word) ? 'maka' : word.replace(/(?<=...)ek$/, 'k').replace(/(?:owego|ego|owej|iego|ami|ach|ow|iem|om|em|ie|y|a|u|o|e|i|s)$/, (suffix) =>
      word.length - suffix.length >= 3 ? '' : suffix,
    ).replace(/^masel$/, 'masl').replace(/^cukier$/, 'cukr').replace(/^jaj$/, 'jajk'))
    .filter(stem => !measures.has(stem))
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
