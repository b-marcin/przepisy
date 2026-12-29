import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { ChefHat, Clock3, ExternalLink, Gauge, Heart, Star, Timer, Users } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { categories } from '../../shared/categories'
import type { Recipe, UserData } from '../../shared/recipe'
import { minutesLabel } from './food'
import { filterLibraryByCategory } from './library-filter'
import { canEdit, pendingUser, recipePhoto, userFor, viewingProfile } from './library-state'
import { LibraryStore } from './library-store'
import { RecipeLists } from './lists'
import { servingsLabel } from './portions'
import { Ingredients, Portions, StepContent, useChecklist, usePortions } from './recipe-parts'
import { cookHref, libraryHref } from './router'
import { CookidooRating, Header, RecipePhoto, type BackLink } from './ui'

const ratings: NonNullable<UserData['rating']>[] = [1, 2, 3, 4, 5]

function Note({ id, note, store }: { id: Recipe['id']; note: string; store: LibraryStore }) {
  const [draft, setDraft] = useState<string>()
  const [failed, setFailed] = useState(false)
  const revision = useRef(0)
  const pending = useRef<{ value: string; timeout: number } | null>(null)
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const save = useCallback(() => {
    const edit = pending.current
    if (!edit) return
    window.clearTimeout(edit.timeout)
    pending.current = null
    const saving = revision.current
    setFailed(false)
    void store.edit(id, { note: edit.value }).then(saved => {
      if (revision.current !== saving) return
      if (saved) setDraft(undefined)
      else setFailed(true)
    })
  }, [id, store])
  useEffect(() => {
    window.addEventListener('pagehide', save)
    return () => { window.removeEventListener('pagehide', save); save() }
  }, [save])
  const value = draft ?? note
  const status = failed ? 'Nie zapisano notatki.' : draft !== undefined ? 'Zapisywanie…'
    : pendingUser(state, id) ? 'Zapisano na urządzeniu, wyślę po połączeniu' : 'Zapisano'
  return <section className="recipe-section">
    <div className="section-heading"><h2><label htmlFor="note">Moja notatka</label></h2><span className="muted note-status" role="status">{status}</span></div>
    {failed && <button className="button secondary" onClick={() => {
      pending.current = { value, timeout: 0 }
      save()
    }}>Spróbuj ponownie</button>}
    <textarea id="note" rows={4} placeholder="Zapisz własne uwagi do przepisu…" value={value}
      onBlur={save} onChange={(event) => {
        const value = event.target.value
        revision.current++
        setFailed(false)
        setDraft(value)
        window.clearTimeout(pending.current?.timeout)
        pending.current = { value, timeout: window.setTimeout(save, 650) }
      }} />
  </section>
}

function Equipment({ recipe }: { recipe: Recipe }) {
  const items = [...recipe.utensils, ...recipe.appliances]
  if (!items.length) return null
  return <section className="recipe-section">
    <h2>Przybory i urządzenia</h2>
    <ul className="plain-list" lang={recipe.lang}>{items.map((item, index) => <li key={index}>{item}</li>)}</ul>
  </section>
}

