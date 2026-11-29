import '@fontsource-variable/inter'
import '@fontsource-variable/fraunces'
import './style.css'
import { BookOpen } from 'lucide-react'
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { Library } from './library'
import type { ProfileId } from '../../shared/recipe'
import { decodeInvite } from './invite'
import { InvitePage, InviteWelcome, showsHomeScreenHint, type InviteRequest } from './invite-page'
import { deviceProfile, LibraryStore, listsFor } from './library-store'
import { RecipePage } from './recipe-page'
import { readLocal } from './recipe-parts'
import { libraryHref, listRouteHref, routeKey, settingsHref, subscribeToInviteRoute, takeInviteRoute, useRoute, useRouteScroll, type ListRoute } from './router'
import { ListsPage, ListPage } from './lists'
import { favoriteListId, isProfileId } from './profiles'
import { Settings, type Connection, type Theme } from './settings'
import { GitHubSource } from './source'
import { Header, StandIn } from './ui'

const Cooking = lazy(() => import('./cooking'))
const connectionKey = 'przepisy:connection'
const profileKey = 'przepisy:device-profile'
const themeKey = 'przepisy:theme'

function librarySource(connection: Connection | null) {
  if (connection) {
    const [owner, repo] = connection.repo.split('/')
    return { source: Promise.resolve(new GitHubSource(connection.token, owner, repo)), key: 'github:' + connection.repo.toLowerCase() }
  }
  if (import.meta.env.DEV) return { source: import('./dev-source').then(({ DevSource }) => new DevSource()), key: 'fixtures' }
  return null
}

const noSubscription = () => () => {}
const noState = () => null

function App() {
  const [invite, setInvite] = useState<InviteRequest | null>(() => {
    const route = takeInviteRoute()
    return route && { invite: decodeInvite(route.payload) }
  })
  const [inviteRevision, setInviteRevision] = useState(0)
  const [welcome, setWelcome] = useState<{ name: string; homeScreenHint: boolean } | null>(null)
  const [connection, setConnection] = useState<Connection | null>(() => readLocal(connectionKey, null))
  const [profile, setProfile] = useState<ProfileId | null>(() => {
    const value = readLocal<unknown>(profileKey, null)
    return isProfileId(value) ? value : null
  })
  const [theme, setTheme] = useState<Theme>(() => readLocal(themeKey, 'system'))
  const library = useMemo(() => librarySource(connection), [connection])
  const store = useMemo(() => library && new LibraryStore(library.source, library.key + ':profiles:' + (profile ?? ''),
    undefined, profile), [library, profile])
  const state = useSyncExternalStore(store?.subscribe ?? noSubscription, store?.getState ?? noState)
  const { route, origin } = useRoute()
  const key = routeKey(route)
  const needsSetup = !store || (state?.catalogue && !deviceProfile(state))
  const configured = !!connection && !!profile
  useRouteScroll(route, !invite && !!state?.catalogue && !needsSetup && (route.kind !== 'library' || state.status.kind !== 'authError'))

  function pick(id: ProfileId | null) {
    if (id) localStorage.setItem(profileKey, JSON.stringify(id))
    else localStorage.removeItem(profileKey)
    setProfile(id)
  }

  function connect(next: Connection | null, newProfile: ProfileId | null = null) {
    if (next) localStorage.setItem(connectionKey, JSON.stringify(next))
    else localStorage.removeItem(connectionKey)
    pick(newProfile)
    setConnection(next)
    setWelcome(null)
  }

  useLayoutEffect(() => subscribeToInviteRoute((route) => {
    if (route) setInviteRevision((revision) => revision + 1)
    setInvite(route && { invite: decodeInvite(route.payload) })
  }), [])

  const watchingStore = !invite || configured ? store : null
  useEffect(() => watchingStore?.watch(), [watchingStore])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    const tags = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
    tags.forEach((tag, index) => {
      tag.content = (theme === 'system' ? index === 1 : theme === 'dark') ? '#0c0a09' : '#fafaf9'
    })
  }, [theme])
  if (invite) return <InvitePage key={inviteRevision} request={invite} configured={configured}
    profileName={state?.catalogue?.profiles?.find(({ id }) => id === profile)?.name}
    onExit={() => { setInvite(null); location.hash = connection ? libraryHref : settingsHref }}
    onAccept={({ repo, token }, member) => {
      connect({ repo, token }, member.id)
      setWelcome({ name: member.name, homeScreenHint: showsHomeScreenHint() })
      setInvite(null)
      location.hash = libraryHref
    }} />
  if (route.kind === 'settings' || !store || needsSetup) return <Settings connection={connection} theme={theme} store={store}
    onInvite={setInvite}
    onProfile={(id) => { store?.view(null); pick(id); location.hash = libraryHref }}
    onTheme={(value) => { localStorage.setItem(themeKey, JSON.stringify(value)); setTheme(value) }}
    onConnect={(next) => {
      connect(next)
      if (next) location.hash = settingsHref
    }} />
  if (route.kind === 'library') return <Library store={store}
    welcome={welcome && <InviteWelcome {...welcome} onDismiss={() => setWelcome(null)} />} />
  if (route.kind === 'lists') return <ListsPage store={store} />
  if (route.kind === 'list') return <ListPage key={key} store={store} profileId={route.profile} id={route.id} />
  return <RecipeRoute key={key + ':' + (profile ?? '')} route={route} store={store} origin={origin} />
}

function RecipeRoute({ route, store, origin }: {
  route: Exclude<ReturnType<typeof useRoute>['route'], { kind: 'settings' } | ListRoute>; store: LibraryStore; origin: ListRoute | null
}) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const href = origin && listRouteHref(origin)
  const label = origin?.kind === 'library' ? 'Biblioteka'
    : origin?.kind === 'list' ? (origin.id === favoriteListId ? 'Ulubione'
      : listsFor(state, origin.profile).find(({ id }) => id === origin.id)?.title) ?? 'Listy' : 'Listy'
  const back = href ? { href, label } : undefined
  const recipe = route.kind !== 'missing' ? state.catalogue?.recipes.find(({ id }) => id === route.id) : undefined
  if (recipe && route.kind === 'cook') return <Suspense fallback={<main className="shell library-page"><RecipeLoading /></main>}>
    <Cooking recipe={recipe} store={store} index={route.step} />
  </Suspense>
  if (recipe) return <RecipePage recipe={recipe} store={store} back={back} />
  const loading = route.kind !== 'missing' && !state.catalogue && ['idle', 'syncing'].includes(state.status.kind)
  const auth = state.status.kind === 'authError'
  return <><Header store={store} back={back} /><main className="shell library-page">
    {loading ? <RecipeLoading />
      : <StandIn title={auth ? 'Brak dostępu do przepisu' : state.status.kind === 'offline' ? 'Przepis jest niedostępny offline' : 'Nie znaleziono przepisu'} icon={<BookOpen size={25} />}>
        <a href={auth ? settingsHref : libraryHref} className="button secondary">{auth ? 'Otwórz ustawienia' : 'Wróć do biblioteki'}</a>
      </StandIn>}
  </main></>
}

function RecipeLoading() {
  return <div className="recipe-route-skeleton skeleton" role="status" aria-label="Wczytywanie przepisu"><div /><div /></div>
}

const root = document.getElementById('root')
if (root) createRoot(root).render(<App />)
