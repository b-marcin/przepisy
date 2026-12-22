import { Checkbox } from '@base-ui/react/checkbox'
import { Dialog } from '@base-ui/react/dialog'
import { ArrowLeft, Bookmark, Check, Heart, ListPlus, Pencil, Plus, Trash2, X } from 'lucide-react'
import { useState, useSyncExternalStore, type FormEvent } from 'react'
import type { ListId, Profile, ProfileId, Recipe, RecipeId } from '../../shared/recipe'
import { recipeCount } from './food'
import { ShoppingList } from './shopping-list'
import { RecipeCard } from './recipe-card'
import { canEdit, deviceProfile, listsFor, recipePhoto, userFor, viewingProfile, visibleProfiles } from './library-state'
import { type LibraryStore } from './library-store'
import { favoriteListId } from './profiles'
import { libraryHref, listHref, listsHref } from './router'
import { Confirmation, Header, RecipePhoto, StandIn } from './ui'

type State = ReturnType<LibraryStore['getState']>

function ListTitleForm({ initial = '', action, save }: {
  initial?: string; action: string; save: (title: string) => ReturnType<LibraryStore['saveList']>
}) {
  const [title, setTitle] = useState(initial)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      const result = await save(title)
      if (result.error) setError(result.error)
      else setTitle('')
    } finally {
      setBusy(false)
    }
  }
  return <form className="list-title-form" onSubmit={(event) => void submit(event)}>
    <label><span>Nazwa listy</span>
      <input autoFocus value={title} maxLength={40} placeholder="np. Ulubione ciasta" aria-invalid={!!error}
        onChange={(event) => { setTitle(event.target.value); setError('') }} />
    </label>
    <div className="list-title-feedback">
      {error && <p role="alert">{error}</p>}
      <span className="muted tabular-nums" aria-label={title.length + ' z 40 znaków'}>{title.length}/40</span>
    </div>
    <button className="button primary" disabled={busy || !title.trim()}>{action}</button>
  </form>
}

export function RecipeLists({ recipe, store }: { recipe: Recipe; store: LibraryStore }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const [creating, setCreating] = useState(false)
  const profile = viewingProfile(state)
  if (!profile) return null
  const lists = listsFor(state, profile.id)
  const containing = lists.filter(({ recipeIds }) => recipeIds.includes(recipe.id))
  const editable = canEdit(state)
  if (!editable && !containing.length) return null
  return <div className="recipe-lists">
    {editable && <Dialog.Root onOpenChange={(open) => { if (!open) setCreating(false) }}>
      <Dialog.Trigger className="button secondary"><ListPlus size={19} aria-hidden="true" /> Dodaj do listy</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="backdrop" />
        <Dialog.Popup className="dialog list-sheet">
          <div className="sheet-heading">
            <Dialog.Title>Dodaj do listy przepisów</Dialog.Title>
            <Dialog.Close className="button quiet icon-button" aria-label="Zamknij listy"><X size={21} /></Dialog.Close>
          </div>
          <div className="sheet-content">
            {lists.length ? <ul className="list-choices">
              {lists.map((list) => <li key={list.id}>
                <label>
                  <Checkbox.Root className="checkbox" checked={list.recipeIds.includes(recipe.id)}
                    onCheckedChange={(checked) => void store.setListRecipe(profile.id, list.id, recipe.id, checked)}>
                    <Checkbox.Indicator><Check size={15} strokeWidth={2.5} /></Checkbox.Indicator>
                  </Checkbox.Root>
                  <span>{list.title}</span>
                </label>
              </li>)}
            </ul> : <p className="muted list-empty-copy">Utwórz listę, aby zebrać przepisy w jednym miejscu.</p>}
            {creating ? <ListTitleForm action="Utwórz i dodaj" save={async (title) => {
              const result = await store.saveList(profile.id, { title, recipeIds: [recipe.id] })
              if (result.id) setCreating(false)
              return result
            }} /> : <button className="button quiet new-list" onClick={() => setCreating(true)}>
              <Plus size={19} aria-hidden="true" /> Nowa lista
            </button>}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>}
    {containing.length > 0 && <ul className="recipe-list-links" aria-label="Listy z tym przepisem">
      {containing.map(({ id, title }) => <li key={id}><a className="chip" href={listHref(profile.id, id)}><Bookmark size={15} aria-hidden="true" />{title}</a></li>)}
    </ul>}
  </div>
}

