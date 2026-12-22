import '@fontsource-variable/inter'
import '@fontsource-variable/fraunces'
import './style.css'
import { BookOpen } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { Library } from './library'
import { readDevice, sameDevice, saveDevice, subscribeDevice, withDeviceLock, type Connection, type Device } from './device'
import { InvitePage, InviteWelcome, showsHomeScreenHint } from './invite-page'
import { deviceProfile, listsFor } from './library-state'
import { LibraryStore } from './library-store'
import { RecipePage } from './recipe-page'
import { readLocal, writeLocal } from './local'
import { libraryHref, listRouteHref, routeKey, settingsHref, leaveInvite, useRoute, useRouteScroll, type ListRoute } from './router'
import { ListsPage, ListPage } from './lists'
import { favoriteListId } from './profiles'
import { isTheme, Settings, type Theme } from './settings'
import { GitHubSource } from './source'
import { Header, StandIn } from './ui'

const Cooking = lazy(() => import('./cooking'))
const themeKey = 'przepisy:theme'

function librarySource(connection: Connection | null) {
  if (connection) {
    return { source: Promise.resolve(new GitHubSource(connection)), key: 'github:' + connection.repo.toLowerCase() }
  }
  if (import.meta.env.DEV) return { source: import('./dev-source').then(({ DevSource }) => new DevSource()), key: 'fixtures' }
  return null
}

const noSubscription = () => () => {}
const noState = () => null

function App() {
  const [welcome, setWelcome] = useState<{ name: string; homeScreenHint: boolean } | null>(null)
  const [device, setDevice] = useState(readDevice)
  const { connection, profile } = device
  useEffect(() => {
    function refresh() {
      const current = readDevice()
      setDevice((previous) => sameDevice(previous, current) ? previous : current)
      setWelcome(null)
    }
    const unsubscribe = subscribeDevice(refresh)
    refresh()
    return unsubscribe
  }, [])
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = readLocal(themeKey)
    return isTheme(saved) ? saved : 'system'
  })
  const library = useMemo(() => librarySource(connection), [connection])
  const store = useMemo(() => library && new LibraryStore(library.source, library.key + ':profiles:' + (profile ?? ''),
    undefined, profile), [library, profile])
  const state = useSyncExternalStore(store?.subscribe ?? noSubscription, store?.getState ?? noState)
  const { route, origin } = useRoute()
  const key = routeKey(route)
  const needsSetup = !store || (state?.catalogue && !deviceProfile(state))
  const configured = !!connection && !!profile
  useRouteScroll(route, !!state?.catalogue && !needsSetup && (route.kind !== 'library' || state.status.kind !== 'authError'))

  function applyDevice(next: Device) {
    saveDevice(next)
    setDevice(next)
    setWelcome(null)
  }

  const watchingStore = route.kind !== 'invite' || configured ? store : null
  useEffect(() => watchingStore?.watch(), [watchingStore])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    const tags = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
    tags.forEach((tag, index) => {
      tag.content = (theme === 'system' ? index === 1 : theme === 'dark') ? '#0c0a09' : '#fafaf9'
    })
  }, [theme])
  if (route.kind === 'invite') return <InvitePage key={route.id} invite={route.invite} configured={configured}
    profileName={state?.catalogue?.profiles?.find(({ id }) => id === profile)?.name}
    onExit={() => leaveInvite(connection ? libraryHref : settingsHref)}
    onAccept={({ repo, token }, member, signal) => withDeviceLock(() => {
      const current = readDevice()
      if (current.connection && current.profile) {
        setDevice(current)
        return
      }
      applyDevice({ connection: { repo, token }, profile: member.id })
      setWelcome({ name: member.name, homeScreenHint: showsHomeScreenHint() })
      leaveInvite(libraryHref)
    }, signal)} />
  if (route.kind === 'settings' || !store || needsSetup) return <Settings connection={connection} theme={theme} store={store}
    onProfile={(id) => withDeviceLock(() => {
      const current = readDevice()
      if (!sameDevice(current, device)) {
        setDevice(current)
        return
      }
      applyDevice({ connection, profile: id })
      location.hash = libraryHref
    })}
    onTheme={(value) => { writeLocal(themeKey, value); setTheme(value) }}
    onConnect={(next) => withDeviceLock(() => {
      applyDevice({ connection: next, profile: null })
      if (next) location.hash = settingsHref
    })} />
  if (route.kind === 'library') return <Library store={store}
    welcome={welcome && <InviteWelcome {...welcome} onDismiss={() => setWelcome(null)} />} />
  if (route.kind === 'lists') return <ListsPage store={store} />
  if (route.kind === 'list') return <ListPage key={key} store={store} profileId={route.profile} id={route.id} />
  return <RecipeRoute key={key + ':' + (profile ?? '')} route={route} store={store} origin={origin} />
}

function RecipeRoute({ route, store, origin }: {
  route: Exclude<ReturnType<typeof useRoute>['route'], { kind: 'settings' | 'invite' } | ListRoute>; store: LibraryStore; origin: ListRoute | null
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
  return <><Header section="recipe" store={store} back={back} /><main className="shell library-page">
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
