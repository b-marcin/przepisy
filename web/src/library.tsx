import { Dialog } from '@base-ui/react/dialog'
import { Menu } from '@base-ui/react/menu'
import { Popover } from '@base-ui/react/popover'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { ArrowDownWideNarrow, BookOpen, Check, ChevronDown, Clock3, Heart, KeyRound, LoaderCircle, Plus, Search, SearchX, Users, X } from 'lucide-react'
import { memo, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Recipe, UserData } from '../../shared/recipe'
import { categories } from '../../shared/categories'
import { categoryNames } from './categories'
import { difficultyLevel, minutesLabel, recipeCount, recipeSearch, reviewCount, type DifficultyLevel } from './food'
import { LibraryStore, userFor, viewingProfile, type SyncStatus } from './library-store'
import { recipeHref, settingsHref } from './router'
import { cn, CookidooRating, Header, RecipePhoto, StandIn } from './ui'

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

const sorters = {
  recent: { label: 'Ostatnio dodane', compare: (a, b) => b.source.capturedAt.localeCompare(a.source.capturedAt) },
  title: { label: 'Alfabetycznie', compare: (a, b) => a.title.localeCompare(b.title, 'pl') },
  cooked: { label: 'Najczęściej gotowane', compare: (a, b, user) => (user(b)?.cookedOn.length ?? 0) - (user(a)?.cookedOn.length ?? 0) },
  fastest: { label: 'Najkrótszy czas', compare: (a, b) => (a.times.totalMin ?? Infinity) - (b.times.totalMin ?? Infinity) },
  cookidoo: { label: 'Ocena Cookidoo', compare: (a, b) => {
    if (!a.rating || !b.rating) return Number(Boolean(b.rating)) - Number(Boolean(a.rating))
    return b.rating.value - a.rating.value || (reviewCount(b.rating.count) ?? -1) - (reviewCount(a.rating.count) ?? -1)
  } },
} satisfies Record<string, { label: string; compare: (a: Recipe, b: Recipe, user: (recipe: Recipe) => UserData | undefined) => number }>

const buckets = [
  { value: '30', label: 'Do 30 min', match: (time: number) => time <= 30 },
  { value: '60', label: 'Do 60 min', match: (time: number) => time <= 60 },
  { value: 'long', label: 'Dłużej', description: 'Powyżej 60 min', match: (time: number) => time > 60 },
]

const difficulties = [
  { level: 'easy', label: 'Łatwe' },
  { level: 'medium', label: 'Średnie' },
  { level: 'advanced', label: 'Zaawansowane' },
] satisfies { level: DifficultyLevel; label: string }[]

export const RecipeCard = memo(function RecipeCard({ recipe, store, favorite, rating, actions, onOpen }: {
  recipe: Recipe; store: LibraryStore; favorite?: boolean; rating?: UserData['rating']; actions?: ReactNode; onOpen?: () => void
}) {
  return <li className={cn("min-w-0", actions && "recipe-with-action")}>
    <a className="recipe-card" href={recipeHref(recipe.id)} lang={recipe.lang} onClick={onOpen}>
      <RecipePhoto recipe={recipe} store={store} />
      {favorite && <span className="favorite-marker" aria-label="Ulubiony" lang="pl"><Heart size={16} fill="currentColor" aria-hidden="true" /></span>}
      <div className="card-content">
        <h2 className="recipe-title card-title">{recipe.title}</h2>
        <div className="card-meta tabular-nums">
          {recipe.times.totalMin !== null && <span className="card-time" lang="pl"><Clock3 size={14} aria-hidden="true" />{minutesLabel(recipe.times.totalMin)}</span>}
          {recipe.servings && <span><Users size={14} aria-hidden="true" />{recipe.servings.amount} {recipe.servings.unit}</span>}
          {(recipe.rating || rating) && <div className="card-ratings">
            {recipe.rating && <CookidooRating rating={recipe.rating} />}
            {rating && <span className="your-rating" role="img" aria-label={'Twoja ocena ' + rating + ' z 5'} lang="pl">Twoja {rating}</span>}
          </div>}
        </div>
      </div>
    </a>
    {actions}
  </li>
})

