import { Dialog } from '@base-ui/react/dialog'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { Check, ExternalLink, Monitor, Moon, RefreshCw, Sun } from 'lucide-react'
import { useId, useRef, useState, useSyncExternalStore } from 'react'
import type { Profile, ProfileId } from '../../shared/recipe'
import { deviceProfile, type LibraryStore } from './library-store'
import { GitHubSource } from './source'
import { Avatar, Confirmation, Header } from './ui'

export type Theme = 'system' | 'light' | 'dark'
export interface Connection { token: string; repo: string }
export const defaultRepo = 'b-marcin/przepisy-data'

const themes = [
  { value: 'system', label: 'System', Icon: Monitor },
  { value: 'light', label: 'Jasny', Icon: Sun },
  { value: 'dark', label: 'Ciemny', Icon: Moon },
]

export function Settings({ connection, store, theme, onTheme, onConnect, onProfile }: {
  connection: Connection | null; store: LibraryStore | null; theme: Theme
  onTheme: (theme: Theme) => void; onConnect: (connection: Connection | null) => void; onProfile: (id: ProfileId) => void
}) {
  const [editing, setEditing] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)

  return <>
    {store ? <SettingsHeader store={store} /> : <Header tab="settings" />}
    <main className="shell settings-page">
      <div className="settings-heading"><h1>{store ? 'Ustawienia' : 'Połącz bibliotekę'}</h1></div>
      {store && <ProfilePicker store={store} connection={connection} onProfile={onProfile} />}
      <section className="settings-panel">
        <h2>Połączenie z GitHubem</h2>
        {!connection && <ol className="setup-steps">
          <li><a className="text-link" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">Utwórz token dostępu <ExternalLink size={14} aria-hidden="true" /></a></li>
          <li>Wybierz dostęp tylko do repozytorium <strong>przepisy-data</strong>.</li>
          <li>Ustaw uprawnienie <strong>Contents</strong> na <strong>Read and write</strong>.</li>
        </ol>}
        {connection && <div className="settings-row connected-row">
          <p className="muted" role="status"><Check size={18} aria-hidden="true" /> <span>Połączono z <strong>{connection.repo}</strong></span></p>
          {!editing && <button className="button quiet" disabled={disconnecting} onClick={() => setEditing(true)}>Zmień token</button>}
        </div>}
        {(!connection || editing) && <ConnectionForm key={connection ? 'replace' : 'setup'} connection={connection} connecting={connecting} disabled={disconnecting}
          onConnecting={setConnecting} onCancel={() => setEditing(false)} onConnect={(next) => {
            onConnect(next)
            setEditing(false)
          }} />}
      </section>
      <section className="settings-panel">
        <h2>Wygląd</h2>
        <ToggleGroup value={[theme]} onValueChange={([value]) => {
          if (value === 'system' || value === 'light' || value === 'dark') onTheme(value)
        }} aria-label="Motyw" className="theme-options">
          {themes.map(({ value, label, Icon }) => <Toggle key={value} className="chip" value={value}><Icon size={17} aria-hidden="true" />{label}</Toggle>)}
        </ToggleGroup>
      </section>
      {store && <DeviceSettings store={store} connected={!!connection} connecting={connecting} onDisconnecting={setDisconnecting} disconnect={() => {
        onConnect(null)
        setEditing(false)
      }} />}
    </main>
  </>
}

function ConnectionForm({ connection, connecting, disabled, onConnecting, onCancel, onConnect }: {
  connection: Connection | null; connecting: boolean; disabled: boolean; onConnecting: (value: boolean) => void
  onCancel: () => void; onConnect: (connection: Connection) => void
}) {
  const [error, setError] = useState('')
  async function connect(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (connecting || disabled) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const token = String(fields.get('token') ?? '').trim()
    const repo = String(fields.get('repo') ?? '').trim()
    if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
      setError(!token ? 'Wpisz token dostępu.' : 'Wpisz repozytorium w formacie właściciel/nazwa.')
      return
    }
    setError('')
    onConnecting(true)
    try {
      const [owner, name] = repo.split('/')
      await new GitHubSource(token, owner, name).snapshot()
      if (!form.isConnected) return
      form.reset()
      onConnect({ token, repo })
    } catch (error) {
      setError(error instanceof TypeError ? 'Nie udało się połączyć z GitHubem.' :
        error instanceof Error ? error.message : 'Nie udało się sprawdzić połączenia.')
    } finally {
      onConnecting(false)
    }
  }

  return <form className="connection-form" onSubmit={(event) => void connect(event)}>
    <label>Token dostępu<input type="password" name="token" autoComplete="off" spellCheck={false} autoFocus={!!connection} required /></label>
    <label>Repozytorium<input name="repo" autoComplete="off" autoCapitalize="none" spellCheck={false}
      defaultValue={connection?.repo ?? defaultRepo} required /></label>
    <div className="connection-action">
      <button className="button primary" disabled={connecting || disabled}>{connecting ? 'Łączenie…' : 'Połącz'}</button>
      {connection && <button type="button" className="button quiet" disabled={connecting} onClick={onCancel}>Anuluj</button>}
      {error && <span role="alert">{error}</span>}
    </div>
  </form>
}

function SettingsHeader({ store }: { store: LibraryStore }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  return <Header tab="settings" store={deviceProfile(state) ? store : undefined} />
}

