import { Copy } from 'lucide-react'
import { useState } from 'react'

const kinds = {
  recipe: { label: 'Kopiuj brakujące', copied: 'Skopiowano listę.', manual: 'Skopiuj listę ręcznie', button: 'button quiet', icon: 15, rows: 5 },
  shopping: { label: 'Kopiuj pozostałe', copied: 'Skopiowano pozostałe produkty.', manual: 'Skopiuj produkty ręcznie', button: 'button primary', icon: 17, rows: 3 },
  pantry: { label: 'Kopiuj listę', copied: 'Skopiowano listę.', manual: 'Skopiuj listę ręcznie', button: 'button quiet', icon: 15, rows: 5 },
} as const

export function CopyList({ text, kind }: { text: string; kind: keyof typeof kinds }) {
  const copy = kinds[kind]
  const [pending, setPending] = useState(false)
  // A result only describes the text that was copied. Once the list changes it no longer applies.
  const [result, setResult] = useState<{ text: string; copied: boolean } | null>(null)
  const current = result?.text === text ? result : null

  async function write() {
    const submitted = text
    setPending(true)
    try {
      await navigator.clipboard.writeText(submitted)
      setResult({ text: submitted, copied: true })
    } catch {
      setResult({ text: submitted, copied: false })
    } finally {
      setPending(false)
    }
  }

  return <>
    <button type="button" className={copy.button} disabled={!text || pending} onClick={() => void write()}>
      <Copy size={copy.icon} aria-hidden="true" />
      {copy.label}
    </button>
    {current?.copied && <span className="copy-result muted" role="status">{copy.copied}</span>}
    {current && !current.copied && <label className="copy-result">
      {copy.manual}
      <textarea className="mt-2 block" aria-label="Lista do skopiowania" readOnly rows={copy.rows}
        value={text} onFocus={event => event.currentTarget.select()} />
    </label>}
  </>
}
