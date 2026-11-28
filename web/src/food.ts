import type { Ingredient, Recipe, Step } from '../../shared/recipe'

export function normalize(value: string) {
  return value.toLocaleLowerCase('pl').normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ł', 'l')
}

export function matchesRecipe(recipe: Recipe, query: string) {
  const searchable = normalize([
    recipe.title, ...recipe.tags,
    ...recipe.ingredientGroups.flatMap(({ items }) => items.flatMap(({ text, note }) => [text, note])),
  ].join(' '))
  return normalize(query.trim()).split(/\s+/).every((term) => searchable.includes(term))
}

const plurals = new Intl.PluralRules('pl')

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

const unitPattern = 'godz\\.?|hours?|hrs?\\.?|Std\\.?|h|min(?:ut(?:a|y)?|utes?|s)?\\.?|sek(?:und(?:a|y)?)?\\.?|sec(?:onds?|s)?\\.?|s'
const quantity = '\\d+(?:[.,]\\d+)?(?:\\s*[–—-]\\s*\\d+(?:[.,]\\d+)?)?'
const part = '(' + quantity + ')\\s*(' + unitPattern + ')(?![\\p{L}\\d])'
const durationPattern = new RegExp('(?<![\\p{L}\\d.,])(?:' + part + ')(?:\\s+(?:' + part + '))*', 'giu')

export function detectDurations(text: string) {
  return Array.from(text.matchAll(durationPattern), (match) => ({
    text: match[0].replace(/\.$/, ''),
    index: match.index,
    seconds: Array.from(match[0].matchAll(new RegExp(part, 'giu')), ([, amount, unit]) => {
      const end = amount.split(/[–—-]/).at(-1) ?? ''
      const factor = /^(g|h|std)/i.test(unit) ? 3600 : /^min/i.test(unit) ? 60 : 1
      return Number(end.trim().replace(',', '.')) * factor
    }).reduce((sum, seconds) => sum + seconds, 0),
  })).filter(({ seconds }) => seconds > 0)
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