export function RecipePage({ recipe, store, back }: { recipe: Recipe; store: LibraryStore; back?: BackLink }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const user = userFor(state, recipe.id)
  const editable = canEdit(state)
  const profile = viewingProfile(state)
  const checklist = useChecklist(recipe.id, recipe.ingredientGroups)
  const portions = usePortions(recipe)
  const photo = recipePhoto(state, recipe)
  const categoryIds = state.catalogue?.categories?.get(recipe.id)
  const recipeCategories = categoryIds?.length ? categories.filter(({ id }) => categoryIds.includes(id)) : []
  let stepNumber = 0
  return <>
    <Header section="recipe" store={store} back={back} />
    <main className="shell recipe-page">
      <div className={'recipe-hero' + (photo?.blob ? ' has-photo' : '')}>
        {photo && <RecipePhoto recipe={recipe} store={store} className="hero-photo" eager />}
        <div className="hero-info">
          <h1 className="recipe-title" lang={recipe.lang}>{recipe.title}</h1>
          <ul className="recipe-facts tabular-nums">
            {recipe.rating && <li><CookidooRating rating={recipe.rating} detailed /></li>}
            {recipe.times.prepMin !== null && <li><Timer size={18} aria-hidden="true" /> Przygotowanie {minutesLabel(recipe.times.prepMin)}</li>}
            {recipe.times.totalMin !== null && <li><Clock3 size={18} aria-hidden="true" /> Razem {minutesLabel(recipe.times.totalMin)}</li>}
            {recipe.servings && <li lang={recipe.lang}><Users size={18} aria-hidden="true" /> {servingsLabel(recipe.servings)}</li>}
            {recipe.difficulty && <li lang={recipe.lang}><Gauge size={18} aria-hidden="true" /> {recipe.difficulty}</li>}
            {recipe.devices.length > 0 && <li className="device-facts">{recipe.devices.map((device) =>
              <span key={device} className="device-badge">{device}</span>)}</li>}
          </ul>
          {recipeCategories.length > 0 && <ul className="recipe-categories" aria-label="Kategorie">
            {recipeCategories.map(({ id, name }) => <li key={id}>
              <button type="button" className="category-link" onClick={() => {
                filterLibraryByCategory(id)
                location.hash = libraryHref
              }}><span>{name}</span></button>
            </li>)}
          </ul>}
          {editable ? <div className="rating-block" role="group" aria-labelledby="user-rating">
            <p className="rating-label" id="user-rating">Twoja ocena</p>
            <div className="rating-controls">
              <Toggle className="button secondary icon-button favorite-toggle" pressed={user.favorite} aria-label="Ulubiony"
                onPressedChange={(favorite) => void store.edit(recipe.id, { favorite })}><Heart size={20} aria-hidden="true" /></Toggle>
              <ToggleGroup className="stars" value={user.rating ? [String(user.rating)] : []} aria-label="Gwiazdki"
                onValueChange={([value]) => void store.edit(recipe.id, { rating: ratings.find((rating) => String(rating) === value) ?? null })}>
                {ratings.map((rating) => <Toggle key={rating} className="button quiet icon-button" value={String(rating)} aria-label={'Oceń na ' + rating + ' z 5'}>
                  <Star size={24} fill={rating <= (user.rating ?? 0) ? 'currentColor' : 'none'} aria-hidden="true" />
                </Toggle>)}
              </ToggleGroup>
            </div>
          </div>
          : (user.favorite || user.rating) && <div className="preview-rating">
            {user.favorite && <span><Heart size={18} fill="currentColor" aria-hidden="true" /> Ulubiony</span>}
            {user.rating && <span><Star size={18} fill="currentColor" aria-hidden="true" /> Ocena · {profile?.name}: {user.rating}/5</span>}
          </div>}
          <RecipeLists recipe={recipe} store={store} />
          <div className="hero-actions">
            <a className="button primary desktop-cook" href={cookHref(recipe.id)}><ChefHat size={19} aria-hidden="true" /> Gotuj</a>
            <a className="button quiet original-link" href={recipe.source.url} target="_blank" rel="noreferrer">Oryginał w Cookidoo <ExternalLink size={15} aria-hidden="true" /></a>
          </div>
        </div>
      </div>

      <div className="recipe-columns">
        <div className="recipe-column">
          <section className="recipe-section ingredients-section">
            <h2>Składniki</h2>
            <Portions portions={portions} />
            <Ingredients recipe={portions.recipe} checklist={checklist} />
          </section>
          <aside className="recipe-extras">
            <Equipment recipe={recipe} />
            {recipe.nutrition && <section className="recipe-section">
              <h2>Wartości odżywcze</h2>
              <table className="nutrition tabular-nums" lang={recipe.lang}>
                {recipe.nutrition.per && <caption>{recipe.nutrition.per}</caption>}
                <tbody>{recipe.nutrition.items.map(({ name, value }, index) => <tr key={index}><th scope="row">{name}</th><td>{value}</td></tr>)}</tbody>
              </table>
            </section>}
          </aside>
        </div>
        <div className="recipe-column">
          <section className="recipe-section directions">
            <h2>Przygotowanie</h2>
            {recipe.stepGroups.map(({ title, steps }, group) => <div key={group} className="step-group" lang={recipe.lang}>
              {title && <h3>{title}</h3>}
              <ol start={stepNumber + 1}>{steps.map((step, index) => <li key={index}><span className="step-number tabular-nums" aria-hidden="true">{++stepNumber}</span><p><StepContent step={step} /></p></li>)}</ol>
            </div>)}
          </section>
          <div className="recipe-follow-up">
            {recipe.tips.length > 0 && <section className="recipe-section"><h2>Wskazówki</h2><ul className="plain-list" lang={recipe.lang}>{recipe.tips.map((tip, index) => <li key={index}>{tip}</li>)}</ul></section>}
            {editable ? <Note id={recipe.id} note={user.note} store={store} />
              : user.note && <section className="recipe-section"><h2>Notatka: {profile?.name}</h2><p className="readonly-note">{user.note}</p></section>}
          </div>
        </div>
      </div>
    </main>
    <div className="recipe-dock"><a className="button primary" href={cookHref(recipe.id)}><ChefHat size={19} aria-hidden="true" /> Gotuj</a></div>
  </>
}
