import { expect, it } from 'vitest'
import { isListId, listTitle, parseProfiles } from './profiles'

it('przycina nazwę listy i sprawdza limit 1–40 znaków', () => {
  expect(listTitle('  Letnie ciasta  ', [])).toEqual({ title: 'Letnie ciasta' })
  expect(listTitle('   ', [])).toHaveProperty('error')
  expect(listTitle('ż'.repeat(40), [])).toHaveProperty('title')
  expect(listTitle('ż'.repeat(41), [])).toHaveProperty('error')
})

it('sprawdza unikalność bez uwzględniania wielkości liter i pozwala zmienić pisownię własnej nazwy', () => {
  const id = 'aaaaaaaaaa'
  if (!isListId(id)) throw new Error('Invalid fixture id')
  const lists = [{ schema: 1 as const, id, title: 'Świąteczne', recipeIds: [], createdAt: '', updatedAt: '' }]
  expect(listTitle(' śWIĄTECZNE ', lists)).toEqual({ error: 'Taka nazwa już istnieje' })
  expect(listTitle('ŚWIĄTECZNE', lists, id)).toEqual({ title: 'ŚWIĄTECZNE' })
})

it('odrzuca powtórzone identyfikatory, błędne role i identyfikatory zawierające ścieżkę', () => {
  const member = { id: 'olek', name: 'Olek', role: 'member' }
  expect(parseProfiles({ schema: 1, profiles: [member] })).toEqual({ schema: 1, profiles: [member] })
  for (const profiles of [[], [member, member], [{ ...member, role: 'owner' }], [{ ...member, id: '../olek' }]]) {
    expect(parseProfiles({ schema: 1, profiles })).toBeNull()
  }
})
