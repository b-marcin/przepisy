import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { ExternalLink, Monitor, Moon, RefreshCw, Sun } from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'
import type { LibraryStore } from './library-store'
import { GitHubSource } from './source'
import { Confirmation, Header } from './ui'

export type Theme = 'system' | 'light' | 'dark'
export interface Connection { token: string; repo: string }
export const defaultRepo = 'b-marcin/przepisy-data'

const themes = [
  { value: 'system', label: 'System', Icon: Monitor },
  { value: 'light', label: 'Jasny', Icon: Sun },
  { value: 'dark', label: 'Ciemny', Icon: Moon },
]

export function Settings({ connection, store, theme, onTheme, onConnect }: {
  connection: Connection | null; store: LibraryStore | null; theme: Theme
  onTheme: (theme: Theme) => void; onConnect: (connection: Connection | null) => void
}) {
  const [token, setToken] = useState(connection?.token ?? '')
  const [repo, setRepo] = useState(connection?.repo ?? defaultRepo)
  const [result, setResult] = useState<{ kind: 'idle' | 'working' | 'success' } | { kind: 'error'; message: string }>({ kind: 'idle' })
  async function connect(event: React.FormEvent) {
    event.preventDefault()
    const path = repo.trim()
    if (!/^[\w.-]+\/[\w.-]+$/.test(path)) {
      setResult({ kind: 'error', message: 'Wpisz repozytorium w formacie właściciel/nazwa.' })
      return
    }
    setResult({ kind: 'working' })
    try {
      const [owner, name] = path.split('/')
      const next = { token: token.trim(), repo: path }
      await new GitHubSource(next.token, owner, name).snapshot()
      onConnect(next)
      setResult({ kind: 'success' })
    } catch (error) {
      setResult({ kind: 'error', message: error instanceof TypeError ? 'Nie udało się połączyć z GitHubem.' :
        error instanceof Error ? error.message : 'Nie udało się sprawdzić połączenia.' })
    }
  }

  return <>
    <Header />
    <main className="shell settings-page">
      <div className="settings-heading"><h1>{store ? 'Ustawienia' : 'Połącz bibliotekę'}</h1></div>
      <section className="settings-panel">
        <h2>Połączenie z GitHubem</h2>
        <ol className="setup-steps">
          <li><a className="text-link" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">Utwórz token dostępu <ExternalLink size={14} aria-hidden="true" /></a></li>
          <li>Wybierz dostęp tylko do repozytorium <strong>przepisy-data</strong>.</li>
          <li>Ustaw uprawnienie <strong>Contents</strong> na <strong>Read and write</strong>.</li>
        </ol>
        <form className="connection-form" onSubmit={(event) => void connect(event)}>
          <label>Token dostępu<input type="password" name="token" autoComplete="off" spellCheck={false} value={token} onChange={(event) => setToken(event.target.value)} required /></label>
          <label>Repozytorium<input name="repo" autoComplete="off" autoCapitalize="none" spellCheck={false} value={repo} onChange={(event) => setRepo(event.target.value)} required /></label>
          <div className="connection-action">
            <button className="button primary" disabled={result.kind === 'working'}>{result.kind === 'working' ? 'Łączenie…' : 'Połącz'}</button>
            {result.kind === 'error' && <span role="alert">{result.message}</span>}
            {result.kind === 'success' && <span role="status" className="accent">Połączono</span>}
          </div>
        </form>
      </section>
      <section className="settings-panel">
        <h2>Wygląd</h2>
        <ToggleGroup value={[theme]} onValueChange={([value]) => {
          if (value === 'system' || value === 'light' || value === 'dark') onTheme(value)
        }} aria-label="Motyw" className="theme-options">
          {themes.map(({ value, label, Icon }) => <Toggle key={value} className="chip" value={value}><Icon size={17} aria-hidden="true" />{label}</Toggle>)}
        </ToggleGroup>
      </section>
      {store && <DeviceSettings store={store} connected={!!connection} disconnect={() => {
        onConnect(null)
        setToken('')
        setRepo(defaultRepo)
        setResult({ kind: 'idle' })
      }} />}
    </main>
  </>
}

function DeviceSettings({ store, connected, disconnect }: { store: LibraryStore; connected: boolean; disconnect: () => void }) {
  const { status } = useSyncExternalStore(store.subscribe, store.getState)
  const [maintenance, setMaintenance] = useState('')
  const [busy, setBusy] = useState(false)
  async function reset(disconnectDevice: boolean) {
    setBusy(true)
    setMaintenance('')
    try {
      await store.reset(!disconnectDevice)
      if (disconnectDevice) disconnect()
      else {
        setMaintenance('Pamięć podręczna została wyczyszczona.')
        void store.sync()
      }
    } catch {
      setMaintenance('Nie udało się wyczyścić pamięci podręcznej.')
    } finally {
      setBusy(false)
    }
  }
  return <section className="settings-panel">
    <h2>To urządzenie</h2>
    <div className="device-actions">
      <button className="button secondary" disabled={busy || status.kind === 'syncing'} onClick={() => { setMaintenance(''); void store.sync() }}>
        <RefreshCw size={16} aria-hidden="true" />{status.kind === 'syncing' ? 'Synchronizacja…' : 'Synchronizuj'}
      </button>
      <button className="button secondary" disabled={busy} onClick={() => void reset(false)}>Wyczyść pamięć podręczną</button>
      {connected && !busy && <Confirmation trigger="Odłącz to urządzenie" title="Odłączyć to urządzenie?"
        description="Token, pobrane przepisy i niewysłane zmiany zostaną usunięte z urządzenia." action="Odłącz" onConfirm={() => void reset(true)} />}
    </div>
    <p className="muted" role="status">
      {maintenance || (status.kind === 'synced' ? 'Ostatnia synchronizacja: ' + new Intl.DateTimeFormat('pl', { dateStyle: 'short', timeStyle: 'short' }).format(status.at)
        : status.kind === 'authError' ? 'GitHub odmówił dostępu. Sprawdź token i repozytorium.'
        : status.kind === 'offline' ? 'Brak połączenia z internetem.' : status.kind === 'error' ? status.message : '')}
    </p>
  </section>
}
