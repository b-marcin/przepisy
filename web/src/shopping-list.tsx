import { Checkbox } from '@base-ui/react/checkbox'
import { Dialog } from '@base-ui/react/dialog'
import { Check, ShoppingBasket, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { Recipe, RecipeId } from '../../shared/recipe'
import { CopyList } from './copy-list'
import { recipeCount } from './food'
import { servingsLabel } from './portions'
import { cookedRecipe } from './recipe-parts'
import { shoppingRows, shoppingText } from './shopping'

function toggle<T>(ids: ReadonlySet<T>, id: T) {
  const next = new Set(ids)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}

/** The recipe as it will be cooked, named with its amount when that differs from the original. */
function forShopping(recipe: Recipe) {
  const cooked = cookedRecipe(recipe)
  return cooked === recipe || !cooked.servings ? recipe
    : { ...cooked, title: recipe.title + ' (' + servingsLabel(cooked.servings) + ')' }
}

export function ShoppingList({ title, recipes: originals, missing }: { title: string; recipes: Recipe[]; missing: number }) {
  const [open, setOpen] = useState(false)
  // Amounts live in localStorage, so they are read again each time the dialog opens.
  const recipes = useMemo(() => open ? originals.map(forShopping) : originals, [originals, open])
  // null follows every recipe on the list, including ones that arrive later. Any choice by the user is kept as it is.
  const [chosen, choose] = useState<ReadonlySet<RecipeId> | null>(null)
  const [bought, mark] = useState<ReadonlySet<string>>(new Set())
  const selected = chosen ? recipes.filter(recipe => chosen.has(recipe.id)) : recipes
  const rows = shoppingRows(selected)
  const remaining = rows.filter(row => !bought.has(row.id))
  const text = shoppingText(title, remaining)
  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger className="button secondary"><ShoppingBasket size={18} aria-hidden="true" /> Lista zakupów</Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Backdrop className="backdrop" />
      <Dialog.Popup className="dialog list-sheet shopping">
        <div className="sheet-heading">
          <Dialog.Title>Lista zakupów</Dialog.Title>
          <Dialog.Close className="button quiet icon-button" aria-label="Zamknij zakupy"><X size={21} /></Dialog.Close>
        </div>
        <div className="sheet-content">
          <details>
            <summary>{title} · {recipeCount(selected.length)}</summary>
            <ul className="list-choices" aria-label="Wybór przepisów">
              {recipes.map(recipe => <li key={recipe.id}><label>
                <Checkbox.Root className="checkbox" checked={!chosen || chosen.has(recipe.id)}
                  onCheckedChange={() => choose(old => toggle(old ?? new Set(recipes.map(({ id }) => id)), recipe.id))}>
                  <Checkbox.Indicator><Check size={15} /></Checkbox.Indicator>
                </Checkbox.Root>
                <span lang={recipe.lang}>{recipe.title}</span>
              </label></li>)}
            </ul>
            <button className="button quiet" onClick={() => choose(selected.length ? new Set() : null)}>
              {selected.length ? 'Odznacz wszystkie przepisy' : 'Wybierz wszystkie przepisy'}
            </button>
          </details>
          {missing > 0 && <p className="muted">Pominięto niedostępne przepisy ({missing}).</p>}
          <Dialog.Description className="muted">
            Zaznaczenia zostają do wyjścia z tej strony. Nie zmienią składników w przepisach.
          </Dialog.Description>
          {selected.length === 0 && <p>Wybierz przepisy u góry listy.</p>}
          <ul aria-label="Produkty" className="shopping-rows">
            {rows.map(row => <li key={row.id}><label>
              <Checkbox.Root className="checkbox" checked={bought.has(row.id)} onCheckedChange={() => mark(old => toggle(old, row.id))}>
                <Checkbox.Indicator><Check size={15} /></Checkbox.Indicator>
              </Checkbox.Root>
              <span lang={row.lang}><span>{row.text}</span><small className="muted">{row.sources.join(' + ')}</small></span>
            </label></li>)}
          </ul>
        </div>
        <div className="shopping-footer">
          <span className="tabular-nums" aria-live="polite">{rows.length && !remaining.length ? 'Wszystko kupione' : 'Do kupienia ' + remaining.length + '/' + rows.length}</span>
          <CopyList kind="shopping" text={text} />
        </div>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
