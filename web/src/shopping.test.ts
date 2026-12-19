import { describe, expect, it } from 'vitest'
import type { Recipe } from '../../shared/recipe'
import { shoppingRows, shoppingText } from './shopping'

function recipe(id: string, lines: string[], note: string | null = null): Recipe {
  return { id, title: 'Przepis ' + id, lang: 'pl', ingredientGroups: [
    { title: null, items: lines.map((text) => ({ text, note, icon: null })) },
  ] } as Recipe
}

describe('lista zakupów', () => {
  it('adds only identical, unambiguous whole grams or millilitres and retains each source', () => {
    const a = recipe('a', ['200 g mąki', '125 ml mleka', 'sól', '1 kg mąki'])
    const b = recipe('b', ['150 g mąki', '50 ml mleka', 'sól', '50–100 g mąki'])
    const rows = shoppingRows([a, b])
    expect(rows.map(row => row.text)).toEqual([
      '350 g mąki', '175 ml mleka', 'sól', '1 kg mąki', 'sól', '50–100 g mąki',
    ])
    expect(rows[0].sources).toEqual(['Przepis a · 200 g', 'Przepis b · 150 g'])
    expect(new Set(rows.map(row => row.id)).size).toBe(rows.length)
    expect(a.ingredientGroups[0].items[0].text).toBe('200 g mąki')
    expect(shoppingRows([a])[0].id).not.toBe(rows[0].id)
  })

  it('treats accented letters as part of a word and keeps standalone alternatives separate', () => {
    const choices = ['lub', 'ALBO', 'bądź', 'BĄDŹ', 'względnie', 'or', 'oder', 'ou', 'o', 'ewentualnie']
      .map(word => '20 g cukru ' + word + ' miodu')
    const recipeA = recipe('a', ['200 g masło', '25 ml soku z açai', ...choices])
    const recipeB = recipe('b', ['50 g masło', '5 ml soku z açai', ...choices])
    const rows = shoppingRows([recipeA, recipeB])
    expect(rows.map(row => row.text)).toEqual([
      '250 g masło', '30 ml soku z açai', ...choices, ...choices,
    ])
    expect(rows[0].sources).toEqual(['Przepis a · 200 g', 'Przepis b · 50 g'])
    expect(shoppingText('Zakupy', rows).split('\n').filter(line => line === '• 20 g cukru bądź miodu')).toHaveLength(2)
  })

  it('keeps a total\'s identity when recipes are reordered and changes it when its lines change', () => {
    const a = recipe('a', ['200 g masło', 'sól'])
    const b = recipe('b', ['50 g masło'])
    const both = shoppingRows([a, b])
    const reversed = shoppingRows([b, a])
    expect(reversed.map(row => row.text)).toEqual(['250 g masło', 'sól'])
    expect(reversed.map(row => row.id).sort()).toEqual(both.map(row => row.id).sort())
    expect(reversed[0]!.id).toBe(both[0]!.id)

    const total = both[0]!.id
    expect([shoppingRows([a])[0]!.id, shoppingRows([b])[0]!.id]).not.toContain(total)
    expect(shoppingRows([a, recipe('b', ['80 g masło'])])[0]!.id).not.toBe(total)
    expect(shoppingRows([a, b, recipe('c', ['10 g masło'])])[0]!.id).not.toBe(total)
    expect(shoppingRows([b, recipe('x', []), a])[0]!.id).toBe(total)
  })

  it('keeps the recipe language on every row', () => {
    const english = recipe('e', ['200 g butter', 'salt'])
    english.lang = 'en'
    expect(shoppingRows([recipe('p', ['50 g masło']), english]).map(row => [row.text, row.lang])).toEqual([
      ['50 g masło', 'pl'], ['200 g butter', 'en'], ['salt', 'en'],
    ])
  })

  it('keeps notes, ranges, alternatives, fractions and separate languages distinct', () => {
    const lines = ['½ kg selera', '20 g cukru lub miodu', '1,5 ml soku', '30 g sera']
    const a = recipe('a', lines)
    const b = recipe('b', lines)
    b.lang = 'de'
    const note = recipe('d', ['30 g sera'], 'do podania')
    const rows = shoppingRows([a, b, recipe('c', lines.slice(0, 3)), note])
    expect(rows).toHaveLength(12)
    expect(shoppingText('Jutro', rows.slice(-1))).toBe('Jutro\n• 30 g sera (do podania)')
    expect(shoppingText('Jutro', [])).toBe('')
  })
})
