import { Dialog } from '@base-ui/react/dialog'
import { Menu } from '@base-ui/react/menu'
import { Popover } from '@base-ui/react/popover'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { ArrowDownWideNarrow, BookOpen, Check, ChevronDown, Heart, KeyRound, LoaderCircle, Plus, Refrigerator, Search, SearchX, X } from 'lucide-react'
import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Recipe } from '../../shared/recipe'
import { recipeCount } from './food'
import { available, buckets, emptyFilters, filterRecipes, getView, isSort, libraryFacets, sorters, subscribeView, updateView,
  type FilterOption, type LibraryView } from './library-filter'
import { userFor, viewingProfile, type SyncStatus } from './library-state'
import type { LibraryStore } from './library-store'
import { pantryView } from './pantry'
import { PantryDetails, PantryPanel } from './pantry-panel'
import { RecipeCard } from './recipe-card'
import { settingsHref } from './router'
import { cn, Header, StandIn } from './ui'

function rateLimitLabel(until: number) {
  const time = new Intl.DateTimeFormat('pl-PL', { hour: '2-digit', minute: '2-digit' }).format(until)
  return 'Dostęp będzie wznowiony o ' + time
}

function syncLabel(status: SyncStatus): string {
  switch (status.kind) {
    case 'idle': return 'Synchronizuj'
    case 'syncing': return 'Synchronizacja…'
    case 'synced': return 'Zsynchronizowano'
    case 'pending': return 'Niewysłane zmiany'
    case 'offline': return 'Offline'
    case 'rateLimited': return rateLimitLabel(status.until)
    case 'authError': return 'Brak dostępu'
    case 'error': return 'Błąd synchronizacji'
  }
}

const noRecipes: Recipe[] = []

