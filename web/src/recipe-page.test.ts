// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { act, fireEvent, render } from '@testing-library/react'
import { createElement } from 'react'
import { expect, it, vi } from 'vitest'
import type { Recipe } from '../../shared/recipe'
import fixture from '../../fixtures/data/recipes/r900001.json?raw'
import { userFor } from './library-state'
import { LibraryStore } from './library-store'
import { newProfileId, userPath } from './profiles'
import { RecipePage } from './recipe-page'
import { Ingredients } from './recipe-parts'

it('shows later synced notes once the local draft has been saved', async () => {
  const recipe: Recipe = JSON.parse(fixture)
  const profile = newProfileId('Ala', new Set())
  const profiles = { schema: 1, profiles: [{ id: profile, name: 'Ala', role: 'member' }] }
  const files: Record<string, string> = { 'profiles.json': 'note-profiles' }
  const texts = new Map([['note-profiles', JSON.stringify(profiles)]])
  const store = new LibraryStore(Promise.resolve({
    snapshot: async () => ({ files: { ...files } }),
    readTexts: async () => texts,
    write: async () => 'saved-note',
    readBlob: async () => { throw new Error('Unexpected image read') },
    updateProfiles: async () => { throw new Error('Unexpected profile edit') },
    delete: async () => { throw new Error('Unexpected delete') },
  }), 'note-draft', () => true, profile)
  await store.sync()
  const page = render(createElement(RecipePage, { recipe, store }))
  const clock = vi.spyOn(Date, 'now')
  try {
    const note = page.getByLabelText('Moja notatka')
    if (!(note instanceof HTMLTextAreaElement)) throw new Error('Missing note editor')
    fireEvent.change(note, { target: { value: 'Moja wersja' } })
    fireEvent.blur(note)
    await act(() => store.sync())
    const saved = userFor(store.getState(), recipe.id)
    expect(saved.note).toBe('Moja wersja')
    files[userPath(profile, recipe.id)] = 'newer-note'
    texts.set('newer-note', JSON.stringify({ ...saved, note: 'Nowsza wersja' }))
    clock.mockReturnValue(Date.now() + 30_000)
    await act(() => store.sync())
    expect(note.value).toBe('Nowsza wersja')
    expect(page.getByText('Zapisano')).toBeTruthy()
  } finally {
    clock.mockRestore()
    page.unmount()
  }
})

it('copies only unchecked ingredients with notes and skips finished groups', async () => {
  const recipe: Recipe = JSON.parse(fixture)
  recipe.title = 'Obiad'
  recipe.ingredientGroups = [
    { title: 'Sos', items: [{ text: '1 cytryna', note: null, icon: null }] },
    { title: 'Ryba', items: [{ text: 'Łosoś', note: 'bez skóry', icon: null }, { text: 'sól', note: null, icon: null }] },
    { title: null, items: [{ text: 'cukier', note: null, icon: null }] },
  ]
  const checklist = { checked: ['0:0', '1:1'], change: vi.fn(), reset: vi.fn() }
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('blocked'))
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  const view = render(createElement(Ingredients, { recipe, checklist }))
  try {
    const copy = () => view.getByRole('button', { name: 'Kopiuj brakujące' })
    await act(async () => { fireEvent.click(copy()) })
    expect(writeText).toHaveBeenCalledWith('Obiad\n\nRyba\n• Łosoś (bez skóry)\n\n• cukier')
    expect(view.getByRole('status').textContent).toContain('Skopiowano')
    await act(async () => { fireEvent.click(copy()) })
    expect((view.getByLabelText('Lista do skopiowania') as HTMLTextAreaElement).value).toBe(writeText.mock.calls[0]![0])
    expect(checklist.change).not.toHaveBeenCalled()
    expect(checklist.reset).not.toHaveBeenCalled()
    view.rerender(createElement(Ingredients, { recipe, checklist: { ...checklist, checked: ['0:0', '1:0', '1:1', '2:0'] } }))
    expect(view.queryByLabelText('Lista do skopiowania')).toBeNull()
    expect((copy() as HTMLButtonElement).disabled).toBe(true)
  } finally {
    view.unmount()
    if (original) Object.defineProperty(navigator, 'clipboard', original)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
})

it('runs one clipboard write at a time and drops results for a list that has since changed', async () => {
  const recipe: Recipe = JSON.parse(fixture)
  recipe.title = 'Obiad'
  recipe.ingredientGroups = [{ title: null, items: [{ text: 'sól', note: null, icon: null }, { text: 'cukier', note: null, icon: null }] }]
  const checklist = { checked: [] as string[], change: vi.fn(), reset: vi.fn() }
  const writes: ((fail: boolean) => void)[] = []
  const writeText = vi.fn(() => new Promise<void>((resolve, reject) => {
    writes.push((fail) => fail ? reject(new Error('blocked')) : resolve())
  }))
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  const ingredients = (checked: string[]) => createElement(Ingredients, { recipe, checklist: { ...checklist, checked } })
  const view = render(ingredients([]))
  try {
    const copy = () => view.getByRole('button', { name: 'Kopiuj brakujące' }) as HTMLButtonElement
    await act(async () => { fireEvent.click(copy()) })
    view.rerender(ingredients(['0:0']))
    expect(copy().disabled).toBe(true)
    fireEvent.click(copy())
    expect(writeText).toHaveBeenCalledTimes(1)
    await act(async () => { writes[0]!(false) })
    expect(view.queryByRole('status')).toBeNull()
    expect(copy().disabled).toBe(false)

    await act(async () => { fireEvent.click(copy()) })
    expect(writeText).toHaveBeenLastCalledWith('Obiad\n\n• cukier')
    view.rerender(ingredients([]))
    await act(async () => { writes[1]!(true) })
    expect(view.queryByLabelText('Lista do skopiowania')).toBeNull()
    view.rerender(ingredients(['0:0']))
    expect((view.getByLabelText('Lista do skopiowania') as HTMLTextAreaElement).value).toBe('Obiad\n\n• cukier')
  } finally {
    view.unmount()
    if (original) Object.defineProperty(navigator, 'clipboard', original)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
})
