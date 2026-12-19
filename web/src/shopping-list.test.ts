// @vitest-environment jsdom
import { act, fireEvent, render } from '@testing-library/react'
import { createElement } from 'react'
import { expect, it } from 'vitest'
import type { Recipe } from '../../shared/recipe'
import { ShoppingList } from './shopping-list'

function recipe(id: string, lines: string[], lang = 'pl'): Recipe {
  return { id, title: 'Przepis ' + id, lang, ingredientGroups: [
    { title: null, items: lines.map((text) => ({ text, note: null, icon: null })) },
  ] } as Recipe
}

const a = recipe('a', ['200 g masło', 'sól'])
const b = recipe('b', ['50 g masło'])
const english = recipe('e', ['salt'], 'en')

function open(recipes: Recipe[]) {
  const view = render(createElement(ShoppingList, { title: 'Zakupy', recipes, missing: 0 }))
  fireEvent.click(view.getByRole('button', { name: 'Lista zakupów' }))
  const products = () => view.getByRole('list', { name: 'Produkty' }).querySelectorAll('li')
  const box = (text: string) => view.getByText(text).closest('li')!.querySelector('[role="checkbox"]')!
  const rerender = (next: Recipe[]) => view.rerender(createElement(ShoppingList, { title: 'Zakupy', recipes: next, missing: 0 }))
  return { view, products, box, rerender }
}

it('keeps a bought total checked when a refresh reverses the recipes behind it', async () => {
  const { view, box, rerender } = open([a, b])
  try {
    await act(async () => { fireEvent.click(box('250 g masło')) })
    expect(box('250 g masło').getAttribute('aria-checked')).toBe('true')
    rerender([b, a])
    expect(box('250 g masło').getAttribute('aria-checked')).toBe('true')
    expect(box('sól').getAttribute('aria-checked')).toBe('false')
    expect(view.getByText('Do kupienia 1/2')).toBeTruthy()
  } finally {
    view.unmount()
  }
})

it('keeps an explicit recipe choice when more recipes arrive', async () => {
  const { view, products, rerender } = open([a, b])
  try {
    await act(async () => { fireEvent.click(view.getByRole('button', { name: 'Odznacz wszystkie przepisy' })) })
    rerender([a, b, english])
    expect(products()).toHaveLength(0)
    expect(view.getByText('Wybierz przepisy u góry listy.')).toBeTruthy()

    const choices = view.getByRole('list', { name: 'Wybór przepisów' })
    await act(async () => { fireEvent.click(choices.querySelectorAll('[role="checkbox"]')[0]) })
    rerender([a, b, english, recipe('n', ['pieprz'])])
    expect([...products()].map(item => item.textContent)).toEqual(['200 g masłoPrzepis a · 200 g', 'sólPrzepis a'])

    await act(async () => { fireEvent.click(view.getByRole('button', { name: 'Odznacz wszystkie przepisy' })) })
    await act(async () => { fireEvent.click(view.getByRole('button', { name: 'Wybierz wszystkie przepisy' })) })
    expect(products()).toHaveLength(4)
    expect(view.getByText('salt').closest('[lang]')!.getAttribute('lang')).toBe('en')
  } finally {
    view.unmount()
  }
})
