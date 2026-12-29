import { Dialog } from '@base-ui/react/dialog'
import { ArrowLeft, ArrowRight, Bell, Check, ClipboardList, Timer, X } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useCallback, useEffect, useRef, useSyncExternalStore, useState, type PointerEvent } from 'react'
import type { Recipe, TmSetting } from '../../shared/recipe'
import { durationLabel, today } from './food'
import { canEdit } from './library-state'
import { LibraryStore } from './library-store'
import { readLocal, writeLocal } from './local'
import { servingsLabel } from './portions'
import { record } from './profiles'
import { Ingredients, Portions, StepContent, TmSettingValues, useChecklist, usePortions } from './recipe-parts'
import { cookHref, recipeHref } from './router'
import { Confirmation, PreviewBanner, StandIn } from './ui'

interface KitchenTimer { id: string; end: number; label: string; alerted?: boolean }

function isTimer(value: unknown): value is KitchenTimer {
  return record(value) && typeof value.id === 'string' && typeof value.end === 'number' && typeof value.label === 'string'
}

const clockSeconds = new Intl.NumberFormat('pl', { minimumIntegerDigits: 2, maximumFractionDigits: 3 })

function clockLabel(seconds: number) {
  const ms = Math.round(seconds * 1000)
  return Math.floor(ms / 60_000) + ':' + clockSeconds.format((ms % 60_000) / 1000)
}

function countdown(end: number, now: number) {
  return clockLabel(Math.max(0, Math.ceil((end - now) / 1000)))
}

function useTimers(recipeId: Recipe['id']) {
  const key = 'przepisy:timers:' + recipeId
  const [timers, setTimers] = useState<KitchenTimer[]>(() => {
    const saved = readLocal(key)
    return Array.isArray(saved) ? saved.filter(isTimer) : []
  })
  const [now, setNow] = useState(Date.now)
  const audio = useRef<AudioContext | null>(null)
  const current = useRef(timers)
  const write = useCallback((next: KitchenTimer[]) => {
    current.current = next
    writeLocal(key, next)
    setTimers(next)
  }, [key])
  const unlockAudio = useCallback(() => {
    if (!window.AudioContext) return
    audio.current ??= new AudioContext()
    if (audio.current.state === 'suspended') void audio.current.resume().catch(() => {})
  }, [])
  const active = timers.some(timer => !timer.alerted)
  useEffect(() => {
    if (!active) return
    function tick() {
      const time = Date.now()
      const expired = current.current.some(({ end, alerted }) => end <= time && !alerted)
      setNow(time)
      if (!expired) return
      write(current.current.map((timer) => timer.end <= time ? { ...timer, alerted: true } : timer))
      navigator.vibrate?.([180, 100, 180])
      const context = audio.current
      if (!context || context.state !== 'running') return
      const tone = context.createOscillator()
      const volume = context.createGain()
      tone.frequency.value = 660
      volume.gain.setValueAtTime(0.14, context.currentTime)
      volume.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.6)
      tone.connect(volume).connect(context.destination)
      tone.start()
      tone.stop(context.currentTime + 0.6)
    }
    tick()
    const interval = window.setInterval(tick, 250)
    document.addEventListener('visibilitychange', tick)
    document.addEventListener('pointerdown', unlockAudio, { once: true })
    document.addEventListener('keydown', unlockAudio, { once: true })
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', tick)
      document.removeEventListener('pointerdown', unlockAudio)
      document.removeEventListener('keydown', unlockAudio)
    }
  }, [write, unlockAudio, active])
  useEffect(() => () => {
    if (audio.current) void audio.current.close().catch(() => {})
  }, [])
  return {
    timers, now,
    start(seconds: number, label: string) {
      unlockAudio()
      const start = Date.now()
      setNow(start)
      write([...current.current, { id: crypto.randomUUID(), end: start + seconds * 1000, label }])
    },
    remove(id: string) { write(current.current.filter((timer) => timer.id !== id)) },
  }
}

