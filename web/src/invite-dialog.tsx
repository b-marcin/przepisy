import { Dialog } from '@base-ui/react/dialog'
import { Check, Clipboard, ExternalLink, Share2 } from 'lucide-react'
import { useState } from 'react'
import type { Profile } from '../../shared/recipe'
import { inviteUrl, tokenTemplateUrl } from './invite'
import type { Connection } from './device'
import { GitHubSource, HttpError } from './source'

export function InviteDialog({ connection, profile }: { connection: Connection; profile: Profile }) {
  const [open, setOpen] = useState(false)
  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger className="button quiet invite-trigger">Link zaproszenia</Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Backdrop className="backdrop" />
      <Dialog.Popup className="dialog invite-dialog">
        <Dialog.Title className="dialog-title">Zaproszenie dla {profile.name}</Dialog.Title>
        {open && <InviteDialogContent connection={connection} profile={profile} />}
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}

function InviteDialogContent({ connection, profile }: { connection: Connection; profile: Profile }) {
  const [owner, repo] = connection.repo.split('/')
  const [ready, setReady] = useState<{ token: string; verified: boolean } | null>(null)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState('')
  const [shareError, setShareError] = useState('')
  const [copied, setCopied] = useState(false)
  const [copyInstead, setCopyInstead] = useState(false)
  const sharingAvailable = typeof navigator.share === 'function' && !copyInstead

  function clearFeedback() {
    setReady(null)
    setError('')
    setShareError('')
    setCopied(false)
  }

  async function checkToken(form: HTMLFormElement) {
    if (checking) return
    clearFeedback()
    const token = String(new FormData(form).get('token') ?? '').trim()
    if (!token || /\s/.test(token)) {
      setError('Wpisz token bez spacji.')
      return
    }
    setChecking(true)
    try {
      await new GitHubSource({ token, repo: connection.repo }).snapshot()
      if (!form.isConnected) return
      form.reset()
      setReady({ token, verified: true })
    } catch (error) {
      setError(error instanceof HttpError ? error.message : 'Nie udało się sprawdzić tokenu. Spróbuj ponownie.')
    } finally {
      setChecking(false)
    }
  }

  async function share(token: string) {
    const url = inviteUrl({ v: 1, repo: connection.repo, token, profile: profile.id })
    setShareError('')
    try {
      if (sharingAvailable) await navigator.share({ title: 'Przepisy', text: `Zaproszenie do Przepisów dla ${profile.name}`, url })
      else {
        await navigator.clipboard.writeText(url)
        setCopied(true)
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      if (sharingAvailable) setCopyInstead(true)
      setShareError(sharingAvailable ? 'Nie udało się udostępnić linku. Spróbuj go skopiować.' : 'Nie udało się skopiować linku.')
    }
  }

  return <>
    <Dialog.Description className="muted">Utwórz token na GitHubie. Wybierz repozytorium <strong>{repo}</strong> (Only select repositories) i kliknij Generate token.</Dialog.Description>
    <a href={tokenTemplateUrl(owner, profile.name)} target="_blank" rel="noreferrer" className="button secondary invite-github">
      Otwórz GitHuba <ExternalLink size={15} aria-hidden="true" />
    </a>
    <form className="invite-token-form" onSubmit={(event) => { event.preventDefault(); void checkToken(event.currentTarget) }}>
      <div className="invite-fields">
        <label>Token dla {profile.name}<input type="password" name="token" autoComplete="off" spellCheck={false}
          required readOnly={checking} onChange={clearFeedback} /></label>
        <button className="button secondary" disabled={checking}>{checking ? 'Sprawdzanie…' : 'Sprawdź'}</button>
      </div>
      {error && <p role="alert" className="field-error">{error}</p>}
      {ready?.verified && <p role="status" className="invite-verified"><Check size={16} aria-hidden="true" /> Token działa</p>}
      <div className="invite-reuse">
        <button type="button" className="button quiet" disabled={checking} aria-pressed={!!ready && !ready.verified}
          onClick={(event) => {
            event.currentTarget.form?.reset()
            clearFeedback()
            setReady({ token: connection.token, verified: false })
          }}>Użyj tokenu z tego urządzenia</button>
        <p className="muted">Odebranie dostępu tej osobie będzie wymagało nowego tokenu na wszystkich urządzeniach.</p>
      </div>
    </form>
    {ready && <div className="invite-sharing">
      <p>Link daje dostęp do biblioteki. Wyślij go tylko tej osobie.</p>
      {shareError && <p role="alert" className="field-error">{shareError}</p>}
      {copied && <p role="status" className="invite-verified"><Check size={16} aria-hidden="true" /> Skopiowano</p>}
    </div>}
    <div className="dialog-actions">
      <Dialog.Close className="button quiet">Zamknij</Dialog.Close>
      {ready && <button className="button primary" onClick={() => void share(ready.token)}>
        {sharingAvailable ? <><Share2 size={16} aria-hidden="true" /> Udostępnij link</>
          : <><Clipboard size={16} aria-hidden="true" /> Kopiuj link</>}
      </button>}
    </div>
  </>
}
