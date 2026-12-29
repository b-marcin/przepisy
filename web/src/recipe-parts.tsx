import { Checkbox } from '@base-ui/react/checkbox'
import { NumberField } from '@base-ui/react/number-field'
import { Check, Clock3, Gauge, Minus, Plus, RotateCcw, SlidersHorizontal, Thermometer, Wheat, Zap, type LucideIcon } from 'lucide-react'
import { Fragment, useId, useMemo, useState } from 'react'
import type { Recipe, Step, TmSetting } from '../../shared/recipe'
import { CopyList } from './copy-list'
import { detectDurations, durationLabel, matchesIngredient } from './food'
import { readLocal, writeLocal } from './local'
import { scaleRecipe, servingsLabel, stepAmount } from './portions'
import { ingredientText } from './shopping'
import { cn } from './ui'

export function useChecklist(id: Recipe['id'], groups?: Recipe['ingredientGroups']) {
  const key = 'przepisy:ingredients:' + id
  function entry(position: string) {
    const [group, index] = position.split(':').map(Number)
    const item = groups?.[group]?.items[index]
    if (!item) return position
    // Use FNV-1a on the unscaled line so a replacement loses its check without storing recipe text.
    const line = JSON.stringify([item.text, item.note])
    let hash = 0x811c9dc5
    for (let i = 0; i < line.length; i++) hash = Math.imul(hash ^ line.charCodeAt(i), 0x01000193)
    return position + '|' + (hash >>> 0).toString(36)
  }
  const [entries, setEntries] = useState<string[]>(() => {
    const saved = readLocal(key)
    if (!Array.isArray(saved)) return []
    // Older checklists contain only positions. Bind them to the first version we see.
    return saved.filter(item => typeof item === 'string').map(value => value.includes('|') ? value : entry(value))
  })
  const checked = entries.flatMap(value => {
    const [position] = value.split('|', 1)
    return value === entry(position) ? [position] : []
  })
  function write(next: string[]) {
    const updated = next.map(entry)
    if (updated.length) writeLocal(key, updated)
    else localStorage.removeItem(key)
    setEntries(updated)
  }
  return { checked, change: (id: string, value: boolean) =>
    write(value ? [...checked, id] : checked.filter((item) => item !== id)), reset: () => write([]) }
}

const amountKey = (id: Recipe['id']) => 'przepisy:amount:' + id

function readAmount(id: Recipe['id']) {
  const saved = readLocal(amountKey(id))
  return typeof saved === 'number' && Number.isFinite(saved) && saved > 0 ? saved : null
}

/** The recipe scaled to the amount this device is cooking it for. */
export function cookedRecipe(recipe: Recipe) {
  return scaleRecipe(recipe, readAmount(recipe.id) ?? recipe.servings?.amount ?? 0)
}

export function usePortions(recipe: Recipe) {
  const own = recipe.servings?.amount ?? 0
  const [chosen, setChosen] = useState(() => readAmount(recipe.id))
  const amount = chosen ?? own
  const scaled = useMemo(() => scaleRecipe(recipe, amount), [recipe, amount])
  function write(next: number | null) {
    if (next === null || next === own) localStorage.removeItem(amountKey(recipe.id))
    else writeLocal(amountKey(recipe.id), next)
    setChosen(next === own ? null : next)
  }
  return { original: recipe, recipe: scaled, changed: scaled !== recipe, change: write, reset: () => write(null) }
}

