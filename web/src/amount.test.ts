// @vitest-environment jsdom
import { act, fireEvent, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Recipe } from '../../shared/recipe'
import { Ingredients, Portions, useChecklist, usePortions } from './recipe-parts'
import { ShoppingList } from './shopping-list'

const recipe = { id: 'r1', title: 'Obiad', lang: 'pl', servings: { amount: 4, unit: 'porcje' }, ingredientGroups: [
  { title: null, items: [{ text: '200 g ryżu', note: null, icon: null }, { text: '1 łyżka oliwy', note: null, icon: null }] },
] } as Partial<Recipe> as Recipe

function Page({ recipe }: { recipe: Recipe }) {
  const portions = usePortions(recipe)
  const checklist = useChecklist(recipe.id)
  return createElement('div', null, createElement(Portions, { portions }), createElement(Ingredients, { recipe: portions.recipe, checklist }))
}

const writeText = vi.fn(async () => {})
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
beforeEach(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } }))
afterEach(() => {
  localStorage.clear()
  writeText.mockClear()
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
  else Reflect.deleteProperty(navigator, 'clipboard')
})

function open(shown = recipe) {
  const view = render(createElement(Page, { recipe: shown }))
  const field = () => view.getByLabelText('Ile gotujesz?') as HTMLInputElement
  const type = (value: string) => fireEvent.change(field(), { target: { value } })
  const press = (name: string) => act(async () => { fireEvent.click(view.getByRole('button', { name })) })
  return { view, field, type, press }
}

it('a changed amount reaches the rows, the copied text and the next visit, and "Przywróć" undoes it', async () => {
  const { view, type, press } = open()
  type('8')
  expect(view.getByText('400 g ryżu')).toBeTruthy()
  await press('Kopiuj brakujące')
  expect(writeText).toHaveBeenLastCalledWith('Obiad\n\n• 400 g ryżu\n• 2 łyżki oliwy')
  view.unmount()

  const next = open()
  try {
    expect(next.field().value).toBe('8')
    await next.press('Przywróć')
    expect(next.field().value).toBe('4')
    expect(next.view.getByText('200 g ryżu')).toBeTruthy()
    expect(next.view.queryByRole('button', { name: 'Przywróć' })).toBeNull()
    expect(localStorage.getItem('przepisy:amount:r1')).toBeNull()
  } finally {
    next.view.unmount()
  }
})

it.each(['', '0'])('typing %j keeps the last valid amount and shows it again on blur', (value) => {
  const { view, field, type } = open()
  try {
    type('6')
    type(value)
    expect(field().value).toBe(value)
    expect(view.getByText('300 g ryżu')).toBeTruthy()
    fireEvent.blur(field())
    expect(field().value).toBe('6')
  } finally {
    view.unmount()
  }
})

it.each(['2,5', '2.5'])('accepts a decimal typed as %s', (value) => {
  const { view, field, type } = open()
  try {
    type(value)
    fireEvent.blur(field())
    expect(field().value).toBe('2,5')
    expect(view.getByText('125 g ryżu')).toBeTruthy()
  } finally {
    view.unmount()
  }
})

it('goes from one jar to a half and back with the buttons', async () => {
  const { view, field, press } = open({ ...recipe, servings: { amount: 1, unit: 'słoik' } })
  try {
    await press('Mniej')
    expect(field().value).toBe('0,5')
    expect(view.getByText('100 g ryżu')).toBeTruthy()
    expect(view.getByRole('button', { name: 'Mniej' }).getAttribute('aria-disabled')).toBe('true')
    await press('Więcej')
    expect(field().value).toBe('1')
    expect(view.queryByRole('button', { name: 'Przywróć' })).toBeNull()
  } finally {
    view.unmount()
  }
})

it.each([null, { amount: 0, unit: 'porcji' }])('offers no amount when the recipe has none', (servings) => {
  const { view } = open({ ...recipe, servings })
  expect(view.queryByLabelText('Ile gotujesz?')).toBeNull()
  view.unmount()
})

it('keeps using the original amount after resetting it with the buttons and refreshing the recipe', async () => {
  const { view, field, press } = open()
  try {
    await press('Więcej')
    await press('Mniej')
    expect(localStorage.getItem('przepisy:amount:r1')).toBeNull()
    view.rerender(createElement(Page, { recipe: { ...recipe, servings: { amount: 8, unit: 'porcji' } } }))
    expect(field().value).toBe('8')
    expect(view.getByText('200 g ryżu')).toBeTruthy()
  } finally {
    view.unmount()
  }
})

it.each(['"8"', '-2', '{', 'null', '1e999'])('ignores the stored value %s', (value) => {
  localStorage.setItem('przepisy:amount:r1', value)
  const { view, field } = open()
  expect(field().value).toBe('4')
  view.unmount()
})

it('the shopping list reads the chosen amounts each time it opens and leaves the recipe alone', () => {
  const before = structuredClone(recipe)
  const view = render(createElement(ShoppingList, { title: 'Zakupy', recipes: [recipe], missing: 0 }))
  const show = () => fireEvent.click(view.getByRole('button', { name: 'Lista zakupów' }))
  try {
    show()
    expect(view.getByText('200 g ryżu')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Zamknij zakupy' }))
    localStorage.setItem('przepisy:amount:r1', '8')
    show()
    expect(view.getByText('400 g ryżu')).toBeTruthy()
    expect(view.getByText('Obiad (8 porcji) · 400 g')).toBeTruthy()
    expect(view.getByRole('list', { name: 'Wybór przepisów', hidden: true }).textContent).toBe('Obiad (8 porcji)')
    expect(recipe).toEqual(before)
  } finally {
    view.unmount()
  }
})
