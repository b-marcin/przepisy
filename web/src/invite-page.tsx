import { BookOpen, CircleAlert, CircleCheck, LoaderCircle, X } from 'lucide-react'
import { useEffect, useEffectEvent, useState } from 'react'
import type { Profile } from '../../shared/recipe'
import { decodeInvite, inviteHref, type Invite } from './invite'
import { GitHubSource, isAuthError } from './source'
import { StandIn } from './ui'

const invalidLink = 'Ten link jest nieprawidłowy.'
const staleLink = 'Ten link jest nieaktualny. Poproś o nowy link.'
const revokedLink = 'Ten link wygasł lub dostęp został odebrany. Poproś o nowy link.'
const offline = 'Brak połączenia z internetem. Otwórz link ponownie, gdy będziesz online.'

async function verifyInvite(invite: Invite): Promise<Profile | undefined> {
  const [owner, repo] = invite.repo.split('/')
  const source = new GitHubSource(invite.token, owner, repo)
  const file = await source.inviteProfiles()
  return file?.profiles.find(({ id, role, archived }) => id === invite.profile && role === 'member' && !archived)
}

export function InvitePage({ invite, configured, profileName, onAccept, onExit }: {
  invite: Invite | null; configured: boolean; profileName?: string
  onAccept: (invite: Invite, profile: Profile, signal: AbortSignal) => Promise<void>; onExit: () => void
}) {
  const [attempt, setAttempt] = useState(0)
  const [failure, setFailure] = useState<{ message: string; retry: boolean } | null>(null)
  const accept = useEffectEvent(onAccept)

  useEffect(() => {
    if (!invite || configured) return
    const controller = new AbortController()
    async function verify(invite: Invite) {
      try {
        const profile = await verifyInvite(invite)
        if (controller.signal.aborted) return
        if (profile) await accept(invite, profile, controller.signal)
        else setFailure({ message: staleLink, retry: false })
      } catch (error) {
        if (controller.signal.aborted) return
        const disconnected = error instanceof TypeError || !navigator.onLine
        setFailure(isAuthError(error) ? { message: revokedLink, retry: false } : {
          message: disconnected ? offline : 'Nie udało się sprawdzić zaproszenia. Spróbuj ponownie.', retry: true,
        })
      }
    }
    void verify(invite)
    return () => controller.abort()
  }, [invite, configured, attempt])

  const exit = <button className="button secondary" onClick={onExit}>{configured ? 'Przejdź do biblioteki' : 'Wróć do aplikacji'}</button>

  return <>
    <header className="masthead"><div className="shell masthead-inner"><span className="brand"><BookOpen size={21} aria-hidden="true" /> Przepisy</span></div></header>
    <main className="shell settings-page invite-page">
      {!invite ? <StandIn icon={<CircleAlert size={25} />} title={invalidLink}>{exit}</StandIn>
        : configured ? <StandIn icon={<CircleCheck size={25} />} title="To urządzenie jest już skonfigurowane.">
          {profileName && <p className="muted">Profil urządzenia <strong>{profileName}</strong></p>}
          {exit}
        </StandIn> : failure ? <StandIn icon={<CircleAlert size={25} />} title="Nie udało się przyjąć zaproszenia">
          <p className="muted" role="alert">{failure.message}</p>
          <div className="invite-actions">
            {failure.retry && <button className="button primary" onClick={() => { setFailure(null); setAttempt(attempt + 1) }}>Spróbuj ponownie</button>}
            {exit}
          </div>
        </StandIn> : <div role="status">
          <StandIn icon={<LoaderCircle size={25} className="motion-safe:animate-spin" />} title="Konfigurowanie urządzenia…">
            <p className="muted">Sprawdzamy zaproszenie i dostęp do biblioteki.</p>
          </StandIn>
        </div>}
    </main>
  </>
}

export function InvitePasteForm({ onInvite, disabled }: { onInvite: (invite: Invite | null) => void; disabled: boolean }) {
  return <form className="invite-paste" aria-label="Masz link zaproszenia?" onSubmit={(event) => {
    event.preventDefault()
    if (disabled) return
    const form = event.currentTarget
    const value = String(new FormData(form).get('invite') ?? '').trim()
    let payload = value
    try {
      const { hash } = new URL(value)
      const prefix = inviteHref('')
      payload = hash.startsWith(prefix) ? hash.slice(prefix.length) : ''
    } catch {
      // A bare payload is also valid in the paste form.
    }
    form.reset()
    onInvite(decodeInvite(payload))
  }}>
    <h2>Masz link zaproszenia?</h2>
    <div className="invite-fields">
      <label>Link zaproszenia<input type="password" name="invite" autoComplete="off" autoCapitalize="none" spellCheck={false} required /></label>
      <button className="button primary" disabled={disabled}>Połącz</button>
    </div>
  </form>
}

export function InviteWelcome({ name, homeScreenHint, onDismiss }: { name: string; homeScreenHint: boolean; onDismiss: () => void }) {
  return <aside className="invite-welcome">
    <CircleCheck size={21} aria-hidden="true" />
    <div role="status">
      <strong>Witaj, {name}! To urządzenie jest gotowe.</strong>
      {homeScreenHint && <p>Jeśli dodasz Przepisy do ekranu początkowego, otwórz tam aplikację i wklej ten sam link.</p>}
    </div>
    <button className="button icon-button quiet" aria-label="Zamknij powitanie" onClick={onDismiss}><X size={19} aria-hidden="true" /></button>
  </aside>
}

export function showsHomeScreenHint() {
  const standalone = 'standalone' in navigator && navigator.standalone === true
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  return ios && !standalone
}
