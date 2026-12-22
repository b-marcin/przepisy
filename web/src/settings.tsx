import { Dialog } from '@base-ui/react/dialog'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { Check, ExternalLink, Monitor, Moon, RefreshCw, Sun, type LucideIcon } from 'lucide-react'
import { useId, useRef, useState, useSyncExternalStore } from 'react'
import type { Profile, ProfileId } from '../../shared/recipe'
import type { Connection } from './device'
import { InviteDialog } from './invite-dialog'
import { InvitePasteForm } from './invite-page'
import { canEdit, canManageProfiles, deviceProfile, profilesFor, visibleProfiles } from './library-state'
import { type LibraryStore } from './library-store'
import { openInvite } from './router'
import { activeProfiles, profileFile } from './profiles'
import { GitHubSource, isRepositoryName } from './source'
import { Avatar, Confirmation, Header } from './ui'

export type Theme = 'system' | 'light' | 'dark'
const defaultRepo = 'b-marcin/przepisy-data'

const themes: { value: Theme; label: string; Icon: LucideIcon }[] = [
  { value: 'system', label: 'System', Icon: Monitor },
  { value: 'light', label: 'Jasny', Icon: Sun },
  { value: 'dark', label: 'Ciemny', Icon: Moon },
]

export function isTheme(value: unknown): value is Theme {
  return themes.some(theme => theme.value === value)
}

export function Settings({ connection, store, theme, onTheme, onConnect, onProfile }: {
  connection: Connection | null; store: LibraryStore | null; theme: Theme
  onTheme: (theme: Theme) => void; onConnect: (connection: Connection | null) => Promise<void>; onProfile: (id: ProfileId) => void
}) {
  const [editing, setEditing] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)

  return <>
    {store ? <SettingsHeader store={store} /> : <Header section="settings" />}
    <main className="shell settings-page">
      <div className="settings-heading"><h1>{store ? 'Ustawienia' : 'Połącz bibliotekę'}</h1></div>
      {store && <ProfilePicker store={store} connection={connection} onProfile={onProfile} />}
      {store && <PeopleSettings store={store} connection={connection} />}
      {!connection && <section className="settings-panel invite-paste-panel"><InvitePasteForm onInvite={openInvite} disabled={connecting} /></section>}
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
          onConnecting={setConnecting} onCancel={() => setEditing(false)} onConnect={async (next) => {
            await onConnect(next)
            setEditing(false)
          }} />}
      </section>
      <section className="settings-panel">
        <h2>Wygląd</h2>
        <ToggleGroup value={[theme]} onValueChange={([value]) => {
          if (isTheme(value)) onTheme(value)
        }} aria-label="Motyw" className="theme-options">
          {themes.map(({ value, label, Icon }) => <Toggle key={value} className="chip" value={value}><Icon size={17} aria-hidden="true" />{label}</Toggle>)}
        </ToggleGroup>
      </section>
      {store && <DeviceSettings store={store} connected={!!connection} connecting={connecting} onDisconnecting={setDisconnecting} disconnect={async () => {
        await onConnect(null)
        setEditing(false)
      }} />}
    </main>
  </>
}

