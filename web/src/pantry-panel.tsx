import { Toggle } from '@base-ui/react/toggle'
import { Check } from 'lucide-react'
import { useRef } from 'react'
import type { Recipe } from '../../shared/recipe'
import { CopyList } from './copy-list'
import { recipeCount } from './food'
import type { LibraryView } from './library-filter'
import type { PantryMatch, pantryView } from './pantry'
import { shoppingText } from './shopping'

export function PantryPanel({ input, required, result, onChange }: {
  input: string; required: string[]; result: ReturnType<typeof pantryView>
  onChange: (change: Partial<LibraryView['pantry']>) => void
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  const { terms, pinned, matches, recipes } = result
  return <section className="pantry" aria-label="Mam w domu">
    <div className="pantry-heading">
      <label htmlFor="pantry-input">Co masz w domu?</label>
      <button type="button" className="button quiet" onClick={() => {
        onChange({ input: '', required: [] })
        field.current?.focus()
      }}>Wyczyść</button>
    </div>
    <textarea ref={field} id="pantry-input" rows={1} placeholder="np. mąka, jajka, miód" maxLength={1000} aria-describedby="pantry-hint"
      value={input} onChange={event => onChange({ input: event.target.value })} />
    <p className="muted" id="pantry-hint">Oddziel nazwy przecinkiem lub nową linią. Sprawdź rodzaj i ilość w przepisie.</p>
    {terms.length > 0 && <>
      <div className="filters" role="group" aria-label="Chcę zużyć">
        <span>Chcę zużyć</span>
        {terms.map(({ key, label }) => <Toggle key={key} className="chip" pressed={pinned.includes(key)}
          onPressedChange={pressed => onChange({ required: pressed ? [...required, key] : required.filter(pin => pin !== key) })}>
          {pinned.includes(key) && <Check size={15} aria-hidden="true" />}{label}
        </Toggle>)}
      </div>
      <p role="status">{matches.size || pinned.length
        ? <><strong>{recipeCount(recipes.length)}</strong> · {pinned.length ? 'Z zaznaczonymi składnikami' : 'Najwięcej dopasowań na górze'}</>
        : 'Brak dopasowań. Lista przepisów bez zmian.'}</p>
    </>}
  </section>
}

export function PantryDetails({ match, recipe }: { match: PantryMatch; recipe: Recipe }) {
  const { lang, title } = recipe
  return <details className="pantry-match">
    <summary>
      <strong>{match.used.length} z listy · {match.check.length} do sprawdzenia</strong>
      {match.check.length ? <span lang={lang}>{match.check.join(' · ')}</span> : <span>Wszystkie składniki dopasowane</span>}
    </summary>
    {match.check.length > 0 && <><strong>Do sprawdzenia</strong>
      <ul lang={lang}>{match.check.map((text, i) => <li key={i}>{text}</li>)}</ul>
      <CopyList kind="pantry" text={shoppingText(title, match.check.map(text => ({ text })))} /></>}
    <strong className="block">Pasujące składniki</strong>
    <ul lang={lang}>{match.found.map((text, i) => <li key={i}>{text}</li>)}</ul>
  </details>
}
