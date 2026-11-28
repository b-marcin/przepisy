import { expect, it } from 'vitest'
import { parseCategories } from './categories'

it('keeps known category IDs once and distinguishes empty entries from missing recipes', () => {
  const soup = 'VrkNavCategory-RPF-002'
  const parsed = parseCategories({ schema: 1, recipes: { r1: [soup, 'future-id', soup], r2: [] } })
  expect(parsed).toEqual(new Map([['r1', [soup]], ['r2', []]]))
})

it.each([
  null,
  { schema: 2, recipes: {} },
  { schema: 1 },
  { schema: 1, recipes: null },
  { schema: 1, recipes: [] },
  { schema: 1, recipes: { invalid: [] } },
  { schema: 1, recipes: { r1: 'VrkNavCategory-RPF-002' } },
  { schema: 1, recipes: { r1: [25] } },
])('rejects malformed categories: %j', (value) => {
  expect(parseCategories(value)).toBeNull()
})
