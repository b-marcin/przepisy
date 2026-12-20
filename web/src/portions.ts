import type { Ingredient, Recipe } from '../../shared/recipe'

type Servings = NonNullable<Recipe['servings']>
type Form = 'one' | 'few' | 'many' | 'fraction' | 'belowOne' | 'accusative'
type Word = Record<Form, string> & { adjective: boolean }

const words = new Map<string, Word>()

function add(one: string, few: string, many: string, fraction: string, { adjective = false, accusative = one, belowOne = fraction } = {}) {
  const word = { one, few, many, fraction, belowOne, accusative, adjective }
  for (const form of [one, few, many, fraction, belowOne, accusative]) words.set(form, word)
}

// One, few, many, fraction. The accusative is listed where it differs from the first form.
const polish: [string, string, string, string, string?][] = [
  ['łyżeczka', 'łyżeczki', 'łyżeczek', 'łyżeczki', 'łyżeczkę'],
  ['łyżka', 'łyżki', 'łyżek', 'łyżki', 'łyżkę'],
  ['szczypta', 'szczypty', 'szczypt', 'szczypty', 'szczyptę'],
  ['ząbek', 'ząbki', 'ząbków', 'ząbka'],
  ['jajko', 'jajka', 'jajek', 'jajka'],
  ['żółtko', 'żółtka', 'żółtek', 'żółtka'],
  ['białko', 'białka', 'białek', 'białka'],
  ['gałązka', 'gałązki', 'gałązek', 'gałązki', 'gałązkę'],
  ['liść', 'liście', 'liści', 'liścia'],
  ['plaster', 'plastry', 'plastrów', 'plastra'],
  ['plasterek', 'plasterki', 'plasterków', 'plasterka'],
  ['opakowanie', 'opakowania', 'opakowań', 'opakowania'],
  ['laska', 'laski', 'lasek', 'laski', 'laskę'],
  ['ziarno', 'ziarna', 'ziaren', 'ziarna'],
  ['puszka', 'puszki', 'puszek', 'puszki', 'puszkę'],
  ['kostka', 'kostki', 'kostek', 'kostki', 'kostkę'],
  ['cebula', 'cebule', 'cebul', 'cebuli', 'cebulę'],
  ['kromka', 'kromki', 'kromek', 'kromki', 'kromkę'],
  ['goździk', 'goździki', 'goździków', 'goździka'],
  ['pęczek', 'pęczki', 'pęczków', 'pęczka'],
  ['porcja', 'porcje', 'porcji', 'porcji', 'porcję'],
  ['sztuka', 'sztuki', 'sztuk', 'sztuki', 'sztukę'],
  ['kawałek', 'kawałki', 'kawałków', 'kawałka'],
  ['szklanka', 'szklanki', 'szklanek', 'szklanki', 'szklankę'],
  ['słoik', 'słoiki', 'słoików', 'słoika'],
  ['butelka', 'butelki', 'butelek', 'butelki', 'butelkę'],
  ['filiżanka', 'filiżanki', 'filiżanek', 'filiżanki', 'filiżankę'],
  ['bochenek', 'bochenki', 'bochenków', 'bochenka'],
]
for (const [one, few, many, fraction, accusative] of polish) add(one, few, many, fraction, { accusative })
add('czubata', 'czubate', 'czubatych', 'czubatej', { adjective: true, accusative: 'czubatą' })
add('płaska', 'płaskie', 'płaskich', 'płaskiej', { adjective: true, accusative: 'płaską' })

for (const [one, more] of [
  ['portion', 'portions'], ['piece', 'pieces'], ['slice', 'slices'], ['glass', 'glasses'], ['jar', 'jars'],
  ['pinch', 'pinches'], ['clove', 'cloves'], ['sprig', 'sprigs'], ['egg', 'eggs'],
]) add(one, more, more, more, { belowOne: one })
for (const word of ['garlic', 'medium', 'large', 'small']) add(word, word, word, word, { adjective: true })

const plurals = new Intl.PluralRules('pl')

function formFor(amount: number): Form {
  if (!Number.isInteger(amount)) return amount < 1 ? 'belowOne' : 'fraction'
  const rule = plurals.select(amount)
  return rule === 'one' || rule === 'few' ? rule : 'many'
}

function inflect(text: string, form: Form): string {
  const match = /^(\s*)([\p{L}\p{M}]+)/u.exec(text)
  const word = match && words.get(match[2])
  if (!word) return text
  const rest = text.slice(match[0].length)
  return match[1] + word[form] + (word.adjective ? inflect(rest, form) : rest)
}

const glyphs = '¼½¾⅐-⅞'
const number = '(?:\\d+\\s+)?\\d+\\s*[/⁄]\\s*\\d+|(?:\\d+\\s*)?[' + glyphs + ']|\\d+(?:[.,]\\d+)?'
const leadingQuantity = new RegExp('^(' + number + ')(?:(\\s*[-–—]\\s*)(' + number + '))?', 'u')
/** What may follow a quantity. Percentages, ratios and split numbers such as "1 000" are not amounts to scale. */
const afterQuantity = /^(?!\s*[%:]|\s+\d)(?:\s|\p{L}|$)/u
const metricUnit = /^\s*(g|ml|kg|l)(?![\p{L}\p{M}])/u

