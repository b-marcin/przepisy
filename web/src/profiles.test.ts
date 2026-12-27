import { expect, it } from 'vitest'
import type { ProfileChange } from '../../shared/recipe'
import { activeProfiles, applyProfileChanges, assertRetains, isListId, listTitle, newProfileId, parseProfiles, replayProfiles,
  profileName, requireProfiles } from './profiles'

const file = requireProfiles('{"schema":1,"profiles":[{"id":"ala","name":"Ala","role":"admin"},{"id":"olek","name":"Olek","role":"member"}]}')
const [admin, member] = file.profiles
const ewa = newProfileId('Ewa', new Set())

it('przycina nazwę listy i sprawdza limit 1–40 znaków', () => {
  expect(listTitle('  Letnie ciasta  ', [])).toEqual({ title: 'Letnie ciasta' })
  expect(listTitle('   ', [])).toHaveProperty('error')
  expect(listTitle('ż'.repeat(40), [])).toHaveProperty('title')
  expect(listTitle('ż'.repeat(41), [])).toHaveProperty('error')
})

it('keeps the built-in favourites title unique on create and rename', () => {
  expect(listTitle(' ULUBIONE ', [])).toEqual({ error: 'Taka nazwa już istnieje' })
  const id = 'lunch'
  if (!isListId(id)) throw new Error('Invalid fixture id')
  expect(listTitle('Ulubione', [], id)).toEqual({ error: 'Taka nazwa już istnieje' })
  expect(listTitle('Ulubione ciasta', [])).toEqual({ title: 'Ulubione ciasta' })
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

it('zachowuje tylko dosłowne archived: true i pomija nieznane pola', () => {
  for (const archived of [false, 'true', 1, null, undefined]) {
    expect(parseProfiles({ schema: 1, profiles: [{ ...member, archived, extra: true }] })?.profiles).toEqual([member])
  }
  const hidden = { ...member, archived: true }
  const parsed = parseProfiles({ schema: 1, profiles: [admin, { ...hidden, extra: true }] })
  expect(parsed?.profiles).toEqual([admin, hidden])
  expect(activeProfiles(parsed?.profiles ?? [])).toEqual([admin])
})

it('powtarza zmiany bez duplikatów po dodaniu, zmianie imienia i ukryciu', () => {
  const changes: ProfileChange[] = [
    { kind: 'add', id: ewa, name: 'Ewa' },
    { kind: 'rename', id: ewa, name: 'Ewelina' },
    { kind: 'archive', id: ewa, archived: true },
    { kind: 'archive', id: admin.id, archived: true },
  ]
  const result = applyProfileChanges(file, changes)
  expect(result.profiles).toEqual([admin, member, { id: ewa, name: 'Ewelina', role: 'member', archived: true }])
  expect(applyProfileChanges(result, changes)).toEqual(result)
  expect(applyProfileChanges(result, [{ kind: 'archive', id: ewa, archived: false }]).profiles[2]).not.toHaveProperty('archived')
  expect(file.profiles).toEqual([admin, member])
})

it('pomija powtórzony identyfikator i zajęte imię, również ukrytej osoby', () => {
  const hiddenFile = applyProfileChanges(file, [{ kind: 'archive', id: member.id, archived: true }])
  expect(applyProfileChanges(hiddenFile, [
    { kind: 'add', id: member.id, name: 'Ewa' },
    { kind: 'add', id: ewa, name: 'oLEK' },
    { kind: 'rename', id: ewa, name: 'Ewelina' },
    { kind: 'archive', id: ewa, archived: true },
  ])).toEqual(hiddenFile)
})

it('stabilizuje dodawanie, gdy późniejsza zmiana imienia zwalnia nazwę', () => {
  const changes: ProfileChange[] = [
    { kind: 'add', id: ewa, name: 'Olek' },
    { kind: 'rename', id: member.id, name: 'Damian' },
  ]
  const result = applyProfileChanges(file, changes)
  expect(result.profiles).toHaveLength(3)
  expect(applyProfileChanges(result, changes)).toEqual(result)
})

it('preserves a name claimed by another person before a queued rename arrives', () => {
  const taken = { id: ewa, name: 'Ewa', role: 'member' as const, archived: true as const }
  const remote = { ...file, profiles: [...file.profiles, taken] }
  const changes: ProfileChange[] = [
    { kind: 'rename', id: member.id, name: 'EWA' },
    { kind: 'rename', id: admin.id, name: 'Alicja' },
  ]
  expect(() => assertRetains(remote, applyProfileChanges(remote, changes))).toThrow('Taka osoba już istnieje.')
  const corrected = applyProfileChanges(remote, [...changes, { kind: 'rename', id: member.id, name: 'Oliwier' }])
  expect(() => assertRetains(remote, corrected)).not.toThrow()
  expect(corrected.profiles).toEqual([{ ...admin, name: 'Alicja' }, { ...member, name: 'Oliwier' }, taken])
})

it('odrzuca utratę osoby, zmianę roli, zmianę zestawu administratorów i ukrycie jedynego administratora', () => {
  for (const profiles of [[admin], [admin, { ...member, role: 'admin' as const }],
    [admin, member, { ...admin, id: ewa }], [member, { ...admin, id: ewa }],
    [{ ...admin, archived: true as const }, member], [admin, member, member]]) {
    expect(() => assertRetains(file, { schema: 1, profiles })).toThrow('Nic nie zapisano.')
  }
  expect(() => assertRetains(file, applyProfileChanges(file, [{ kind: 'archive', id: member.id, archived: true }]))).not.toThrow()
})

it('gives profiles independent IDs even when two devices normalize names identically', () => {
  const one = newProfileId('Łucja', new Set())
  const two = newProfileId('Lucja', new Set())
  expect(one).toMatch(/^lucja-[a-f0-9-]+$/)
  expect(two).not.toBe(one)
  expect(newProfileId('Zoë Ann', new Set())).toMatch(/^zoe-ann-/)
  expect(newProfileId('🫐', new Set())).toMatch(/^osoba-/)
})

it('holds an archive if the targeted member has since become an admin', () => {
  const promoted = { schema: 1 as const, profiles: [admin, { ...member, role: 'admin' as const }] }
  expect(() => replayProfiles(promoted, [{ kind: 'archive', id: member.id, archived: true }])).toThrow('administratora')
})

it('holds ambiguous additions already queued by older devices', () => {
  const changes: ProfileChange[] = [
    { kind: 'add', id: ewa, name: 'Łucja' },
    { kind: 'add', id: ewa, name: 'Lucja' },
    { kind: 'rename', id: ewa, name: 'Lucy' },
  ]
  expect(applyProfileChanges(file, changes)).toEqual(file)
  expect(() => replayProfiles(file, changes)).toThrow('Dwie osoby')
})

it('sprawdza imię względem wszystkich osób i pozwala zmienić własną pisownię', () => {
  const profiles = applyProfileChanges(file, [{ kind: 'archive', id: member.id, archived: true }]).profiles
  expect(profileName('   ', profiles)).toEqual({ error: 'Wpisz imię.' })
  expect(profileName('ż'.repeat(41), profiles)).toEqual({ error: 'Imię może mieć najwyżej 40 znaków.' })
  expect(profileName(' oLEK ', profiles)).toEqual({ error: 'Taka osoba już istnieje.' })
  expect(profileName(' oLEK ', profiles, member.id)).toEqual({ name: 'oLEK' })
})
