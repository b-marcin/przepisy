import { Checkbox } from '@base-ui/react/checkbox'
import { Check, Clock3, Gauge, RotateCcw, SlidersHorizontal, Thermometer, Wheat, Zap, type LucideIcon } from 'lucide-react'
import { Fragment, useState } from 'react'
import type { Recipe, Step, TmSetting } from '../../shared/recipe'
import { CopyList } from './copy-list'
import { detectDurations, durationLabel, matchesIngredient } from './food'
import { ingredientText } from './shopping'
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