const noRecipes: Recipe[] = []

type LibraryView = {
  query: string
  favorite: boolean
  time: string[]
  difficulty: DifficultyLevel[]
  category: string[]
  tags: string[]
  sort: keyof typeof sorters
}

const emptyFilters = { query: '', favorite: false, time: [], difficulty: [], category: [], tags: [] }
let view: LibraryView = { ...emptyFilters, sort: 'recent' }
const viewListeners = new Set<() => void>()
const getView = () => view

function subscribeView(listener: () => void) {
  viewListeners.add(listener)
  return () => { viewListeners.delete(listener) }
}

function updateView(change: Partial<LibraryView>) {
  view = { ...view, ...change }
  viewListeners.forEach((listener) => listener())
}

export function filterLibraryByCategory(id: string) {
  updateView({ ...emptyFilters, category: [id] })
}

function isSort(value: unknown): value is LibraryView['sort'] {
  return typeof value === 'string' && Object.hasOwn(sorters, value)
}

export function Library({ store, welcome }: { store: LibraryStore; welcome?: ReactNode }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const { query, favorite, time, difficulty: selectedDifficulty, category: selectedCategory, tags, sort } = useSyncExternalStore(subscribeView, getView)
  const [difficultyOpen, setDifficultyOpen] = useState(false)
  const [categoryOpen, setCategoryOpen] = useState(false)
  const [tagsOpen, setTagsOpen] = useState(false)
  const recipes = state.catalogue?.recipes ?? noRecipes
  const difficultyCounts = useMemo(() => {
    const counts = { easy: 0, medium: 0, advanced: 0 }
    for (const recipe of recipes) {
      const level = difficultyLevel(recipe.difficulty)
      if (level) counts[level]++
    }
    return counts
  }, [recipes])
  const hasCatalogue = !!state.catalogue
  const categoryLookup = state.catalogue?.categories
  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const recipe of recipes) {
      for (const id of categoryLookup?.get(recipe.id) ?? []) counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    return counts
  }, [recipes, categoryLookup])
  const category = useMemo(() => hasCatalogue
    ? selectedCategory.filter((id) => categoryCounts.has(id)) : selectedCategory,
  [hasCatalogue, selectedCategory, categoryCounts])
  const difficulty = useMemo(() => hasCatalogue
    ? selectedDifficulty.filter((level) => difficultyCounts[level] > 0) : selectedDifficulty,
  [hasCatalogue, selectedDifficulty, difficultyCounts])
  useEffect(() => {
    if (difficulty.length !== selectedDifficulty.length) updateView({ difficulty })
  }, [difficulty, selectedDifficulty])
  useEffect(() => {
    if (category.length !== selectedCategory.length) updateView({ category })
  }, [category, selectedCategory])
  const rankedTags = useMemo(() => {
    const counts = new Map<string, number>()
    for (const { tags: recipeTags } of recipes) for (const tag of new Set(recipeTags)) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    return [...counts.keys()].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || a.localeCompare(b, 'pl'))
  }, [recipes])
  const bucket = buckets.find(({ value }) => time.includes(value))
  const profile = viewingProfile(state)?.id
  const user = useMemo(() => (recipe: Recipe) => userFor(state, recipe.id, profile),
    [profile, state.catalogue?.users, state.outbox])
  const visible = useMemo(() => {
    const matches = recipeSearch(query)
    return recipes.filter((recipe) => {
      const ids = categoryLookup?.get(recipe.id)
      if ((category.length && !ids?.some((id) => category.includes(id))) ||
        (favorite && !user(recipe)?.favorite) ||
        (bucket && (recipe.times.totalMin === null || !bucket.match(recipe.times.totalMin))) ||
        !tags.every((tag) => recipe.tags.includes(tag))) return false
      if (!matches(recipe, query && ids ? ids.map((id) => categoryNames.get(id) ?? '') : [])) return false
      if (!difficulty.length) return true
      const level = difficultyLevel(recipe.difficulty)
      return level !== null && difficulty.includes(level)
    }).sort((a, b) => sorters[sort].compare(a, b, user))
  }, [recipes, query, favorite, bucket, tags, difficulty, category, categoryLookup, sort, user])

  const loading = !state.catalogue && ['idle', 'syncing'].includes(state.status.kind)
  const status = state.status.kind
  const auth = status === 'authError'
  const warning = auth || status === 'error'
  const label = syncLabel(state.status)
  const syncName = warning ? label + '. Otwórz ustawienia'
    : status === 'synced' || status === 'offline' || status === 'pending' ? label + '. Synchronizuj' : label
  const clear = () => updateView(emptyFilters)
  const toggleTag = (tag: string, pressed: boolean) => updateView({
    tags: pressed ? [...new Set([...view.tags, tag])] : view.tags.filter((selected) => selected !== tag),
  })

  return <>
    <Header library store={store} />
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
            {categoryCounts.size > 0 && <Popover.Root open={categoryOpen} onOpenChange={setCategoryOpen}>
              <Popover.Trigger className="chip" data-filter-active={category.length > 0 || undefined}>
                <span className="tabular-nums">Kategoria{category.length > 0 && ' · ' + category.length}</span>
                <ChevronDown size={15} aria-hidden="true" />
              </Popover.Trigger>
              <Popover.Portal><Popover.Positioner align="start" sideOffset={6} className="floating">
                <Popover.Popup className="popover category-popover" aria-label="Filtr kategorii">
                  <ToggleGroup multiple orientation="vertical" value={category} onValueChange={(value) => {
                    updateView({ category: value })
                    setCategoryOpen(false)
                  }} aria-label="Kategoria" className="filter-options">
                    {categories.filter(({ id }) => categoryCounts.has(id)).map(({ id, name }) => (
                      <Toggle key={id} value={id} className="chip">
                        {name} <span className="tabular-nums">{categoryCounts.get(id)}</span>
                      </Toggle>
                    ))}
                  </ToggleGroup>
                </Popover.Popup>
              </Popover.Positioner></Popover.Portal>
            </Popover.Root>}
            {Object.values(difficultyCounts).some(Boolean) && <Popover.Root open={difficultyOpen} onOpenChange={setDifficultyOpen}>
              <Popover.Trigger className="chip" data-filter-active={difficulty.length > 0 || undefined}>
                <span className="tabular-nums">Trudność{difficulty.length > 0 && ' · ' + difficulty.length}</span>
                <ChevronDown size={15} aria-hidden="true" />
              </Popover.Trigger>
              <Popover.Portal><Popover.Positioner align="start" sideOffset={6} className="floating">
                <Popover.Popup className="popover difficulty-popover" aria-label="Filtr trudności">
                  <ToggleGroup multiple orientation="vertical" value={difficulty} onValueChange={(value) => {
                    updateView({ difficulty: value })
                    setDifficultyOpen(false)
                  }} aria-label="Trudność" className="filter-options">
                    {difficulties.filter(({ level }) => difficultyCounts[level] > 0).map(({ level, label }) => (
                      <Toggle key={level} value={level} className="chip">
                        {label} <span className="tabular-nums">{difficultyCounts[level]}</span>
                      </Toggle>
                    ))}
                  </ToggleGroup>
                </Popover.Popup>
              </Popover.Positioner></Popover.Portal>
            </Popover.Root>}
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
        </div>}
        {loading && <div className="library-grid" role="status" aria-label="Wczytywanie przepisów">
          {Array.from({ length: 5 }, (_, index) => <div className="recipe-card skeleton" key={index} aria-hidden="true"><div className="recipe-photo" /><div className="card-content"><div /><div /></div></div>)}
        </div>}
        {state.catalogue && (recipes.length === 0 ? <EmptyLibrary /> : visible.length === 0
          ? <StandIn icon={<SearchX size={25} />} title="Brak wyników"><p className="muted">Spróbuj innego hasła lub zmień filtry.</p><button className="button secondary" onClick={clear}>Wyczyść filtry</button></StandIn>
          : <ul className="library-grid" aria-label="Przepisy">{visible.map((recipe) => {
            const data = user(recipe)
            return <RecipeCard key={recipe.id} recipe={recipe} store={store} favorite={data.favorite} rating={data.rating} />
          })}</ul>)}
      </>}
    </main>
  </>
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
