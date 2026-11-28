import '@fontsource-variable/inter'
import '@fontsource-variable/fraunces'
import './style.css'
import { BookOpen } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { Library } from './library'
import { LibraryStore } from './library-store'
import { RecipePage } from './recipe-page'
import { readLocal } from './recipe-parts'
import { libraryHref, settingsHref, useRoute } from './router'
import { Settings, type Connection, type Theme } from './settings'
import { GitHubSource } from './source'
import { Header, StandIn } from './ui'

const Cooking = lazy(() => import('./cooking'))
const connectionKey = 'przepisy:connection'
const themeKey = 'przepisy:theme'

function libraryStore(connection: Connection | null) {
  if (connection) {
    const [owner, repo] = connection.repo.split('/')
    return new LibraryStore(Promise.resolve(new GitHubSource(connection.token, owner, repo)), 'github:' + connection.repo.toLowerCase())
  }
  if (import.meta.env.DEV) return new LibraryStore(import('./dev-source').then(({ DevSource }) => new DevSource()), 'fixtures')
  return null
}

function App() {
  const [connection, setConnection] = useState<Connection | null>(() => readLocal(connectionKey, null))
  const [theme, setTheme] = useState<Theme>(() => readLocal(themeKey, 'system'))
  const store = useMemo(() => libraryStore(connection), [connection])
  const route = useRoute()
  const routeKey = route.kind === 'cook' || route.kind === 'recipe' ? route.kind + route.id : route.kind

  useEffect(() => store?.watch(), [store])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    const tags = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
    tags.forEach((tag, index) => {
      tag.content = (theme === 'system' ? index === 1 : theme === 'dark') ? '#0c0a09' : '#fafaf9'
    })
  }, [theme])
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [routeKey])

  if (route.kind === 'settings' || !store) return <Settings connection={connection} theme={theme} store={store}
    onTheme={(value) => { localStorage.setItem(themeKey, JSON.stringify(value)); setTheme(value) }}
    onConnect={(next) => {
      if (next) localStorage.setItem(connectionKey, JSON.stringify(next))
      else localStorage.removeItem(connectionKey)
      setConnection(next)
      if (next) location.hash = libraryHref
    }} />
  if (route.kind === 'library') return <Library store={store} />
  return <RecipeRoute key={routeKey} route={route} store={store} />
}

function RecipeRoute({ route, store }: { route: Exclude<ReturnType<typeof useRoute>, { kind: 'settings' | 'library' }>; store: LibraryStore }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const recipe = route.kind !== 'missing' ? state.catalogue?.recipes.find(({ id }) => id === route.id) : undefined
  if (recipe && route.kind === 'cook') return <Suspense fallback={<main className="shell library-page"><RecipeLoading /></main>}>
    <Cooking recipe={recipe} store={store} index={route.step} />
  </Suspense>
  if (recipe) return <RecipePage recipe={recipe} store={store} />
  const loading = route.kind !== 'missing' && !state.catalogue && ['idle', 'syncing'].includes(state.status.kind)
  const auth = state.status.kind === 'authError'
  return <><Header /><main className="shell library-page">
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