export function Library({ store, welcome }: { store: LibraryStore; welcome?: ReactNode }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const view = useSyncExternalStore(subscribeView, getView)
  const { query, favorite, time, sort, pantry } = view
  const [tagsOpen, setTagsOpen] = useState(false)
  const recipes = state.catalogue?.recipes ?? noRecipes
  const lookup = state.catalogue?.categories ?? null
  const facets = useMemo(() => libraryFacets(recipes, lookup), [recipes, lookup])
  const rankedTags = facets.tags
  // A synced change can remove the last recipe behind a selected filter.
  const tags = useMemo(() => view.tags.filter(tag => rankedTags.includes(tag)), [view.tags, rankedTags])
  const category = useMemo(() => available(view.category, facets.categories), [view.category, facets])
  const difficulty = useMemo(() => available(view.difficulty, facets.difficulties), [view.difficulty, facets])
  const profile = viewingProfile(state)?.id
  const user = useMemo(() => (recipe: Recipe) => userFor(state, recipe.id, profile),
    [profile, state.catalogue?.users, state.outbox])
  const filtered = useMemo(() => filterRecipes(recipes, { query, favorite, time, sort, category, difficulty, tags }, lookup, user),
    [recipes, query, favorite, time, sort, category, difficulty, tags, lookup, user])
  const pantryResult = useMemo(() => pantryView(filtered, pantry.input, pantry.required),
    [filtered, pantry.input, pantry.required])
  const { terms, matches, recipes: visible } = pantryResult

  const loading = !state.catalogue && ['idle', 'syncing'].includes(state.status.kind)
  const status = state.status.kind
  const auth = status === 'authError'
  const warning = auth || status === 'error'
  const label = syncLabel(state.status)
  const syncName = warning ? label + '. Otwórz ustawienia'
    : status === 'synced' || status === 'offline' || status === 'pending' ? label + '. Synchronizuj' : label
  const clear = () => updateView(emptyFilters)
  const changePantry = (change: Partial<LibraryView['pantry']>) => updateView({ pantry: { ...getView().pantry, ...change } })
  const toggleTag = (tag: string, pressed: boolean) => updateView({
    tags: pressed ? [...new Set([...getView().tags, tag])] : getView().tags.filter((selected) => selected !== tag),
  })

  return <>
    <Header section="library" store={store} />
    <main className="shell library-page">
      <div className="library-heading">
        <h1>Biblioteka</h1>
        <p className="library-meta muted">
          <span className="tabular-nums">{state.catalogue ? recipeCount(recipes.length) : 'Zapisane przepisy'}</span>
          <span aria-hidden="true">·</span>
          <button type="button" className={cn('sync-status', warning && 'is-warning')} aria-label={syncName}
            disabled={status === 'syncing' || status === 'rateLimited'}
            onClick={() => {
              if (warning) location.hash = settingsHref
              else void store.sync()
            }}>
            {status === 'synced' && <Check size={14} aria-hidden="true" />}
            {status === 'syncing' && <LoaderCircle size={14} className="motion-safe:animate-spin" aria-hidden="true" />}
            <span role="status">{label}</span>
          </button>
        </p>
      </div>
      {welcome}
      {!!state.catalogue?.invalid.size && <p className="notice" role="alert">
        Pominięto nieprawidłowe pliki: {[...state.catalogue.invalid].join(', ')}
      </p>}
      {auth ? <StandIn icon={<KeyRound size={25} />} title="Brak dostępu do biblioteki">
        <p className="muted">Sprawdź token i nazwę repozytorium.</p>
        <a href={settingsHref} className="button primary">Otwórz ustawienia</a>
      </StandIn> : <>
        {state.status.kind === 'error' && <p className="notice" role="alert">{state.status.message}</p>}
        {state.status.kind === 'offline' && !state.catalogue && <StandIn icon={<BookOpen size={25} />} title="Biblioteka jest niedostępna offline">
          <p className="muted">Połącz się z internetem, aby pobrać przepisy na to urządzenie.</p>
          <button className="button secondary" onClick={() => void store.sync()}>Spróbuj ponownie</button>
        </StandIn>}
        {(loading || recipes.length > 0) && <div className="library-controls">
          <div className="search-sort">
            <div className="search-field">
              <Search size={19} aria-hidden="true" />
              <input type="search" aria-label="Szukaj przepisów" placeholder="Szukaj w bibliotece" value={query} onChange={(event) => updateView({ query: event.target.value })} />
              {query && <button className="button icon-button quiet" aria-label="Wyczyść wyszukiwanie" onClick={() => updateView({ query: '' })}><X size={17} /></button>}
            </div>
            <Menu.Root>
              <Menu.Trigger className="button secondary sort-trigger" aria-label={'Sortuj: ' + sorters[sort].label}>
                <ArrowDownWideNarrow size={18} aria-hidden="true" /><span>{sorters[sort].label}</span><ChevronDown size={15} aria-hidden="true" />
              </Menu.Trigger>
              <Menu.Portal><Menu.Positioner align="end" sideOffset={6} className="floating">
                <Menu.Popup className="popover">
                  <Menu.RadioGroup value={sort} onValueChange={(value) => { if (isSort(value)) updateView({ sort: value }) }}>
                    {Object.entries(sorters).map(([value, { label }]) => <Menu.RadioItem key={value} value={value} className="menu-item" closeOnClick>
                      {label}<Menu.RadioItemIndicator><Check size={16} /></Menu.RadioItemIndicator>
                    </Menu.RadioItem>)}
                  </Menu.RadioGroup>
                </Menu.Popup>
              </Menu.Positioner></Menu.Portal>
            </Menu.Root>
          </div>
          <div className="filter-row">
            <Toggle pressed={favorite} onPressedChange={(value) => updateView({ favorite: value })} className="chip"><Heart size={15} aria-hidden="true" />Ulubione</Toggle>
            <button type="button" className="chip" aria-expanded={pantry.open} data-filter-active={terms.length > 0 || undefined}
              onClick={() => changePantry({ open: !pantry.open })}>
              <Refrigerator size={16} aria-hidden="true" />
              <span className="tabular-nums">Mam w domu{terms.length > 0 && ' · ' + terms.length}</span>
            </button>
            <FilterPopover label="Kategoria" title="Filtr kategorii" className="category-popover"
              options={facets.categories} value={category} onChange={(value) => updateView({ category: value })} />
            <FilterPopover label="Trudność" title="Filtr trudności" className="difficulty-popover"
              options={facets.difficulties} value={difficulty} onChange={(value) => updateView({ difficulty: value })} />
            <ToggleGroup value={time} onValueChange={(value) => updateView({ time: value })} aria-label="Czas całkowity" className="filters">
              {buckets.map(({ value, label, description }) => <Toggle key={value} value={value} className="chip" title={description}>{label}</Toggle>)}
            </ToggleGroup>
            {rankedTags.length > 0 && <div className="filters" role="group" aria-label="Tagi">
              {rankedTags.slice(0, 2).map((tag) => <Toggle key={tag} pressed={tags.includes(tag)} onPressedChange={(pressed) => toggleTag(tag, pressed)} className="chip">{tag}</Toggle>)}
              {rankedTags.length > 2 && <Popover.Root open={tagsOpen} onOpenChange={setTagsOpen}>
                <Popover.Trigger className="chip" aria-label="Więcej tagów"><Plus size={15} aria-hidden="true" />Tagi{tags.some((tag) => rankedTags.indexOf(tag) >= 2) && ' · ' + tags.filter((tag) => rankedTags.indexOf(tag) >= 2).length}</Popover.Trigger>
                <Popover.Portal><Popover.Positioner align="start" sideOffset={6} className="floating">
                  <Popover.Popup className="popover tag-popover">
                    {rankedTags.slice(2).map((tag) => <Toggle key={tag} pressed={tags.includes(tag)} onPressedChange={(pressed) => {
                      toggleTag(tag, pressed)
                      setTagsOpen(false)
                    }} className="chip">{tag}</Toggle>)}
                  </Popover.Popup>
                </Popover.Positioner></Popover.Portal>
              </Popover.Root>}
            </div>}
          </div>
          {pantry.open && <PantryPanel input={pantry.input} required={pantry.required} result={pantryResult} onChange={changePantry} />}
        </div>}
        {loading && <div className="library-grid" role="status" aria-label="Wczytywanie przepisów">
          {Array.from({ length: 5 }, (_, index) => <div className="recipe-card skeleton" key={index} aria-hidden="true"><div className="recipe-photo" /><div className="card-content"><div /><div /></div></div>)}
        </div>}
        {state.catalogue && (recipes.length === 0 ? <EmptyLibrary /> : visible.length === 0
          ? <StandIn icon={<SearchX size={25} />} title="Brak wyników"><p className="muted">Spróbuj innego hasła lub zmień filtry.</p><button className="button secondary" onClick={clear}>Wyczyść filtry</button></StandIn>
          : <ul className="library-grid" aria-label="Przepisy">{visible.map((recipe) => {
            const data = user(recipe)
            const match = matches.get(recipe)
            return <RecipeCard key={recipe.id} recipe={recipe} store={store} favorite={data.favorite} rating={data.rating}
              actions={match && <PantryDetails match={match} recipe={recipe} />} />
          })}</ul>)}
      </>}
    </main>
  </>
}

