import type { Recipe } from '../../shared/recipe'
import { normalize } from './food'
import { ingredientText } from './shopping'

// Words the ending rule below would miss or confuse. The accent-free first word is the key.
const groups = [
  'mąka mąki mąkę mąką mące mąk', 'mak maku makiem', 'sól soli solą', 'sola solę sole',
  'jajko jajka jajek jajkiem jajkami jajami jaja jajo jaj', 'cukier cukru cukrem', 'ocet octu octem',
  'koper kopru koprem', 'marchew marchwi marchwie marchwią marchewka marchewki marchewek marchewkę',
  'siemię siemienia', 'smalec smalcu smalcem', 'pieczenie pieczenia',
  'chicken chickens', 'egg eggs', 'tomato tomatoes', 'onion onions', 'carrot carrots',
].map(group => group.split(' '))
// Exact spellings go last so they win: "solą" is salt, "sola" is a fish.
const exceptions = new Map([normalize, (word: string) => word].flatMap(spell =>
  groups.flatMap(group => group.map(word => [spell(word), normalize(group[0])] as const))))

const ending = /(?:iego|ego|iemu|emu|iej|ej|ich|ych|imi|ymi|im|ym|iami|ami|iach|ach|iom|om|iem|em|ow|ia|ie|io|iu|a|e|i|o|u|y)$/

/** One key for the inflected forms of a lower-case NFC word. */
function wordKey(word: string) {
  const plain = normalize(word)
  const exception = exceptions.get(word) ?? exceptions.get(plain)
  if (exception) return exception
  // Before the ending, or "mleko" would lose its "o" and then its "ek".
  const base = plain.replace(/ek$/, 'k')
  const stem = base.replace(ending, '')
  return (stem.length >= 3 ? stem : base).replace(/(?<=..)i$/, '')
}

function wordKeys(text: string) {
  return (text.normalize('NFC').toLocaleLowerCase('pl').match(/\p{L}+/gu) ?? [])
    .filter(word => word.length > 1 || word === 'g' || word === 'l').map(wordKey)
}

const units = new Set(wordKeys(
  'g l kg dag ml mg szt sztuka łyżka łyżeczka szklanka szczypta puszka puszce pęczek opakowanie ząbek tsp tbsp cup cups ' +
  'gram kilogram dekagram litr mililitr grams kilograms liter liters litre litres milliliter milliliters millilitre millilitres ' +
  'tablespoon tablespoons teaspoon teaspoons'))

export function pantryTerms(input: string) {
  const terms = new Map<string, { key: string; label: string; tokens: string[] }>()
  // A comma between two digits is a decimal comma.
  for (const line of input.split(/[\n;]|(?<!\d),|,(?!\d)/)) {
    const tokens = [...new Set(wordKeys(line).filter((key, index, words) =>
      !units.has(key) && !(key === 'of' && units.has(words[index - 1]))))].sort()
    const key = tokens.join(' ')
    if (key && !terms.has(key)) terms.set(key, { key, label: line.trim(), tokens })
  }
  return [...terms.values()]
}

export type PantryMatch = { found: string[]; check: string[]; used: string[] }
const lineCache = new WeakMap<Recipe, { text: string; product: Set<string>; words: Set<string> }[]>()

function lines(recipe: Recipe) {
  let result = lineCache.get(recipe)
  if (!result) {
    result = recipe.ingredientGroups.flatMap(group => group.items.map(item => {
      const product = wordKeys(item.text)
      return { text: ingredientText(item), product: new Set(product), words: new Set([...product, ...wordKeys(item.note ?? '')]) }
    }))
    lineCache.set(recipe, result)
  }
  return result
}

/** Stable ties preserve the library sort. A hit is an ingredient line, never a stock or quantity claim. */
export function pantryResults(recipes: Recipe[], terms: ReturnType<typeof pantryTerms>, required: string[]) {
  const matches = new Map<Recipe, PantryMatch>()
  if (!terms.length) return { recipes, matches }
  const must = terms.filter(term => required.includes(term.key))
  for (const recipe of recipes) {
    const used = new Set<string>()
    const found: string[] = []
    const check: string[] = []
    for (const line of lines(recipe)) {
      let hit = false
      for (const term of terms) {
        // The note can complete a name, but never supply all of it.
        if (term.tokens.every(token => line.words.has(token)) && term.tokens.some(token => line.product.has(token))) {
          hit = true
          used.add(term.key)
        }
      }
      ;(hit ? found : check).push(line.text)
    }
    if (!used.size || must.some(term => !used.has(term.key))) continue
    matches.set(recipe, { found, check, used: terms.filter(term => used.has(term.key)).map(term => term.label) })
  }
  const ranked = [...matches].sort(([, a], [, b]) => b.used.length - a.used.length || a.check.length - b.check.length)
  return { recipes: ranked.map(([recipe]) => recipe), matches }
}

/** What the library shows. Without a match or an active pin the recipes stay as they were, e.g. while a name is being typed. */
export function pantryView(recipes: Recipe[], input: string, required: string[]) {
  const terms = pantryTerms(input)
  const pinned = required.filter(key => terms.some(term => term.key === key))
  const { recipes: ranked, matches } = pantryResults(recipes, terms, pinned)
  return { terms, pinned, matches, recipes: matches.size || pinned.length ? ranked : recipes }
}
