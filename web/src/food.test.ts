import { describe, expect, it } from 'vitest'
import type { Recipe, RecipeId, Step } from '../../shared/recipe'
import { detectDurations, matchesIngredient, matchesRecipe, normalize, recipeCount } from './food'

const recipe: Recipe = {
  schema: 1, id: 'r1' as RecipeId, source: { site: 'cookidoo', url: '', capturedAt: '' },
  lang: 'pl', title: 'Żurek śląski', image: null, rating: null, times: { prepMin: null, totalMin: null },
  servings: null, difficulty: null, country: null, devices: [], appliances: [], utensils: [],
  ingredientGroups: [{ title: null, items: [{ text: '100 g mąki żytniej', note: 'pełnoziarnistej' }] }],
  stepGroups: [], tips: [], nutrition: null, tags: ['Wielkanoc'],
}

describe('biblioteka', () => {
  it('szuka w tytule, składnikach i tagach bez uwzględniania wielkości liter i znaków diakrytycznych', () => {
    expect(normalize('ŻÓŁĆ')).toBe('zolc')
    expect(matchesRecipe(recipe, ' ZuReK SLASKI ')).toBe(true)
    expect(matchesRecipe(recipe, 'zytniej PELNOZIARNISTEJ wielkanoc')).toBe(true)
    expect(matchesRecipe(recipe, 'żurek marchew')).toBe(false)
  })

  it.each([[0, '0 przepisów'], [1, '1 przepis'], [2, '2 przepisy'], [5, '5 przepisów'], [12, '12 przepisów'], [22, '22 przepisy']])(
    'odmienia liczbę %i', (count, expected) => expect(recipeCount(count)).toBe(expected),
  )
})

describe('gotowanie', () => {
  it.each([
    ['Wstawić do lodówki na 30 min.', [1800]],
    ['Piec 9-10 min (180°C), ostudzić przez 30 sek.', [600, 30]],
    ['Set aside for 1 h 5 min, then mix for 10–15 seconds.', [3900, 15]],
    ['12 godz. do wyrośnięcia', [43200]],
    ['Für 1 Std. 20 Min. stehen lassen', [4800]],
    ['Rozwałkować na 4-5 mm i piec w 180°C.', []],
  ])('rozpoznaje czas w „%s”', (text, expected) =>
    expect(detectDurations(text).map(({ seconds }) => seconds)).toEqual(expected),
  )

  it.each([
    ['150 g miodu', 'Dodać MIÓD i wymieszać.', true],
    ['110 g masła, niesolonego', 'Włożyć masło.', true],
    ['380 g mąki pszennej', 'Dodać mąkę.', true],
    ['2 carrots', 'Slice one carrot.', true],
    ['¼ łyżeczki proszku do pieczenia', 'Dodać jajko. Wyłożyć papierem do pieczenia.', false],
    ['110 g masła, niesolonego', 'Dodać miód.', false],
  ])('dopasowuje %s do „%s”', (text, stepText, expected) => {
    const step: Step = { segments: [{ kind: 'text', text: stepText }] }
    expect(matchesIngredient({ text, note: null }, step)).toBe(expected)
  })
})

