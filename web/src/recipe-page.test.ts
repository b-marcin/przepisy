// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { act, fireEvent, render } from '@testing-library/react'
import { createElement } from 'react'
import { expect, it, vi } from 'vitest'
import type { Recipe } from '../../shared/recipe'
import fixture from '../../fixtures/data/recipes/r900001.json?raw'
import { LibraryStore, userFor } from './library-store'
import { newProfileId, userPath } from './profiles'
import { RecipePage } from './recipe-page'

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