const recipeIndexes = new WeakMap<Recipe[], Map<RecipeId, Recipe>>()

function recipesFor(state: State, profile: ProfileId, ids?: RecipeId[]) {
  const recipes = state.catalogue?.recipes ?? []
  if (!ids) return recipes.filter(({ id }) => userFor(state, id, profile).favorite)
  let byId = recipeIndexes.get(recipes)
  if (!byId) {
    byId = new Map(recipes.map((recipe) => [recipe.id, recipe]))
    recipeIndexes.set(recipes, byId)
  }
  return ids.flatMap((id) => byId.get(id) ?? [])
}

function ListCover({ state, store, recipes, favorite }: { state: State; store: LibraryStore; recipes: Recipe[]; favorite: boolean }) {
  const photos = recipes.filter((recipe) => recipePhoto(state, recipe)).slice(0, 4)
  if (!photos.length) return <div className="list-cover list-cover-empty" aria-hidden="true">
    {favorite ? <Heart size={30} /> : <Bookmark size={30} />}
  </div>
  return <div className="list-cover list-collage" data-photos={photos.length} aria-hidden="true">
    {photos.map((recipe) => <RecipePhoto key={recipe.id} recipe={recipe} store={store} />)}
    {favorite && <span className="favorite-marker"><Heart size={16} fill="currentColor" /></span>}
  </div>
}

function ProfileLists({ state, store, profile }: { state: State; store: LibraryStore; profile: Profile }) {
  const lists = [
    { id: favoriteListId, title: 'Ulubione', recipes: recipesFor(state, profile.id) },
    ...listsFor(state, profile.id).map(({ id, title, recipeIds }) => ({ id, title, recipes: recipesFor(state, profile.id, recipeIds) })),
  ] as const
  return <ul className="list-grid">{lists.map(({ id, title, recipes }) => <li key={id}>
    <a className="list-card" href={listHref(profile.id, id)} onClick={() => store.view(profile.id)}>
      <ListCover state={state} store={store} recipes={recipes} favorite={id === favoriteListId} />
      <div className="list-card-copy"><h3>{title}</h3><p className="muted tabular-nums">{recipeCount(recipes.length)}</p></div>
    </a>
  </li>)}</ul>
}

export function ListsPage({ store }: { store: LibraryStore }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const active = viewingProfile(state)
  const own = deviceProfile(state)
  const otherProfiles = own?.id === active?.id && own?.role === 'admin'
    ? visibleProfiles(state).filter(({ id }) => id !== own.id) : []
  return <>
    <Header section="lists" store={store} />
    <main className="shell library-page lists-page">
      <div className="library-heading"><h1>Listy przepisów</h1></div>
      {active ? <>
        <ProfileLists state={state} store={store} profile={active} />
        {!listsFor(state).length && <div className="lists-empty">
          <Bookmark size={22} aria-hidden="true" />
          <div><h2>Brak własnych list</h2><p className="muted">{canEdit(state) ? 'Otwórz przepis i wybierz „Dodaj do listy”, aby utworzyć pierwszą listę.' : 'Ten profil nie ma jeszcze własnych list.'}</p></div>
          {canEdit(state) && <a href={libraryHref} className="button secondary">Przeglądaj przepisy</a>}
        </div>}
        {otherProfiles.map((profile) => <section className="other-lists" key={profile.id} aria-labelledby={`lists-${profile.id}`}>
          <h2 id={`lists-${profile.id}`}>Listy: {profile.name}</h2>
          <ProfileLists state={state} store={store} profile={profile} />
        </section>)}
      </> : <p className="muted" role="status">{state.status.kind === 'syncing' || state.status.kind === 'idle' ? 'Wczytywanie list…' : 'Listy są niedostępne.'}</p>}
    </main>
  </>
}

