import { describe, expect, it } from 'vitest'
import durations from '../../fixtures/synthetic/durations.json'
import type { Recipe, RecipeId, Step } from '../../shared/recipe'
import { detectDurations, difficultyLevel, durationLabel, matchesIngredient, minutesLabel, normalize, ratingLabel, recipeCount, recipeSearch, reviewCount, reviewLabel } from './food'

const recipe: Recipe = {
  schema: 1, id: 'r1' as RecipeId, source: { site: 'cookidoo', url: '', capturedAt: '' },
  lang: 'pl', title: 'Żurek śląski', image: null, rating: null, times: { prepMin: null, totalMin: null },
  servings: null, difficulty: null, country: null, devices: [], appliances: [], utensils: [],
  ingredientGroups: [{ title: null, items: [{ text: '100 g mąki żytniej', note: 'pełnoziarnistej', icon: null }] }],
  stepGroups: [], tips: [], nutrition: null, tags: ['Wielkanoc'],
}

describe('biblioteka', () => {
  it('szuka w tytule, składnikach i tagach bez uwzględniania wielkości liter i znaków diakrytycznych', () => {
    expect(normalize('ŻÓŁĆ')).toBe('zolc')
    expect(recipeSearch(' ZuReK SLASKI ')(recipe)).toBe(true)
    expect(recipeSearch('zytniej PELNOZIARNISTEJ wielkanoc')(recipe)).toBe(true)
    expect(recipeSearch('żurek marchew')(recipe)).toBe(false)
  })

  it('matches category names across diacritics and in combination with other recipe text', () => {
    expect(recipeSearch('zupy slaski')(recipe, ['Zupy'])).toBe(true)
    expect(recipeSearch('dania glowne miesne')(recipe, ['Dania główne – mięsne'])).toBe(true)
    expect(recipeSearch('zupy')(recipe)).toBe(false)
  })

  it.each([[0, '0 przepisów'], [1, '1 przepis'], [2, '2 przepisy'], [5, '5 przepisów'], [12, '12 przepisów'], [22, '22 przepisy']])(
    'odmienia liczbę %i', (count, expected) => expect(recipeCount(count)).toBe(expected),
  )
})

describe('trudność', () => {
  it.each([
    ['łatwy', 'easy'], ['ŁATWE', 'easy'], ['easy', 'easy'], ['Einfach', 'easy'],
    [' średni ', 'medium'], ['Średnie', 'medium'], ['medium', 'medium'], ['mittel', 'medium'],
    ['zaawansowany', 'advanced'], ['Zaawansowane', 'advanced'], ['trudny', 'advanced'],
    ['advanced', 'advanced'], ['difficult', 'advanced'], ['aufwendig', 'advanced'],
    ['nieznana', null], ['constructor', null], ['', null], [null, null],
  ])('odczytuje %j jako %j', (label, level) => expect(difficultyLevel(label)).toBe(level))
})

describe('ocena Cookidoo', () => {
  it.each([
    ['2.8K', 2800], ['1.2M', 1200000], ['59', 59], ['1,234', 1234], [' 2,8 k ', 2800],
    ['12 345', 12345], ['1\u202f234\u202f567', 1234567], ['2.345', 2345], ['1 23', null],
    ['0', 0], ['1,23', null], ['-1', null], ['', null], ['garbage', null], ['9007199254740992', null],
  ])('odczytuje %j jako %j', (label, count) => expect(reviewCount(label)).toBe(count))

  it('używa przecinka dziesiętnego', () => expect(ratingLabel(4.6)).toBe('4,6'))

  it.each([
    [0, '0 ocen'], [1, '1 ocena'], [2, '2 oceny'], [4, '4 oceny'], [5, '5 ocen'],
    [12, '12 ocen'], [14, '14 ocen'], [22, '22 oceny'], [24, '24 oceny'],
    [1000, '1 tys. ocen'], [2800, '2,8 tys. ocen'], [1200000, '1,2 mln ocen'],
  ])('odmienia %i', (count, label) => expect(reviewLabel(count).replace(/\s/gu, ' ')).toBe(label))

  it('pomija skrót lub rzeczownik według potrzeb widoku', () => {
    expect(reviewLabel(2800, { compact: false })).toBe('2800 ocen')
    expect(reviewLabel(2800, { noun: false }).replace(/\s/gu, ' ')).toBe('2,8 tys.')
  })
})