export function Portions({ portions: { original, recipe, changed, change, reset } }: { portions: ReturnType<typeof usePortions> }) {
  const id = useId()
  if (!original.servings?.amount || !recipe.servings) return null
  const own = original.servings.amount
  const { amount, unit } = recipe.servings
  return <div className="portions">
    <div className="portions-heading">
      <label htmlFor={id}>Ile gotujesz?</label>
      {changed && <span className="muted tabular-nums">Przepis na <span lang={recipe.lang}>{servingsLabel(original.servings, { accusative: true })}</span></span>}
    </div>
    <div className="portions-controls">
      <NumberField.Root id={id} value={amount} min={0} locale="pl" format={{ maximumFractionDigits: 2, useGrouping: false }}
        onValueChange={(value, { direction }) => {
          // An empty or zero field keeps the last valid amount, which the field shows again on blur.
          if (direction) change(stepAmount(amount, direction, own))
          else if (value) change(value)
        }}>
        <NumberField.Group className="portions-field">
          <NumberField.Decrement className="button quiet icon-button" aria-label="Mniej" disabled={stepAmount(amount, -1, own) === amount}><Minus size={18} aria-hidden="true" /></NumberField.Decrement>
          <NumberField.Input className="portions-input tabular-nums" inputMode="decimal" aria-roledescription="pole liczbowe" />
          <NumberField.Increment className="button quiet icon-button" aria-label="Więcej"><Plus size={18} aria-hidden="true" /></NumberField.Increment>
        </NumberField.Group>
      </NumberField.Root>
      <span className="portions-unit" lang={recipe.lang}>{unit}</span>
      {changed && <button type="button" className="button quiet" onClick={reset}>Przywróć</button>}
    </div>
    {changed && <p className="muted">Ilości w krokach, czasy i temperatury są z oryginału. Sprawdź też, czy wszystko zmieści się w naczyniu.</p>}
  </div>
}

const smallIngredientImage = '/t_web_ingredient_48x48/'
const largeIngredientImage = '/t_web_shared_recipe_221x240/'

function IngredientPicture({ icon }: { icon?: string | null }) {
  const srcSet = icon?.includes(smallIngredientImage)
    ? icon + ' 1x, ' + icon.replace(smallIngredientImage, largeIngredientImage) + ' 3x'
    : undefined
  return <span className="ingredient-picture" aria-hidden="true">
    {icon && <img key={icon} src={icon} srcSet={srcSet} alt="" width={32} height={32} loading="lazy" decoding="async"
      referrerPolicy="no-referrer" onError={(event) => { event.currentTarget.hidden = true }} />}
  </span>
}

function remainingIngredients(recipe: Recipe, checked: Set<string>) {
  const groups = recipe.ingredientGroups.flatMap(({ title, items }, group) => {
    const lines = items.flatMap(({ text, note }, index) =>
      checked.has(group + ':' + index) ? [] : ['• ' + ingredientText({ text, note })])
    return lines.length ? [[title, ...lines].filter(Boolean).join('\n')] : []
  })
  return groups.length ? [recipe.title, ...groups].join('\n\n') : ''
}

export function Ingredients({ recipe, checklist, step }: {
  recipe: Recipe; checklist: ReturnType<typeof useChecklist>; step?: Step
}) {
  const checkedIds = new Set(checklist.checked)
  const remaining = remainingIngredients(recipe, checkedIds)
  const count = recipe.ingredientGroups.reduce((sum, { items }) => sum + items.length, 0)
  const hasPictures = recipe.ingredientGroups.some(({ items }) => items.some(({ icon }) => Boolean(icon)))
  const selected = recipe.ingredientGroups.reduce((sum, { items }, group) =>
    sum + items.filter((_, index) => checkedIds.has(group + ':' + index)).length, 0)
  return <>
    <div className="ingredients-meter">
      <span className="tabular-nums" aria-label={selected + ' z ' + count + ' składników'}>{selected}/{count}</span>
      <CopyList kind="recipe" text={remaining} />
      <button className="button quiet" onClick={checklist.reset} disabled={!selected}><RotateCcw size={15} aria-hidden="true" /> Wyczyść</button>
    </div>
    {recipe.ingredientGroups.map(({ title, items }, group) => <div key={group} className="ingredient-group">
      {title && <h3 lang={recipe.lang}>{title}</h3>}
      <ul lang={recipe.lang}>
        {items.map((ingredient, index) => {
          const id = group + ':' + index
          const checked = checkedIds.has(id)
          const highlighted = step && matchesIngredient(ingredient, step)
          const label = 'ingredient-' + id
          return <li key={id} className={cn('ingredient', checked && 'is-checked', highlighted && 'is-highlighted')}>
            <label id={label}>
              <Checkbox.Root checked={checked} onCheckedChange={(value) => checklist.change(id, value)}
                className="checkbox" aria-labelledby={label}>
                <Checkbox.Indicator><Check size={14} strokeWidth={2.5} /></Checkbox.Indicator>
              </Checkbox.Root>
              {hasPictures && <IngredientPicture icon={ingredient.icon} />}
              <span>{ingredient.text}{ingredient.note && <small>{ingredient.note}</small>}</span>
            </label>
          </li>
        })}
      </ul>
    </div>)}
  </>
}

