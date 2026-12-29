import { expect, it } from 'vitest'
import type { Recipe } from '../../shared/recipe'
import { pantryResults, pantryTerms, pantryView } from './pantry'

function make(...names: string[]) {
  return { ingredientGroups: [{ title: null, items: names.map(text => ({ text, note: null })) }] } as Recipe
}
const bread = make('500 g mąki żytniej', '150 g zakwasu', '12 g soli')
const pancakes = make('250 g mąki', '2 jajka', 'szklanka mleka')
const soup = make('2 kg cebuli', 'sól')
const list = [bread, pancakes, soup]

it('handles common forms, accents, quantities and duplicate lines', () => {
  const terms = pantryTerms('maka; 2 jajka,\n mąki, jajek; MLEKO, 1 kg,   ')
  expect(terms.map(x => x.label)).toEqual(['maka', '2 jajka', 'MLEKO'])
  const result = pantryResults(list, terms, [])
  expect(result.recipes).toEqual([pancakes, bread])
  expect(result.matches.get(pancakes)?.check).toEqual([])
  expect(result.matches.get(bread)?.check).toEqual(['150 g zakwasu', '12 g soli'])
})
it('matches only complete words and the same ingredient line, independently of other notes', () => {
  const separated = make('200 g mąki pszennej', '1 kromka chleba żytniego')
  separated.ingredientGroups[0].items[0].note = 'posypać miodem'
  const unrelated = make('mak', 'seler', 'olejek migdałowy', 'masłowa sałata')
  expect(pantryResults([separated, bread, unrelated], pantryTerms('mąka żytnia, miód, ser, olej, masło'), []).recipes).toEqual([bread])
})
it('prioritises distinct products, then fewer lines to check, then the original sort', () => {
  const two = make('sól', 'pieprz')
  const repeated = make('2 g soli', '10 g soli', 'sól', '20 g soli', 'cukier')
  const recipes = Object.freeze([repeated, bread, two, soup, pancakes]) as Recipe[]
  expect(pantryResults(recipes, pantryTerms('mąka, sól'), []).recipes).toEqual([bread, repeated, two, soup, pancakes])
  expect(pantryResults(recipes, [], []).recipes).toBe(recipes)
})
it('requires every pinned term and ignores stale pins', () => {
  const terms = pantryTerms('mąka, sól, jajka')
  expect(pantryResults(list, terms, ['flour', 'maka']).recipes).toEqual([bread, pancakes])
  expect(pantryResults(list, terms, ['maka', 'sol']).recipes).toEqual([bread])
  expect(pantryResults(list, terms, ['sol', 'jajko']).recipes).toEqual([])
})
it('retains the original note on a matched line and never merges quantities', () => {
  const dish = make('100 g miodu', '10 g miodu')
  dish.ingredientGroups[0].items[0].note = 'płynnego'
  const match = pantryResults([dish], pantryTerms('miód'), []).matches.get(dish)
  expect(match).toEqual({ found: ['100 g miodu (płynnego)', '10 g miodu'], check: [], used: ['miód'] })
})

const matches = (typed: string, line: string, note: string | null = null) => {
  const dish = make(line)
  dish.ingredientGroups[0].items[0].note = note
  return pantryResults([dish], pantryTerms(typed), []).matches.size === 1
}
it.each([
  ['olej', '30 g oleju rzepakowego'], ['pieprz', '2 szczypty pieprzu'], ['boczek', '100 g boczku'],
  ['orzechy', '100 g orzechów'], ['ser żółty', '150 g sera żółtego'], ['cukinia', '300 g cukinii'], ['dynia', '500 g dyni'],
  ['mleko', '200 ml mleka'], ['ogórek', '3 ogórki'],
  ['maka zytnia', '500 g mąki żytniej'], ['ocet', '20 g octu'], ['sól', 'solą'], ['so\u0301l', '5 g soli'], ['sola', 'ryba sola'],
  ['1,5 szklanki mleka', '200 ml mleka'], ['mleko', '1 szklanka mleka'], ['3 ząbki czosnku', 'czosnek'],
  ['1 litr mleka', '200 ml mleka'], ['25 gramów cukru', '50 g cukru'], ['2 kilogramy cebuli', '1 cebula'],
  ['2 tablespoons of oil', '100 ml olive oil'], ['1 teaspoon salt', 'salt'], ['200 grams of flour', 'flour'],
  ['100 g of flour', 'flour'], ['1 l of milk', 'milk'],
  ['pomidory w puszce', '1 puszka pomidorów'],
  ['egg', '2 eggs'], ['tomato', '3 tomatoes'], ['onion', '2 onions'],
])('finds %s in "%s"', (typed, line) => {
  expect(matches(typed, line)).toBe(true)
})
it.each([
  ['sól', 'ryba sola'], ['sola', '5 g soli'], ['mak', '500 g mąki'], ['mąka', '50 g maku'], ['mąka', '200 g makaronu'],
  ['ser', '100 g selera'], ['ser', 'serek wiejski'], ['olej', 'olejek migdałowy'], ['oliwa', '100 g oliwek'],
  ['cukier', '300 g cukinii'], ['orzechy', 'masło orzechowe'], ['śmietana', '200 g śmietanki'],
  ['pieczeń', '10 g proszku do pieczenia'],
])('does not find %s in "%s"', (typed, line) => {
  expect(matches(typed, line)).toBe(false)
})
it('shows every typed quantity as written and ignores units on their own', () => {
  const labels = (input: string) => pantryTerms(input).map(term => term.label)
  expect(labels('0,5 kg mąki, jajka; 1,5 l mleka\n0,25–0,75 l wody, 1.5 kg cukru,2 cebule'))
    .toEqual(['0,5 kg mąki', 'jajka', '1,5 l mleka', '0,25–0,75 l wody', '1.5 kg cukru', '2 cebule'])
  expect(labels('szklanka, 1 kg')).toEqual([])
})
it('lets a note complete a name but not supply all of it', () => {
  expect(matches('mąka żytnia', '500 g mąki', 'żytniej typ 2000')).toBe(true)
  expect(matches('mąka żytnia', '500 g mąki')).toBe(false)
  expect(matches('miód', 'bułka', 'posypać miodem')).toBe(false)
})
it('counts names from the list, found lines and lines to check separately', () => {
  const dish = make('500 g mąki żytniej', '5 g soli', 'sól do posypania', '300 g wody')
  const match = pantryResults([dish], pantryTerms('mąka, mąka żytnia, sól'), []).matches.get(dish)
  expect([match?.used.length, match?.found.length, match?.check.length]).toEqual([3, 3, 1])
})
it('leaves the library alone until a name matches or is required', () => {
  for (const input of ['', 'mą', 'kurkuma']) {
    const view = pantryView(list, input, [])
    expect(view.recipes).toBe(list)
    expect(view.matches.size).toBe(0)
  }
  expect(pantryView(list, 'mąka, jajka', []).recipes).toEqual([pancakes, bread])
  expect(pantryView(list, 'kurkuma', ['kurkum'])).toMatchObject({ pinned: ['kurkum'], recipes: [] })
})
it('brings a pin back when its name is complete again', () => {
  const required = ['maka']
  expect(pantryView(list, 'jajkamąka', required)).toMatchObject({ pinned: [], recipes: list })
  expect(pantryView(list, 'jajka, mąka', required).pinned).toEqual(['maka'])
})