function SettingsCard({ settings, onTimer }: {
  settings: TmSetting[]
  onTimer: (seconds: number, label: string) => void
}) {
  return <section className="cook-settings" aria-labelledby="cook-settings-title">
    <h2 id="cook-settings-title" lang="pl">Ustawienia</h2>
    <ul>{settings.map((setting, index) => {
      const seconds = setting.durationSec
      return <li key={index} className="cook-setting">
        <TmSettingValues setting={setting} />
        {seconds !== null && seconds > 0 && <button type="button" lang="pl" className="button primary cook-start tabular-nums"
          onClick={() => onTimer(seconds, durationLabel(seconds))}>
          Start {clockLabel(seconds)}
        </button>}
      </li>
    })}</ul>
  </section>
}

function useWakeLock() {
  useEffect(() => {
    let active = true
    let requesting = false
    let lock: WakeLockSentinel | undefined
    async function acquire() {
      if (!navigator.wakeLock || document.visibilityState !== 'visible' || requesting || (lock && !lock.released)) return
      requesting = true
      try {
        const next = await navigator.wakeLock.request('screen')
        if (active) lock = next
        else await next.release()
      } catch {
        // The browser may decline while the device is in low-power mode.
      } finally {
        requesting = false
      }
    }
    void acquire()
    document.addEventListener('visibilitychange', acquire)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', acquire)
      void lock?.release()
    }
  }, [])
}

