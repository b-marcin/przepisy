import { BookOpen, CircleAlert, CircleCheck, LoaderCircle, X } from 'lucide-react'
import { useEffect, useEffectEvent, useState } from 'react'
import type { Profile } from '../../shared/recipe'
import { decodeInvite, inviteHref, type Invite } from './invite'
import { profileFile, requireProfiles } from './profiles'
import { GitHubSource, isAuthError } from './source'
import { StandIn } from './ui'

export type InviteRequest = { invite: Invite | null }

const invalidLink = 'Ten link jest nieprawidłowy.'
const staleLink = 'Ten link jest nieaktualny. Poproś o nowy link.'
const revokedLink = 'Ten link wygasł lub dostęp został odebrany. Poproś o nowy link.'
const offline = 'Brak połączenia z internetem. Otwórz link ponownie, gdy będziesz online.'

async function verifyInvite(invite: Invite): Promise<Profile | undefined> {
  const [owner, repo] = invite.repo.split('/')
  const source = new GitHubSource(invite.token, owner, repo)
  const { files } = await source.snapshot()
  const sha = files[profileFile]
  if (!sha) return undefined
  const text = (await source.readTexts([sha])).get(sha)
  if (!text) return undefined
  try {
    return requireProfiles(text).profiles.find(({ id, role, archived }) =>
      id === invite.profile && role === 'member' && !archived)
  } catch {
    return undefined
  }
}

export function InvitePage({ request, configured, profileName, onAccept, onExit }: {
  request: InviteRequest; configured: boolean; profileName?: string
  onAccept: (invite: Invite, profile: Profile) => void; onExit: () => void
}) {
  const { invite } = request
  const [attempt, setAttempt] = useState(0)
  const [failure, setFailure] = useState<{ message: string; retry: boolean } | null>(null)
  const accept = useEffectEvent(onAccept)

  useEffect(() => {
    if (!invite || configured) return
    let active = true
    async function verify(invite: Invite) {
      let profile: Profile | undefined
      try {
        profile = await verifyInvite(invite)
      } catch (error) {
        if (!active) return
        const disconnected = error instanceof TypeError || !navigator.onLine
        setFailure(isAuthError(error) ? { message: revokedLink, retry: false } : {
          message: disconnected ? offline : 'Nie udało się sprawdzić zaproszenia. Spróbuj ponownie.', retry: true,
        })
        return
      }
      if (!active) return
      if (profile) accept(invite, profile)
      else setFailure({ message: staleLink, retry: false })
    }
    void verify(invite)
    return () => { active = false }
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

export function InvitePasteForm({ onInvite, disabled }: { onInvite: (request: InviteRequest) => void; disabled: boolean }) {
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
    onInvite({ invite: decodeInvite(payload) })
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