function RenameList({ title, save }: { title: string; save: (title: string) => ReturnType<LibraryStore['saveList']> }) {
  const [open, setOpen] = useState(false)
  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger className="button secondary"><Pencil size={17} aria-hidden="true" /> Zmień nazwę</Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Backdrop className="backdrop" />
      <Dialog.Popup className="dialog">
        <div className="sheet-heading"><Dialog.Title>Zmień nazwę listy</Dialog.Title>
          <Dialog.Close className="button quiet icon-button" aria-label="Zamknij zmianę nazwy"><X size={21} /></Dialog.Close>
        </div>
        <ListTitleForm initial={title} action="Zapisz nazwę" save={async (value) => {
          const result = await save(value)
          if (!result.error) setOpen(false)
          return result
        }} />
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}

export function ListPage({ store, profileId, id }: { store: LibraryStore; profileId: ProfileId; id: ListId | typeof favoriteListId }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const owner = visibleProfiles(state).find((profile) => profile.id === profileId)
  const list = owner && listsFor(state, profileId).find((entry) => entry.id === id)
  const favorite = id === favoriteListId
  const title = owner ? favorite ? 'Ulubione' : list?.title : undefined
  const recipes = title ? recipesFor(state, profileId, list?.recipeIds) : []
  const editable = canEdit(state, profileId)
  return <>
    <Header section="lists" store={store} listDetail owner={owner?.id !== state.deviceId ? owner : undefined} />
    <main className="shell library-page lists-page">
      <a className="button quiet back list-back" href={listsHref}><ArrowLeft size={18} aria-hidden="true" /> Wszystkie listy</a>
      {title ? <>
        <div className="list-detail-heading library-heading">
          <div><h1>{title}</h1><p className="muted tabular-nums">{recipeCount(recipes.length)}{!editable && owner ? ' · ' + owner.name : ''}</p></div>
          {editable && recipes.length > 0 && <ShoppingList title={title} recipes={recipes}
            missing={(list?.recipeIds.length ?? recipes.length) - recipes.length} />}
          {editable && list && <div className="list-actions">
            <RenameList title={title} save={(value) => store.saveList(profileId, { id: list.id, title: value })} />
            <Confirmation trigger={<><Trash2 size={17} aria-hidden="true" /> Usuń listę</>}
              title="Usunąć listę?" description={'Lista „' + title + '” zostanie usunięta. Przepisy pozostaną w bibliotece.'}
              action="Usuń listę" onConfirm={() => { void store.deleteList(profileId, list.id).then(saved => { if (saved) location.hash = listsHref }) }} />
          </div>}
        </div>
        {recipes.length ? <ul className="library-grid" aria-label="Przepisy na liście">
          {recipes.map((recipe) => {
            const user = userFor(state, recipe.id, profileId)
            const remove = () => list ? store.setListRecipe(profileId, list.id, recipe.id, false) : store.edit(recipe.id, { favorite: false })
            return <RecipeCard key={recipe.id} recipe={recipe} favorite={user.favorite} rating={user.rating}
              store={store} onOpen={() => store.view(profileId)}
              actions={editable && <button className="button quiet remove-recipe" aria-label={'Usuń z listy: ' + recipe.title}
                onClick={() => void remove()}><X size={17} aria-hidden="true" /> Usuń z listy</button>} />
          })}
        </ul> : <StandIn title="Ta lista jest pusta" icon={favorite ? <Heart size={24} /> : <Bookmark size={24} />}>
          {editable && <><p className="muted">{favorite ? 'Dotknij serca przy przepisie, aby dodać go do ulubionych.' : 'Dodaj przepisy do tej listy ze strony przepisu.'}</p>
            <a href={libraryHref} className="button secondary">Przeglądaj przepisy</a></>}
        </StandIn>}
      </> : !state.catalogue && (state.status.kind === 'syncing' || state.status.kind === 'idle')
        ? <p className="muted" role="status">Wczytywanie listy…</p>
        : <StandIn title="Lista jest niedostępna" icon={<Bookmark size={24} />} />}
    </main>
  </>
}
