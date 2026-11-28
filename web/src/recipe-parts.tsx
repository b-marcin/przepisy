import { Checkbox } from '@base-ui/react/checkbox'
import { Check, Clock3, Gauge, RotateCcw, Thermometer, Wheat } from 'lucide-react'
import { useState } from 'react'
import type { Recipe, Step, TmSetting } from '../../shared/recipe'
import { detectDurations, durationLabel, matchesIngredient } from './food'
import { cn } from './ui'

export function readLocal<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback }
  catch { return fallback }
}

export function useChecklist(id: Recipe['id']) {
  const key = 'przepisy:ingredients:' + id
  const [checked, setChecked] = useState<string[]>(() => readLocal(key, []))
  function write(next: string[]) {
    localStorage.setItem(key, JSON.stringify(next))
    setChecked(next)
  }
  return { checked, change: (id: string, value: boolean) =>
    write(value ? [...checked, id] : checked.filter((item) => item !== id)), reset: () => write([]) }
}

export function Ingredients({ recipe, checklist, step }: {
  recipe: Recipe; checklist: ReturnType<typeof useChecklist>; step?: Step
}) {
  const count = recipe.ingredientGroups.reduce((sum, { items }) => sum + items.length, 0)
  const selected = recipe.ingredientGroups.reduce((sum, { items }, group) =>
    sum + items.filter((_, index) => checklist.checked.includes(group + ':' + index)).length, 0)
  return <>
    <div className="ingredients-meter">
      <span className="tabular-nums" aria-label={selected + ' z ' + count + ' składników'}>{selected}/{count}</span>
      <button className="button quiet" onClick={checklist.reset} disabled={!selected}><RotateCcw size={15} aria-hidden="true" /> Wyczyść</button>
    </div>
    {recipe.ingredientGroups.map(({ title, items }, group) => <div key={group} className="ingredient-group">
      {title && <h3 lang={recipe.lang}>{title}</h3>}
      <ul lang={recipe.lang}>
        {items.map((ingredient, index) => {
          const id = group + ':' + index
          const checked = checklist.checked.includes(id)
          const highlighted = step && matchesIngredient(ingredient, step)
          const label = 'ingredient-' + id
          return <li key={id} className={cn('ingredient', checked && 'is-checked', highlighted && 'is-highlighted')}>
            <label id={label}>
              <Checkbox.Root checked={checked} onCheckedChange={(value) => checklist.change(id, value)}
                className="checkbox" aria-labelledby={label}>
                <Checkbox.Indicator><Check size={14} strokeWidth={2.5} /></Checkbox.Indicator>
              </Checkbox.Root>
              <span>{ingredient.text}{ingredient.note && <small>{ingredient.note}</small>}</span>
            </label>
          </li>
        })}
      </ul>
    </div>)}
  </>
}

const modes: Record<NonNullable<TmSetting['mode']>, string> = { dough: 'Ciasto', turbo: 'Turbo', steam: 'Para', other: 'Program' }

function Setting({ setting, onTimer }: { setting: TmSetting; onTimer?: (seconds: number, label: string) => void }) {
  if (!onTimer) return <span className="setting-inline tabular-nums">{setting.raw}</span>
  const { durationSec, temperature, speed, reverse, mode } = setting
  const duration = durationSec ? durationLabel(durationSec) : null
  return <span className="setting-group tabular-nums">
    {durationSec && duration && <button type="button" className="time-chip" aria-label={'Uruchom minutnik: ' + duration} onClick={() => onTimer(durationSec, duration)} lang="pl"><Clock3 size={19} aria-hidden="true" />{duration}</button>}
    {temperature && <span className="setting-pill" title="Temperatura"><Thermometer size={19} aria-hidden="true" />{temperature}</span>}
    {speed && <span className="setting-pill" lang="pl"><Gauge size={19} aria-hidden="true" />{speed === 'spoon' ? 'Łyżka' : 'Obr. ' + speed}</span>}
    {reverse && <span className="setting-pill" lang="pl"><RotateCcw size={19} aria-hidden="true" />Wstecz</span>}
    {mode && <span className="setting-pill" lang="pl"><Wheat size={19} aria-hidden="true" />{modes[mode]}</span>}
    {(!duration && !temperature && !speed && !reverse && !mode || /\b(?:times|razy|mal)\b/i.test(setting.raw)) &&
      <span className="setting-inline">{setting.raw}</span>}
  </span>
}

function StepText({ text, onTimer }: { text: string; onTimer: (seconds: number, label: string) => void }) {
  let offset = 0
  return <>{detectDurations(text).map((duration) => {
    const before = text.slice(offset, duration.index)
    offset = duration.index + duration.text.length
    return <span key={duration.index}>{before}<button type="button" className="time-chip inline-time" aria-label={'Uruchom minutnik: ' + durationLabel(duration.seconds)}
      onClick={() => onTimer(duration.seconds, durationLabel(duration.seconds))}><Clock3 size={17} aria-hidden="true" />{duration.text}</button></span>
  })}{text.slice(offset)}</>
}

export function StepContent({ step, onTimer }: { step: Step; onTimer?: (seconds: number, label: string) => void }) {
  return <>{step.segments.map((segment, index) => segment.kind === 'tm'
    ? <Setting key={index} setting={segment.setting} onTimer={onTimer} />
    : onTimer ? <StepText key={index} text={segment.text} onTimer={onTimer} /> : segment.text)}</>
}