export default function Cooking({ recipe, index, store }: { recipe: Recipe; index: number; store: LibraryStore }) {
  const steps = recipe.stepGroups.flatMap(({ title, steps }) => steps.map((step) => ({ title, step })))
  const position = Math.min(index, steps.length || 1)
  const step = steps[position - 1]
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const editable = canEdit(state)
  const settings = step?.step.segments.flatMap((segment) => segment.kind === 'tm' ? [segment.setting] : []) ?? []
  const checklist = useChecklist(recipe.id, recipe.ingredientGroups)
  const portions = usePortions(recipe)
  const clock = useTimers(recipe.id)
  const reduced = useReducedMotion()
  const previous = useRef(position)
  const content = useRef<HTMLDivElement>(null)
  const touch = useRef<{ x: number; y: number } | null>(null)
  const direction = position >= previous.current ? 1 : -1
  const navigate = useCallback((delta: number) => {
    const next = position + delta
    if (next > 0 && next <= steps.length) location.hash = cookHref(recipe.id, next)
  }, [position, recipe.id, steps.length])
  useWakeLock()

  useEffect(() => {
    previous.current = position
    content.current?.scrollTo(0, 0)
  }, [position])
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
        document.querySelector('[role="dialog"], [role="alertdialog"]') ||
        event.target instanceof Element && event.target.closest('input, textarea, [contenteditable], [role="checkbox"]')) return
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        navigate(event.key === 'ArrowRight' ? 1 : -1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate])

  function onPointerDown(event: PointerEvent) {
    touch.current = event.pointerType === 'touch' && !(event.target instanceof Element && event.target.closest('button, .tm-pill'))
      ? { x: event.clientX, y: event.clientY } : null
  }
  function onPointerUp(event: PointerEvent) {
    const start = touch.current
    touch.current = null
    if (!start) return
    const dx = event.clientX - start.x
    if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(event.clientY - start.y) * 1.5) navigate(dx < 0 ? 1 : -1)
  }
  async function finish() {
    if (!await store.recordCooking(recipe.id, today())) return
    checklist.reset()
    portions.reset()
    location.hash = recipeHref(recipe.id)
  }

  return <main className="cooking">
    <header className="cook-top"><div className="cook-width cook-toolbar">
      <a className="button quiet icon-button" href={recipeHref(recipe.id)} aria-label="Wróć do przepisu"><ArrowLeft size={22} /></a>
      <p className="cook-recipe-title recipe-title" lang={recipe.lang}>{recipe.title}</p>
      <Dialog.Root>
        <Dialog.Trigger className="button secondary ingredients-trigger"><ClipboardList size={18} aria-hidden="true" /> Składniki</Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Backdrop className="backdrop" />
          <Dialog.Popup className="ingredients-sheet">
            <div className="sheet-heading"><Dialog.Title>Składniki</Dialog.Title><Dialog.Close className="button quiet icon-button" aria-label="Zamknij składniki"><X size={22} /></Dialog.Close></div>
            <div className="sheet-content">
              <Portions portions={portions} />
              <Ingredients recipe={portions.recipe} checklist={checklist} step={step?.step} />
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div></header>
    <PreviewBanner store={store} />
    <div ref={content} className="cook-scroll" onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerCancel={() => { touch.current = null }}>
      <div className="cook-width cook-body">
        {step ? <>
          <div className="cook-progress">
            <h1 className="tabular-nums" aria-live="polite">Krok {position} z {steps.length}</h1>
            <progress value={position} max={steps.length} aria-label="Postęp gotowania" />
            {portions.changed && recipe.servings && portions.recipe.servings && <p className="cook-amount muted tabular-nums">
              Gotujesz <span lang={recipe.lang}>{servingsLabel(portions.recipe.servings, { accusative: true })}</span> zamiast {recipe.servings.amount.toLocaleString('pl')}. Ilości i czasy w krokach są z oryginału.
            </p>}
          </div>
          <AnimatePresence initial={false} mode="wait">
            <motion.div key={position} lang={recipe.lang} className="cook-step"
              initial={reduced ? false : { opacity: 0, x: direction * 18 }} animate={{ opacity: 1, x: 0 }}
              exit={reduced ? undefined : { opacity: 0, x: -direction * 12 }}
              transition={{ duration: reduced ? 0 : 0.09, ease: 'easeOut' }}>
              {step.title && <h2>{step.title}</h2>}
              <p><StepContent step={step.step} onTimer={clock.start} /></p>
              {settings.length > 0 && <SettingsCard settings={settings} onTimer={clock.start} />}
            </motion.div>
          </AnimatePresence>
        </> : <StandIn icon={<ClipboardList />} title="Brak kroków przygotowania"><a className="button secondary" href={recipeHref(recipe.id)}>Wróć do przepisu</a></StandIn>}
      </div>
    </div>
    {step && <footer className="cook-footer"><div className="cook-width">
      {clock.timers.length > 0 && <section className="timer-tray" aria-label="Minutniki">
        {clock.timers.map(({ id, end, label }) => <div className="timer-card" key={id}>
          {end > clock.now ? <Timer size={19} aria-hidden="true" /> : <Bell size={19} aria-hidden="true" />}
          <span className="timer-text"><span>{label}</span><strong className="tabular-nums" role={end <= clock.now ? 'status' : 'timer'}>{end > clock.now ? countdown(end, clock.now) : 'Czas minął'}</strong></span>
          <button className="button quiet icon-button" aria-label={'Usuń minutnik: ' + label} onClick={() => clock.remove(id)}><X size={17} /></button>
        </div>)}
      </section>}
      <div className="cook-controls">
        <button className="button secondary" disabled={position === 1} onClick={() => navigate(-1)}><ArrowLeft size={21} aria-hidden="true" /> Wstecz</button>
        {position === steps.length
          ? editable ? <Confirmation trigger={<><Check size={21} aria-hidden="true" /> Gotowe!</>} title="Ugotowane dzisiaj?"
            description={portions.changed ? 'Dodamy dzisiejszą datę do historii, wyczyścimy listę składników i przywrócimy ilości z przepisu.'
              : 'Dodamy dzisiejszą datę do historii i wyczyścimy listę składników.'} action="Ugotowane" onConfirm={finish} />
            : <a className="button primary" href={recipeHref(recipe.id)}><Check size={21} aria-hidden="true" /> Gotowe!</a>
          : <button className="button primary" onClick={() => navigate(1)}>Dalej <ArrowRight size={21} aria-hidden="true" /></button>}
      </div>
    </div></footer>}
  </main>
}