/** Several choices within one group, joined by "or". Closes after each change. */
function FilterPopover<T extends string>({ label, title, className, options, value, onChange }: {
  label: string; title: string; className: string
  options: readonly FilterOption<T>[]; value: T[]; onChange: (value: T[]) => void
}) {
  const [open, setOpen] = useState(false)
  if (!options.length) return null
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger className="chip" data-filter-active={value.length > 0 || undefined}>
      <span className="tabular-nums">{label}{value.length > 0 && ' · ' + value.length}</span>
      <ChevronDown size={15} aria-hidden="true" />
    </Popover.Trigger>
    <Popover.Portal><Popover.Positioner align="start" sideOffset={6} className="floating">
      <Popover.Popup className={cn('popover', className)} aria-label={title}>
        <ToggleGroup multiple orientation="vertical" value={value} onValueChange={(next) => {
          onChange(next)
          setOpen(false)
        }} aria-label={label} className="filter-options">
          {options.map((option) => <Toggle key={option.value} value={option.value} className="chip">
            {option.label} <span className="tabular-nums">{option.count}</span>
          </Toggle>)}
        </ToggleGroup>
      </Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>
}

function EmptyLibrary() {
  return <StandIn icon={<BookOpen size={25} />} title="Twoja biblioteka jest pusta">
    <p className="muted">Zapisz przepis z Cookidoo, aby mieć go pod ręką w kuchni.</p>
    <Dialog.Root>
      <Dialog.Trigger className="button primary">Jak zapisać pierwszy przepis</Dialog.Trigger>
      <Dialog.Portal><Dialog.Backdrop className="backdrop" /><Dialog.Popup className="dialog">
        <Dialog.Title className="dialog-title">Zapisz przepis z Cookidoo</Dialog.Title>
        <Dialog.Description className="muted">Otwórz przepis w Chrome lub Edge, kliknij ikonę rozszerzenia Przepisy i wybierz „Zapisz w przepisach”. Następnie zsynchronizuj bibliotekę.</Dialog.Description>
        <div className="dialog-actions"><Dialog.Close className="button secondary">Zamknij</Dialog.Close></div>
      </Dialog.Popup></Dialog.Portal>
    </Dialog.Root>
  </StandIn>
}
