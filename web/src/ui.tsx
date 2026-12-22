import { AlertDialog } from '@base-ui/react/alert-dialog'
import { Menu } from '@base-ui/react/menu'
import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { ArrowLeft, BookOpen, Check, ChevronDown, Eye, Settings2, Star } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Profile, Recipe } from '../../shared/recipe'
import { ratingLabel, reviewCount, reviewLabel } from './food'
import { recipePhoto, viewingProfile, visibleProfiles } from './library-state'
import { type LibraryStore } from './library-store'
import { libraryHref, listsHref, settingsHref } from './router'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function Avatar({ name }: { name: string }) {
  return <span className="profile-avatar" aria-hidden="true">{Array.from(name)[0]?.toLocaleUpperCase('pl')}</span>
}

export function PreviewBanner({ store, onReturn, owner }: { store: LibraryStore; onReturn?: () => void; owner?: Profile }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const profile = owner ?? viewingProfile(state)
  const error = state.saveError && <p className="shell field-error" role="alert">{state.saveError}</p>
  if (!profile || profile.id === state.deviceId) return error ?? null
  return <>{error}<aside className="preview-banner" aria-label="Podgląd profilu">
    <div className="shell preview-inner">
      <Eye size={18} aria-hidden="true" />
      <p>Oglądasz profil: <strong>{profile.name}</strong> · tylko podgląd</p>
      <button className="button quiet" onClick={() => { onReturn?.(); store.view(null) }}>Wróć do siebie</button>
    </div>
  </aside></>
}

function ProfileHeader({ store, onSwitch }: { store: LibraryStore; onSwitch: () => void }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const profiles = visibleProfiles(state)
  const own = profiles.find(person => person.id === state.deviceId)
  const active = viewingProfile(state)
  if (!own || !active) return null
  const identity = <><Avatar name={active.name} /><span className="profile-name">{active.name}</span></>
  if (own.role !== 'admin') return <span className="profile-chip">{identity}</span>
  return <Menu.Root>
    <Menu.Trigger className="profile-chip" aria-label={'Profil: ' + active.name}>{identity}<ChevronDown size={15} aria-hidden="true" /></Menu.Trigger>
    <Menu.Portal><Menu.Positioner sideOffset={8} align="end" className="profile-menu-position">
      <Menu.Popup className="popover profile-menu">
        <Menu.Item className="menu-item" onClick={() => { if (active.id !== own.id) onSwitch(); store.view(null) }}>
          <Avatar name={own.name} /><span className="profile-menu-name">{own.name}<small className="muted">Twój profil</small></span>
          {active.id === own.id && <Check size={17} aria-hidden="true" />}
        </Menu.Item>
        {profiles.filter(({ id }) => id !== own.id).map((profile) =>
          <Menu.Item className="menu-item" key={profile.id} onClick={() => { if (active.id !== profile.id) onSwitch(); store.view(profile.id) }}>
            <Avatar name={profile.name} /><span className="profile-menu-name">Podgląd: {profile.name}</span>
            {active.id === profile.id && <Check size={17} aria-hidden="true" />}
          </Menu.Item>)}
      </Menu.Popup>
    </Menu.Positioner></Menu.Portal>
  </Menu.Root>
}

export type BackLink = { href: string; label: string }

export function Header({ section, store, listDetail = false, owner, back }: {
  section: 'library' | 'recipe' | 'lists' | 'settings'; store?: LibraryStore; listDetail?: boolean; owner?: Profile; back?: BackLink
}) {
  function onSwitch() {
    if (listDetail) location.hash = listsHref
  }
  return <>
    <header className="masthead">
      <nav className={cn('shell masthead-inner', store && 'with-sections')} aria-label="Nawigacja główna">
        {section === 'library' || section === 'lists' ? <a className="brand" href={libraryHref} aria-label="Biblioteka"><BookOpen size={21} aria-hidden="true" /> Przepisy</a>
          : <a className="button quiet back" href={back?.href ?? libraryHref} onClick={(event) => {
            if (!back || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            history.back()
          }}><ArrowLeft size={19} aria-hidden="true" /> {back?.label ?? 'Biblioteka'}</a>}
        {store && <div className="section-nav">
          <a href={libraryHref} aria-current={section === 'library' || section === 'recipe' ? 'page' : undefined}>Przepisy</a>
          <a href={listsHref} aria-current={section === 'lists' ? 'page' : undefined}>Listy</a>
        </div>}
        <div className="masthead-actions">
          {store && <ProfileHeader store={store} onSwitch={onSwitch} />}
          <a className="button icon-button quiet" href={settingsHref} aria-label="Ustawienia"><Settings2 size={21} /></a>
        </div>
      </nav>
    </header>
    {store && <PreviewBanner store={store} onReturn={onSwitch} owner={owner} />}
  </>
}

export function StandIn({ title, icon, children }: { title: string; icon: ReactNode; children?: ReactNode }) {
  return <section className="stand-in">
    <span className="stand-in-icon" aria-hidden="true">{icon}</span>
    <h2>{title}</h2>
    {children}
  </section>
}

const photoTargets = new Map<Element, (nearby: boolean) => void>()
let photoObserver: IntersectionObserver | undefined

function watchPhoto(target: Element, onVisibility: (nearby: boolean) => void) {
  photoObserver ??= new IntersectionObserver((entries) => {
    for (const entry of entries) photoTargets.get(entry.target)?.(entry.isIntersecting)
  }, { rootMargin: Math.round(window.innerHeight * 1.5) + 'px 0px' })
  photoTargets.set(target, onVisibility)
  photoObserver.observe(target)
  return () => {
    photoObserver?.unobserve(target)
    photoTargets.delete(target)
    if (!photoTargets.size) {
      photoObserver?.disconnect()
      photoObserver = undefined
    }
  }
}

export function RecipePhoto({ recipe, store, className, eager = false }: {
  recipe: Recipe; store: LibraryStore; className?: string; eager?: boolean
}) {
  const blob = useSyncExternalStore(store.subscribe, () => recipePhoto(store.getState(), recipe)?.blob)
  const target = useRef<HTMLDivElement>(null)
  const [image, setImage] = useState<{ blob: Blob; url: string }>()
  useEffect(() => {
    const file = recipe.image
    if (!file || blob || !target.current) return
    if (eager || typeof IntersectionObserver === 'undefined') return store.requestPhoto(file)
    let cancel: (() => void) | undefined
    const unwatch = watchPhoto(target.current, (nearby) => {
      if (nearby) cancel ??= store.requestPhoto(file)
      else {
        cancel?.()
        cancel = undefined
      }
    })
    return () => { unwatch(); cancel?.() }
  }, [recipe.image, store, blob, eager])
  useEffect(() => {
    if (!blob) return
    const url = URL.createObjectURL(blob)
    setImage({ blob, url })
    return () => URL.revokeObjectURL(url)
  }, [blob])
  return <div ref={target} className={cn('recipe-photo', className)} aria-hidden="true">
    {image && image.blob === blob
      ? <img src={image.url} alt="" loading={eager ? 'eager' : 'lazy'} onError={() => setImage(undefined)} />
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

export function Confirmation({ trigger, title, description, action, disabled, onConfirm }: {
  trigger: ReactNode; title: string; description: string; action: string; disabled?: boolean; onConfirm: () => void
}) {
  return <AlertDialog.Root>
    <AlertDialog.Trigger className="button secondary" disabled={disabled}>{trigger}</AlertDialog.Trigger>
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