describe('gotowanie', () => {
  it('uses seconds for fractional preparation times', () => {
    expect(minutesLabel(30 / 60)).toBe('30 s')
    expect(minutesLabel(3605 / 60)).toBe('1 godz. 5 s')
  })

  it('leaves the speed outside the timer and preserves later offsets', () => {
    expect(detectDurations('Mix speed 2/5 min, rest 1/2 h.')).toEqual([
      { text: '5 min', index: 12, seconds: 300 },
      { text: '1/2 h', index: 24, seconds: 1800 },
    ])
  })

  it('keeps floating point noise out of labels for previously captured times', () => {
    expect(durationLabel(1.1 * 3600)).toBe('1 godz. 6 min')
    expect(durationLabel(60.1)).toBe('1 min 0,1 s')
  })

  it('keeps the original compact range and offsets for subsequent timers', () => {
    expect(detectDurations('Piec 1h30–2h, mieszać 1min30–45s.')).toEqual([
      { text: '1h30–2h', index: 5, seconds: 7200 },
      { text: '1min30–45s', index: 22, seconds: 105 },
    ])
  })

  it('keeps the original span of a timer with units on both ends of a range', () => {
    expect(detectDurations('Piec 45 min – 1 h. Potem mieszać 30 s.')).toEqual([
      { text: '45 min – 1 h', index: 5, seconds: 3600 },
      { text: '30 s', index: 33, seconds: 30 },
    ])
  })

  it('keeps a worded range in a single timer without changing the next offset', () => {
    const text = 'Rest 5 to 10 min, then blend 30 s.'
    expect(detectDurations(text)).toEqual([
      { text: '5 to 10 min', index: 5, seconds: 600 },
      { text: '30 s', index: text.indexOf('30 s'), seconds: 30 },
    ])
  })

  it.each(durations)('shared timer case: $text', ({ text, seconds }) => {
    expect(detectDurations(text).map(timer => timer.seconds)).toEqual(seconds === null ? [] : [seconds])
  })

  it.each([
    ['Wstawić do lodówki na 30 min.', [1800]],
    ['Piec 9-10 min (180°C), ostudzić przez 30 sek.', [600, 30]],
    ['Set aside for 1 h 5 min, then mix for 10–15 seconds.', [3900, 15]],
    ['12 godz. do wyrośnięcia', [43200]],
    ['Odstawić na 1 godzinę 30 minut.', [5400]],
    ['Mieszać przez 1 minutę 15 sekund.', [75]],
    ['Leave for 1/2 hour, then bake for 1 1/4 hours.', [1800, 4500]],
    ['Set aside for 1/4–1/2 h.', [1800]],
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
    ['2 ząbki czosnku', 'Dodać czosnek.', true],
    ['500 g jabłek', 'Obrać jabłka.', true],
    ['3 jajka', 'Wbić jaja.', true],
    ['100 g mąki', 'Wsypać mak.', false],
    ['100 g maku', 'Wsypać mąkę.', false],
    ['2 cups flour', 'Pour in 2 cups milk.', false],
    ['szczypta pieprzu', 'Dodać szczyptę soli.', false],
    ['5 łyżek oliwy', 'Dodać 5 łyżek mleka.', false],
    ['¼ łyżeczki proszku do pieczenia', 'Dodać jajko. Wyłożyć papierem do pieczenia.', false],
    ['110 g masła, niesolonego', 'Dodać miód.', false],
  ])('dopasowuje %s do „%s”', (text, stepText, expected) => {
    const step: Step = { segments: [{ kind: 'text', text: stepText }] }
    expect(matchesIngredient({ text, note: null, icon: null }, step)).toBe(expected)
  })
})

