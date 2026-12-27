import type { Ingredient, Recipe } from '../../shared/recipe'

export interface ShoppingRow {
  /** Purchases are kept by id. A total's id is the set of lines behind it, so recipe order never changes it but any other change does. */
  id: string
  text: string
  lang: string
  sources: string[]
}

export function ingredientText({ text, note }: Pick<Ingredient, 'text' | 'note'>) {
  return note ? text + ' (' + note + ')' : text
}

// Only spaces divide words here. A JS word boundary also splits "masło" before the o.
const alternative = /(?:^| )(?:lub|albo|bądź|względnie|or|oder|ou|o|ewentualnie)(?: |$)/iu

/** A whole number of grams or millilitres of one plainly named product, or null when the line must stay as written. */
function summable({ text, note }: Ingredient) {
  const match = !note && /^([1-9]\d{0,5}) (g|ml) ([\p{L}\p{M} ]+)$/u.exec(text)
  if (!match || alternative.test(match[3])) return null
  return { amount: Number(match[1]), unit: match[2], name: match[3] }
}

// Never convert units or infer equivalence from similar product names.
export function shoppingRows(recipes: Recipe[]): ShoppingRow[] {
  const rows: ShoppingRow[] = []
  const sums = new Map<string, { row: ShoppingRow; total: number; parts: string[] }>()
  for (const recipe of recipes) {
    recipe.ingredientGroups.forEach(({ title, items }, group) => {
      items.forEach((ingredient, index) => {
        const source = title ? recipe.title + ' · ' + title : recipe.title
        const part = JSON.stringify([recipe.id, group, index, ingredient.text, ingredient.note])
        const quantity = summable(ingredient)
        if (!quantity) {
          rows.push({ id: part, text: ingredientText(ingredient), lang: recipe.lang, sources: [source] })
          return
        }
        const key = JSON.stringify([recipe.lang, quantity.unit, quantity.name])
        let sum = sums.get(key)
        if (!sum) {
          sum = { row: { id: '', text: '', lang: recipe.lang, sources: [] }, total: 0, parts: [] }
          sums.set(key, sum)
          rows.push(sum.row)
        }
        sum.total += quantity.amount
        sum.parts.push(part)
        sum.row.text = sum.total + ' ' + quantity.unit + ' ' + quantity.name
        sum.row.sources.push(source + ' · ' + quantity.amount + ' ' + quantity.unit)
      })
    })
  }
  for (const { row, parts } of sums.values()) row.id = JSON.stringify(parts.sort())
  return rows
}

export function shoppingText(title: string, rows: Pick<ShoppingRow, 'text'>[]) {
  return rows.length ? [title, ...rows.map(row => '• ' + row.text)].join('\n') : ''
}