function ConnectionForm({ connection, connecting, disabled, onConnecting, onCancel, onConnect }: {
  connection: Connection | null; connecting: boolean; disabled: boolean; onConnecting: (value: boolean) => void
  onCancel: () => void; onConnect: (connection: Connection) => Promise<void>
}) {
  const [error, setError] = useState('')
  async function connect(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (connecting || disabled) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const token = String(fields.get('token') ?? '').trim()
    const repo = String(fields.get('repo') ?? '').trim()
    if (!token || !isRepositoryName(repo)) {
      setError(!token ? 'Wpisz token dostępu.' : 'Wpisz repozytorium w formacie właściciel/nazwa.')
      return
    }
    setError('')
    onConnecting(true)
    try {
      await new GitHubSource({ token, repo }).snapshot()
      if (!form.isConnected) return
      form.reset()
      await onConnect({ token, repo })
    } catch (error) {
      setError(error instanceof TypeError ? 'Nie udało się połączyć z GitHubem.' :
        error instanceof Error ? error.message : 'Nie udało się sprawdzić połączenia.')
    } finally {
      onConnecting(false)
    }
  }

  return <form className="connection-form" aria-label="Połączenie z GitHubem" onSubmit={(event) => void connect(event)}>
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
  return <Header section="settings" store={deviceProfile(state) ? store : undefined} />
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
  const profiles = deviceProfile(state)?.role === 'admin' ? visibleProfiles(state) : state.catalogue?.profiles
  const own = profiles?.find(person => person.id === state.deviceId && !person.archived)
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
    {profiles ? <ul className="profile-options">{activeProfiles(profiles).map((profile, index) => <li key={profile.id}>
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

function PeopleSettings({ store, connection }: { store: LibraryStore; connection: Connection | null }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const headingId = useId()
  const hiddenId = useId()
  const [archiveError, setArchiveError] = useState<string>()
  const profiles = profilesFor(state)
  if (!profiles || !canManageProfiles(state)) return null
  const selectable = new Map(visibleProfiles(state).map(person => [person.id, person]))
  const people = activeProfiles(profiles).map(person => selectable.get(person.id) ?? person)
  const hidden = profiles.filter(({ archived }) => archived)
  const pending = state.outbox.get(profileFile)?.kind === 'profiles'

  function archive(id: ProfileId, archived: boolean) {
    setArchiveError(store.setProfileArchived(id, archived).error)
  }

  return <section className="settings-panel people-panel" aria-labelledby={headingId}>
    <div className="people-heading">
      <h2 id={headingId}>Osoby</h2>
      <p className="people-status muted" role="status">{pending && !state.profileConflict && (state.status.kind === 'offline'
        ? 'Zmiana zostanie wysłana po połączeniu z internetem.' : 'Zapisywanie…')}</p>
    </div>
    {state.profileConflict && <div role="alert" className="field-error">
      <p>{state.profileConflict}</p>
      <Confirmation trigger="Odrzuć zmiany osób" title="Odrzucić niewysłane zmiany osób?"
        description="Wszystkie oczekujące zmiany osób zostaną odrzucone." action="Odrzuć zmiany"
        onConfirm={() => void store.discardProfileConflict()} />
    </div>}
    <ul className="people-list">
      {people.map((profile) => <li className="person-row" key={profile.id}>
        <div className="person-identity"><ProfileIdentity profile={profile} /></div>
        <div className="person-actions">
          {connection && profile.role === 'member' && selectable.has(profile.id) && <InviteDialog profile={profile} connection={connection} />}
          <RenamePerson profile={profile} save={(name) => store.renameProfile(profile.id, name)} />
          {profile.role === 'member' && <Confirmation trigger="Ukryj" title={`Ukryć ${profile.name}?`}
            description={`${profile.name} zniknie z wyboru profilu. Ulubione, oceny i listy zostają zapisane i wrócą po przywróceniu.`}
            action="Ukryj" onConfirm={() => archive(profile.id, true)} />}
        </div>
      </li>)}
    </ul>
    {hidden.length > 0 && <div className="people-group">
      <h3 id={hiddenId}>Ukryte osoby</h3>
      <ul className="people-list" aria-labelledby={hiddenId}>
        {hidden.map((profile) => <li className="person-row" key={profile.id}>
          <div className="person-identity"><ProfileIdentity profile={profile} /></div>
          <button className="button secondary" onClick={() => archive(profile.id, false)}>Przywróć</button>
        </li>)}
      </ul>
    </div>}
    {archiveError && <p className="field-error" role="alert">{archiveError}</p>}
    <ProfileNameForm save={(name) => store.addProfile(name)} />
  </section>
}

function ProfileNameForm({ save, initialName, onSaved }: {
  save: (name: string) => { error?: string }; initialName?: string; onSaved?: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const headingId = useId()
  const errorId = useId()
  const [error, setError] = useState<string>()
  const renaming = initialName !== undefined

  return <form className={renaming ? 'person-name-form' : 'person-name-form people-group'}
    aria-labelledby={renaming ? undefined : headingId} onSubmit={(event) => {
      event.preventDefault()
      const form = event.currentTarget
      const { error } = save(String(new FormData(form).get('name') ?? ''))
      setError(error)
      if (error) input.current?.focus()
      else if (onSaved) onSaved()
      else form.reset()
    }}>
    {!renaming && <h3 id={headingId}>Dodaj osobę</h3>}
    <div className={renaming ? undefined : 'person-add-fields'}>
      <label>Imię<input ref={input} name="name" defaultValue={initialName} autoComplete="off"
        aria-invalid={!!error} aria-describedby={error ? errorId : undefined} onChange={() => setError(undefined)} /></label>
      {!renaming && <button className="button primary">Dodaj</button>}
    </div>
    {error && <p className="field-error" id={errorId} role="alert">{error}</p>}
    {renaming && <div className="dialog-actions">
      <Dialog.Close type="button" className="button quiet">Anuluj</Dialog.Close>
      <button className="button primary">Zapisz</button>
    </div>}
  </form>
}

function RenamePerson({ profile, save }: { profile: Profile; save: (name: string) => { error?: string } }) {
  const [open, setOpen] = useState(false)
  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger className="button quiet">Zmień imię</Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Backdrop className="backdrop" />
      <Dialog.Popup className="dialog">
        <Dialog.Title className="dialog-title">Zmień imię</Dialog.Title>
        <ProfileNameForm initialName={profile.name} save={save} onSaved={() => setOpen(false)} />
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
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
          {invalid && <p className="field-error" id={errorId} role="alert">Nieprawidłowy token.</p>}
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
  onDisconnecting: (value: boolean) => void; disconnect: () => Promise<void>
}) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const { status, listConflicts } = state
  const [maintenance, setMaintenance] = useState('')
  const [busy, setBusy] = useState(false)
  async function reset(disconnectDevice: boolean) {
    setBusy(true)
    setMaintenance('')
    if (disconnectDevice) onDisconnecting(true)
    try {
      await store.reset(!disconnectDevice)
      if (disconnectDevice) await disconnect()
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
    {canEdit(state) && [...listConflicts].map(([path, message]) => <div key={path} className="notice">
      <p role="alert">{message}</p>
      <Confirmation trigger="Odrzuć lokalną zmianę" title="Odrzucić lokalną zmianę?"
        description="Niewysłane zmiany tej listy zostaną usunięte z urządzenia. Pozostałe listy i przepisy pozostaną bez zmian."
        action="Odrzuć zmianę" onConfirm={() => void store.discardListConflict(path)} />
    </div>)}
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
        : status.kind === 'pending' ? (state.previewId ? 'Wróć do swojego profilu, aby wysłać zmiany.' : 'Na urządzeniu są niewysłane zmiany.')
        : status.kind === 'authError' ? 'GitHub odmówił dostępu. Sprawdź token i repozytorium.'
        : status.kind === 'offline' ? 'Brak połączenia z internetem.' : status.kind === 'error' ? status.message : '')}
    </p>
  </section>
}
