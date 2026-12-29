import { describe, expect, it } from 'vitest'
import type { Recipe } from '../../shared/recipe'
import { matchesIngredient } from './food'
import { scaleRecipe, servingsLabel, stepAmount } from './portions'
import { shoppingRows } from './shopping'

function recipe(lines: [text: string, note?: string][], { amount = 4, unit = 'porcje', lang = 'pl' } = {}): Recipe {
  return { id: 'r1', title: 'Obiad', lang, servings: { amount, unit }, ingredientGroups: [
    { title: 'Sos', items: lines.map(([text, note = null]) => ({ text, note, icon: null })) },
  ] } as Partial<Recipe> as Recipe
}

function scaled(text: string, factor: number, lang = 'pl') {
  return scaleRecipe(recipe([[text]], { lang }), 4 * factor).ingredientGroups[0].items[0].text
}

describe('przeliczanie składników', () => {
  it.each([
    ['20 g masła', 2, '40 g masła'],
    ['55 - 60 g masła', 2, '110 - 120 g masła'],
    ['100 g - 150 g masła', 2, '200 g - 300 g masła'],
    ['1,5 l–2 l wody', 0.5, '0,75 l–1 l wody'],
    ['500 ml – 1 l mleka', 0.5, '250 ml – 0,5 l mleka'],
    ['1 L mleka', 0.25, '0,25 L mleka'],
    ['1 ml–2 ml octu', 0.01, '0,1 ml octu'],
    ['50–100 g mąki', 0.5, '25–50 g mąki'],
    ['50 do 100 g mąki', 0.5, '25 do 50 g mąki'],
    ['100 g bis 150 g Mehl', 2, '200 g bis 300 g Mehl'],
    ['125 g mąki', 1.5, '188 g mąki'],
    ['150g mąki', 2, '300g mąki'],
    ['3 g drożdży', 0.5, '1,5 g drożdży'],
    ['9 ml octu', 0.5, '4,5 ml octu'],
    ['1 g szafranu', 0.01, '0,1 g szafranu'],
    ['800 g mąki', 3, '2400 g mąki'],
    ['1,5 kg ziemniaków', 1.5, '2,25 kg ziemniaków'],
    ['½ kg selera', 3, '1,5 kg selera'],
    ['1 l wody', 0.25, '0,25 l wody'],
    ['1,125 l wody', 2, '2,25 l wody'],
    ['1,15 kg ziemniaków', 0.5, '0,58 kg ziemniaków'],
    ['50 g cukru', 0.29, '15 g cukru'],
  ])('metric: %s × %d', (text, factor, result) => expect(scaled(text, factor)).toBe(result))

  it.each([
    ['½ łyżeczki soli', 2, '1 łyżeczka soli'],
    ['½ łyżeczki soli', 4, '2 łyżeczki soli'],
    ['½ łyżeczki soli', 10, '5 łyżeczek soli'],
    ['1 ½ łyżeczki imbiru', 2, '3 łyżeczki imbiru'],
    ['1½ łyżeczki imbiru', 3, '4 ½ łyżeczki imbiru'],
    ['1 1/2 łyżeczki imbiru', 0.5, '¾ łyżeczki imbiru'],
    ['1 - 1 ½ łyżeczki soli', 2, '2 - 3 łyżeczki soli'],
    ['¾ - 1 łyżeczka soli', 2, '1 ½ - 2 łyżeczki soli'],
    ['¾ - 1 łyżeczka soli', 0.5, '⅓ - ½ łyżeczki soli'],
    ['1 - 1 ¼ łyżeczki soli', 0.1, '⅛ łyżeczki soli'],
    ['1 łyżeczka soli', 0.01, '⅛ łyżeczki soli'],
    ['1 łyżeczkę soli', 2, '2 łyżeczki soli'],
    ['1 łyżeczka – 2 łyżeczki soli', 2, '2 łyżeczki – 4 łyżeczki soli'],
    ['1 łyżka – 2 łyżki cukru', 0.05, '⅛ łyżki cukru'],
    ['25 łyżeczek kakao', 0.5, '13 łyżeczek kakao'],
    ['50 jajek', 0.29, '15 jajek'],
    ['1 łyżka cukru', 22, '22 łyżki cukru'],
    ['1 łyżka cukru', 12, '12 łyżek cukru'],
    ['1 szczypta soli', 2, '2 szczypty soli'],
    ['3 - 4 szczypty soli', 2, '6 - 8 szczypt soli'],
    ['2 jajka', 0.5, '1 jajko'],
    ['2 jajka', 2.5, '5 jajek'],
    ['9 jajek', 1 / 3, '3 jajka'],
    ['1 jajko', 0.5, '½ jajka'],
    ['1 płaska łyżka mąki', 2, '2 płaskie łyżki mąki'],
    ['1 czubata łyżeczka cynamonu', 2, '2 czubate łyżeczki cynamonu'],
    ['1 czubata łyżeczka cynamonu', 0.5, '½ czubatej łyżeczki cynamonu'],
    ['1 czubata łyżeczka cynamonu', 5, '5 czubatych łyżeczek cynamonu'],
    ['½ pęczka koperku', 2, '1 pęczek koperku'],
    ['2 ząbki czosnku', 3, '6 ząbków czosnku'],
    ['1 cebula, pokrojona', 2, '2 cebule, pokrojona'],
    ['2 marchewki', 2, '4 marchewki'],
  ])('household: %s × %d', (text, factor, result) => expect(scaled(text, factor)).toBe(result))

  it.each([
    ['1 tsp salt', 2, '2 tsp salt'],
    ['1 cup flour', 2, '2 cups flour'],
    ['1 cup - 2 cups flour', 0.5, '½ cup - 1 cup flour'],
    ['2 to 3 tablespoons sugar', 2, '4 to 6 tablespoons sugar'],
    ['1 cup to 2 cups flour', 0.5, '½ cup to 1 cup flour'],
    ['1–2 tbsp oil', 2, '2–4 tbsp oil'],
    ['1 tsp–2 tsp salt', 2, '2 tsp–4 tsp salt'],
    ['2 tablespoons of oil', 0.5, '1 tablespoon of oil'],
    ['½ teaspoon salt', 3, '1 ½ teaspoons salt'],
    ['2 garlic cloves', 0.5, '1 garlic clove'],
    ['2 garlic cloves', 0.25, '½ garlic clove'],
    ['1 garlic clove', 1.5, '1 ½ garlic cloves'],
    ['4 medium eggs', 0.25, '1 medium egg'],
    ['½ - 1 fresh red chilli', 2, '1 - 2 fresh red chilli'],
    ['1.5 kg potatoes', 1.5, '2.25 kg potatoes'],
    ['1,000 g water', 1.5, '1500 g water'],
  ])('English: %s × %d', (text, factor, result) => expect(scaled(text, factor, 'en')).toBe(result))

  it.each([
    ['100 g śmietany, 18% tłuszczu', '200 g śmietany, 18% tłuszczu'],
    ['300 g cukru żelującego 1:1', '600 g cukru żelującego 1:1'],
    ['2 x 400 g pomidorów', '4 x 400 g pomidorów'],
    ['2×400 g pomidorów', '4×400 g pomidorów'],
    ['2 jajka – 1 do posmarowania', '4 jajka – 1 do posmarowania'],
    ['skórka otarta z 1 cytryny', 'skórka otarta z 1 cytryny'],
    ['18% śmietana', '18% śmietana'],
    ['1:1 cukier żelujący', '1:1 cukier żelujący'],
    ['sól', 'sól'],
  ])('only the leading amount changes: %s', (text, result) => expect(scaled(text, 2)).toBe(result))

  it('labels notes that state their own amount and leaves other notes alone', () => {
    const notes = ['plus 1 Tbsp for pasta', '(ok. 150 g), na połówki', 'plus 1 łyżka', 'i 1 płaska łyżeczka', '(2 x 400 g tins)', '½ tsp extra',
      'w 2 cm kostkę', 'odstawione na 10-15 min', 'pokrojone']
    const result = scaleRecipe(recipe(notes.map(note => ['1 cebula', note])), 8)
    expect(result.ingredientGroups[0].items.map(({ note }) => note)).toEqual([
      ...notes.slice(0, 6).map(note => 'w przepisie: ' + note), ...notes.slice(6),
    ])
  })

  it('marks quantities written out in notes without changing them', () => {
    const notes = ['plus 1 cup for dusting', 'about 3 ounces', 'plus 10 grams', 'ok. 2 litry',
      'ok. ½ szklanki', 'dodatkowo 2 szklanki', 'plus 250 mg', 'about 30 milliliters']
    const result = scaleRecipe(recipe(notes.map(note => ['1 jar', note])), 8)
    expect(result.ingredientGroups[0].items.map(({ note }) => note)).toEqual(notes.map(note => 'w przepisie: ' + note))
  })

  it('returns the same recipe when nothing changes and never edits the original', () => {
    const original = recipe([['1 łyżeczkę soli', 'plus 1 łyżka']])
    const before = structuredClone(original)
    expect(scaleRecipe(original, 4)).toBe(original)
    const withoutServings = { ...original, servings: null }
    expect(scaleRecipe(withoutServings, 8)).toBe(withoutServings)
    const empty = { ...original, servings: { amount: 0, unit: 'porcji' } }
    expect(scaleRecipe(empty, 8)).toBe(empty)
    expect(scaleRecipe(original, 8).servings).toEqual({ amount: 8, unit: 'porcji' })
    expect(original).toEqual(before)
  })

  it.each(['jajka', 'żółtka', 'białka'])('still matches a step that mentions %s', (word) => {
    const [ingredient] = scaleRecipe(recipe([['2 ' + word]]), 10).ingredientGroups[0].items
    expect(matchesIngredient(ingredient, { segments: [{ kind: 'text', text: 'Dodaj ' + word + '.' }] })).toBe(true)
  })

  it('keeps grams summable on a shopping list', () => {
    const a = scaleRecipe(recipe([['125 g masła']]), 6)
    const b = { ...recipe([['50 g masła']]), id: 'r2' } as Recipe
    expect(shoppingRows([a, b]).map(({ text }) => text)).toEqual(['238 g masła'])
  })

  it.each([
    ['porcje', 1, '1 porcja', '1 porcję'], ['porcje', 2.5, '2,5 porcji', '2,5 porcji'], ['sztuk', 53, '53 sztuki', '53 sztuki'],
    ['jar', 0.5, '0,5 jar', '0,5 jar'], ['jar', 2, '2 jars', '2 jars'], ['muffins', 1200, '1200 muffins', '1200 muffins'],
  ])('names the amount: %s, %d', (unit, amount, label, accusative) => {
    const servings = scaleRecipe(recipe([], { amount: 4, unit }), amount).servings!
    expect([servingsLabel(servings), servingsLabel(servings, { accusative: true })]).toEqual([label, accusative])
  })

  it.each([
    [4, [1.25, 0.75, 0.5], [0.5, 1]],
    [20, [5.1, 4.1], [4.1, 5.1]],
    [1, [1, 0.5, 0.5], [0.5, 1, 2]],
    [4, [4, 3, 2, 1, 0.5], [0.5, 1, 2, 3]],
    [20, [10, 5, 4, 3], [3, 4, 5, 10, 15]],
    [100, [100, 50, 45, 40], [45, 50, 100, 150]],
  ])('steps down and back up for a recipe for %d', (own, down, up) => {
    const walk = (path: number[], direction: -1 | 1) => path.slice(1).reduce(
      (seen, _) => [...seen, stepAmount(seen[seen.length - 1], direction, own)], [path[0]])
    expect(walk(down, -1)).toEqual(down)
    expect(walk(up, 1)).toEqual(up)
  })
})
