import { AlertDialog } from '@base-ui/react/alert-dialog'
import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { ArrowLeft, BookOpen, Settings2, Star } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { Recipe } from '../../shared/recipe'
import { ratingLabel, reviewCount, reviewLabel } from './food'
import { libraryHref, settingsHref } from './router'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function Header({ library = false }: { library?: boolean }) {
  return <header className="masthead">
    <nav className="shell masthead-inner" aria-label="Nawigacja główna">
      {library ? <a className="brand" href={libraryHref}><BookOpen size={21} aria-hidden="true" /> Przepisy</a>
        : <a className="button quiet back" href={libraryHref}><ArrowLeft size={19} aria-hidden="true" /> Biblioteka</a>}
      <a className="button icon-button quiet" href={settingsHref} aria-label="Ustawienia"><Settings2 size={21} /></a>
    </nav>
  </header>
}

export function StandIn({ title, icon, children }: { title: string; icon: ReactNode; children?: ReactNode }) {
  return <section className="stand-in">
    <span className="stand-in-icon" aria-hidden="true">{icon}</span>
    <h2>{title}</h2>
    {children}
  </section>
}

export function RecipePhoto({ recipe, blob, className, eager = false }: {
  recipe: Recipe; blob?: Blob; className?: string; eager?: boolean
}) {
  const [image, setImage] = useState<{ blob: Blob; url: string }>()
  useEffect(() => {
    if (!blob) return
    const url = URL.createObjectURL(blob)
    setImage({ blob, url })
    return () => URL.revokeObjectURL(url)
  }, [blob])
  return <div className={cn('recipe-photo', className)} aria-hidden="true">
    {image && image.blob === blob
      ? <img src={image.url} alt="" loading={eager ? 'eager' : 'lazy'} />
      : <span>{Array.from(recipe.title.trim())[0]?.toLocaleUpperCase(recipe.lang)}</span>}
  </div>
}

export function CookidooRating({ rating, detailed = false }: {
  rating: NonNullable<Recipe['rating']>; detailed?: boolean
}) {
  const value = ratingLabel(rating.value)
  const count = reviewCount(rating.count)
  const visibleReviews = count === null ? null : reviewLabel(count, { noun: detailed })
  const label = 'Ocena Cookidoo ' + value + ' z 5' + (count === null ? '' : ', ' + reviewLabel(count, { compact: false }))
  return <span className="cookidoo-rating tabular-nums" role="img" aria-label={label} title={label} lang="pl">
    <Star size={detailed ? 18 : 14} fill="currentColor" aria-hidden="true" />
    <strong>{value}</strong>
    {visibleReviews && <> · {visibleReviews}</>}
  </span>
}

export function Confirmation({ trigger, title, description, action, onConfirm }: {
  trigger: ReactNode; title: string; description: string; action: string; onConfirm: () => void
}) {
  return <AlertDialog.Root>
    <AlertDialog.Trigger className="button secondary">{trigger}</AlertDialog.Trigger>
    <AlertDialog.Portal>
      <AlertDialog.Backdrop className="backdrop" />
      <AlertDialog.Popup className="dialog">
        <AlertDialog.Title className="dialog-title">{title}</AlertDialog.Title>
        <AlertDialog.Description className="muted">{description}</AlertDialog.Description>
        <div className="dialog-actions">
          <AlertDialog.Close className="button quiet">Anuluj</AlertDialog.Close>
          <AlertDialog.Close className="button primary" onClick={onConfirm}>{action}</AlertDialog.Close>
        </div>
      </AlertDialog.Popup>
    </AlertDialog.Portal>
  </AlertDialog.Root>
}