interface SettingPart {
  key: string
  label: string
  icon: LucideIcon
  lang?: 'pl'
  prefix?: string
}

function settingParts(setting: TmSetting): SettingPart[] {
  const parts: SettingPart[] = []
  if (setting.durationSec !== null) parts.push({
    key: 'duration', icon: Clock3, label: durationLabel(setting.durationSec), lang: 'pl',
  })
  if (setting.temperature !== null) parts.push({
    key: 'temperature', icon: Thermometer, label: setting.temperature, prefix: 'Temperatura', lang: 'pl',
  })
  if (setting.speed !== null) parts.push({
    key: 'speed', icon: Gauge, lang: 'pl', prefix: 'Obroty',
    label: setting.speed === 'spoon' ? 'łyżka' : setting.speed,
  })
  if (setting.reverse) parts.push({ key: 'reverse', icon: RotateCcw, label: 'wsteczne', lang: 'pl' })
  if (setting.mode === 'dough') parts.push({ key: 'mode', icon: Wheat, label: 'Ciasto', lang: 'pl' })
  else if (setting.mode === 'turbo') parts.push({ key: 'mode', icon: Zap, label: 'Turbo', lang: 'pl' })
  else if (setting.mode !== null) parts.push({ key: 'mode', icon: SlidersHorizontal, label: setting.raw })
  return parts
}

function TmSettingPill({ setting, onTimer }: {
  setting: TmSetting
  onTimer?: (seconds: number, label: string) => void
}) {
  const parts = settingParts(setting)
  if (!parts.length) return <span className="tm-raw">{setting.raw}</span>
  const seconds = setting.durationSec
  return <span className="tm-pill inline-flex whitespace-nowrap tabular-nums">
    {parts.map((part) => part.key === 'duration' && onTimer && seconds !== null && seconds > 0
      ? <button key={part.key} type="button" className="tm-part tm-time" lang="pl"
        aria-label={'Uruchom minutnik: ' + part.label} onClick={() => onTimer(seconds, part.label)}>
        <Clock3 size={16} aria-hidden="true" />{part.label}
      </button>
      : <TmSettingValue key={part.key} part={part} />)}
  </span>
}

function TmSettingValue({ part: { icon: Icon, label, lang, prefix }, size = 16 }: { part: SettingPart; size?: number }) {
  return <span className="tm-part" lang={lang}>
    {prefix && <span className="sr-only">{prefix} </span>}
    <Icon size={size} aria-hidden="true" />{label}
  </span>
}

export function TmSettingValues({ setting }: { setting: TmSetting }) {
  const parts = settingParts(setting)
  return <span className="tm-large tabular-nums">
    {parts.length ? parts.map((part) => <TmSettingValue key={part.key} part={part} size={24} />) : setting.raw}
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

const followsPill = /^[.,;)]+/u
const repetitions = /(?:^|\/)\s*(\d+\s*(?:times?|razy|raz|mal))(?=\s*(?:\/|$))/iu

export function StepContent({ step, onTimer }: { step: Step; onTimer?: (seconds: number, label: string) => void }) {
  return <>{step.segments.map((segment, index) => {
    if (segment.kind === 'text') {
      const text = step.segments[index - 1]?.kind === 'tm' ? segment.text.replace(followsPill, '') : segment.text
      if (!text) return null
      return onTimer ? <StepText key={index} text={text} onTimer={onTimer} /> : <Fragment key={index}>{text}</Fragment>
    }
    const next = step.segments[index + 1]
    const mark = next?.kind === 'text' ? next.text.match(followsPill)?.[0] : undefined
    const repeat = segment.setting.mode === 'turbo' ? segment.setting.raw.match(repetitions)?.[1] : undefined
    return <span key={index} className="tm-run inline-flex whitespace-nowrap">
      <TmSettingPill setting={segment.setting} onTimer={onTimer} />
      {(repeat || mark) && <span>{repeat && '\u00a0(' + repeat + ')'}{mark}</span>}
    </span>
  })}</>
}