function parse(text: string, decimal: string) {
  const [, whole = '0', numerator, denominator] =
    /^(?:(\d+)\s+)?(\d+)\s*[/⁄]\s*(\d+)$/u.exec(text.replace(/[¼½¾⅐-⅞]/u, glyph => ' ' + glyph.normalize('NFKC')).trim()) ?? []
  if (numerator) return Number(whole) + Number(numerator) / Number(denominator)
  const thousands = /^[1-9]\d{0,2}([.,])\d{3}$/.exec(text)
  return Number(thousands && thousands[1] !== decimal ? text.replace(thousands[1], '') : text.replace(',', '.'))
}

const fractions: [number, string][] = [
  [0, ''], [1 / 8, '⅛'], [1 / 4, '¼'], [1 / 3, '⅓'], [1 / 2, '½'], [2 / 3, '⅔'], [3 / 4, '¾'], [1, ''],
]

interface Quantity { value: number; text: string }

function kitchenQuantity(exact: number): Quantity {
  if (exact >= 10) return { value: Math.round(exact), text: String(Math.round(exact)) }
  const amount = Math.max(1 / 8, exact)
  const whole = Math.floor(amount)
  const [part, glyph] = fractions.reduce((best, next) =>
    Math.abs(next[0] - amount + whole) < Math.abs(best[0] - amount + whole) ? next : best)
  const value = whole + part
  return { value, text: glyph ? (whole ? whole + ' ' : '') + glyph : String(value) }
}

function metricQuantity(exact: number, unit: string, decimal: string): Quantity {
  const precision = unit === 'kg' || unit === 'l' ? 100 : exact < 5 ? 10 : 1
  const value = Math.max(1, Math.round(exact * precision)) / precision
  return { value, text: String(value).replace('.', decimal) }
}

function scaleText(text: string, factor: number, decimal: string) {
  const match = leadingQuantity.exec(text)
  if (!match) return text
  const rest = text.slice(match[0].length)
  const originals = [match[1], match[3]].filter(Boolean).map(part => parse(part, decimal))
  if (!afterQuantity.test(rest) || !originals.every(value => value > 0 && Number.isFinite(value))) return text
  const unit = metricUnit.exec(rest)?.[1]
  const scaled = originals.map(value =>
    unit ? metricQuantity(value * factor, unit, decimal) : kitchenQuantity(value * factor))
  if (scaled.every(({ value }, index) => value === originals[index])) return text
  const quantity = [...new Set(scaled.map(part => part.text))].join(match[2])
  return quantity + (unit ? rest : inflect(rest, formFor(Math.max(...scaled.map(({ value }) => value)))))
}

const ownAmount = new RegExp('(?<![\\p{L}\\d])(?:' + number + ')\\s*' +
  '(?:(?:czubat|płask)\\p{L}+\\s+|(?:heaped|level|rounded)\\s+)?' +
  '(?:k?g|da?g|dkg|[mcd]?l|oz|lbs?|łyż\\p{L}+|tsp|tbsp|teaspoons?|tablespoons?|tl|el|Teelöffel|Esslöffel)(?![\\p{L}\\p{M}])', 'iu')

function scaleIngredient(ingredient: Ingredient, factor: number, decimal: string): Ingredient {
  const { text, note } = ingredient
  return { ...ingredient, text: scaleText(text, factor, decimal), note: note && ownAmount.test(note) ? 'w przepisie: ' + note : note }
}

/** The recipe as if it had been written for `amount`. Steps, times and temperatures stay the original's. */
export function scaleRecipe(recipe: Recipe, amount: number): Recipe {
  const { servings } = recipe
  if (!servings?.amount || servings.amount === amount) return recipe
  const factor = amount / servings.amount
  const decimal = (0.5).toLocaleString(recipe.lang.replace('_', '-')).charAt(1)
  return {
    ...recipe,
    servings: { amount, unit: inflect(servings.unit, formFor(amount)) },
    ingredientGroups: recipe.ingredientGroups.map(({ title, items }) =>
      ({ title, items: items.map(item => scaleIngredient(item, factor, decimal)) })),
  }
}

/** "8 porcji". After a verb or "na", `accusative` gives "1 porcję" instead of "1 porcja". */
export function servingsLabel({ amount, unit }: Servings, { accusative = false } = {}) {
  return amount.toLocaleString('pl', { useGrouping: false }) + ' ' + (accusative && amount === 1 ? inflect(unit, 'accusative') : unit)
}

const strides = [50, 5, 1, 0.5]

/** The next amount for the plus and minus buttons, sized by the recipe's own amount. Below one step it continues in smaller ones, down to a half. */
export function stepAmount(amount: number, direction: -1 | 1, own: number) {
  const largest = own >= 100 ? 50 : own >= 20 ? 5 : 1
  const stride = strides.find(size => size <= largest && (direction > 0 ? size <= amount : size < amount))
  if (!stride) return direction > 0 ? amount + 0.5 : amount
  return Math.round((amount + direction * stride) * 100) / 100
}