function ProfileIdentity({ profile }: { profile: Profile }) {
  return <>
    <Avatar name={profile.name} />
    <span className="profile-option-copy"><strong>{profile.name}</strong><small className="muted">{profile.role === 'admin' ? 'Administrator' : 'Użytkownik'}</small></span>
  </>
}

function ProfilePicker({ store, connection, onProfile }: {
  store: LibraryStore; connection: Connection | null; onProfile: (id: ProfileId) => void
}) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const [unlockedStore, setUnlockedStore] = useState<LibraryStore | null>(null)
  const unlocked = unlockedStore === store
  const own = deviceProfile(state)
  const profiles = state.catalogue?.profiles
  if (!state.catalogue && state.status.kind === 'authError') return null
  if (profiles && state.deviceId && !unlocked) return <section className="settings-panel">
    <h2>Profil urządzenia</h2>
    <div className="settings-row device-profile-row">
      {own ? <ProfileIdentity profile={own} /> : <p className="profile-option-copy muted">Profil jest niedostępny.</p>}
      {connection && <ProfileUnlock token={connection.token} onUnlock={() => setUnlockedStore(store)} />}
    </div>
  </section>
  return <section className="settings-panel">
    <h2>Kto używa tego urządzenia?</h2>
    {profiles ? <ul className="profile-options">{profiles.map((profile, index) => <li key={profile.id}>
      <button type="button" className="profile-option" aria-pressed={own?.id === profile.id} autoFocus={unlocked && index === 0} onClick={() => {
        setUnlockedStore(null)
        onProfile(profile.id)
      }}>
        <ProfileIdentity profile={profile} />
        {own?.id === profile.id && <Check size={19} aria-hidden="true" />}
      </button>
    </li>)}</ul> : profiles === null ? <div role="alert">
      <p>Dodaj prawidłowy plik <code>profiles.json</code> w głównym katalogu prywatnego repozytorium.</p>
      <pre className="profile-example">{JSON.stringify({ schema: 1, profiles: [
        { id: 'admin', name: 'Ala', role: 'admin' },
        { id: 'member', name: 'Olek', role: 'member' },
      ] }, null, 2)}</pre>
      <button className="button secondary" onClick={() => void store.sync()}>Sprawdź ponownie</button>
    </div> : <p className="muted" role="status">{state.status.kind === 'offline' ? 'Połącz się z internetem, aby pobrać profile.'
      : state.status.kind === 'error' ? state.status.message : 'Pobieranie profili…'}</p>}
  </section>
}

function ProfileUnlock({ token, onUnlock }: { token: string; onUnlock: () => void }) {
  const input = useRef<HTMLInputElement>(null)
  const errorId = useId()
  const [invalid, setInvalid] = useState(false)

  return <Dialog.Root onOpenChange={(open) => { if (!open) setInvalid(false) }}>
    <Dialog.Trigger className="button quiet">Zmień profil</Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Backdrop className="backdrop" />
      <Dialog.Popup className="dialog" initialFocus={input}>
        <Dialog.Title className="dialog-title">Zmień profil</Dialog.Title>
        <Dialog.Description className="muted">Wpisz token dostępu, aby wybrać inny profil na tym urządzeniu.</Dialog.Description>
        <form className="profile-unlock-form" onSubmit={(event) => {
          event.preventDefault()
          if (token && input.current?.value.trim() === token) onUnlock()
          else {
            setInvalid(true)
            input.current?.focus()
          }
        }}>
          <label>Token dostępu<input ref={input} type="password" autoComplete="off" spellCheck={false}
            aria-invalid={invalid} aria-describedby={invalid ? errorId : undefined} /></label>
          {invalid && <p className="profile-unlock-error" id={errorId} role="alert">Nieprawidłowy token.</p>}
          <div className="dialog-actions">
            <Dialog.Close type="button" className="button quiet">Anuluj</Dialog.Close>
            <button type="submit" className="button primary">Dalej</button>
          </div>
        </form>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}

function DeviceSettings({ store, connected, connecting, onDisconnecting, disconnect }: {
  store: LibraryStore; connected: boolean; connecting: boolean
  onDisconnecting: (value: boolean) => void; disconnect: () => void
}) {
  const { status } = useSyncExternalStore(store.subscribe, store.getState)
  const [maintenance, setMaintenance] = useState('')
  const [busy, setBusy] = useState(false)
  async function reset(disconnectDevice: boolean) {
    setBusy(true)
    setMaintenance('')
    if (disconnectDevice) onDisconnecting(true)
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
      if (disconnectDevice) onDisconnecting(false)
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
      {connected && !busy && <Confirmation disabled={connecting} trigger="Odłącz to urządzenie" title="Odłączyć to urządzenie?"
        description="Token, pobrane przepisy i niewysłane zmiany zostaną usunięte z urządzenia." action="Odłącz" onConfirm={() => void reset(true)} />}
    </div>
    <p className="muted" role="status">
      {maintenance || (status.kind === 'synced' ? 'Ostatnia synchronizacja: ' + new Intl.DateTimeFormat('pl', { dateStyle: 'short', timeStyle: 'short' }).format(status.at)
        : status.kind === 'authError' ? 'GitHub odmówił dostępu. Sprawdź token i repozytorium.'
        : status.kind === 'offline' ? 'Brak połączenia z internetem.' : status.kind === 'error' ? status.message : '')}
    </p>
  </section>
}
