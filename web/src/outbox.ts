import { get, update } from 'idb-keyval'
import type { ProfileChange, RecipeList, UserData } from '../../shared/recipe'
import { database } from './library-cache'

export type Write =
  | { kind: 'user'; data: UserData; patch?: UserPatch; cooks?: CookingEvent[] }
  | { kind: 'list'; data: RecipeList; operations?: ListOperation[] }
  | { kind: 'delete'; sha?: string }
  | { kind: 'profiles'; changes: ProfileChange[] }

type Entry = { revision: string; write: Write }
type Queue = Map<string, Entry[]>

function combine(previous: Write, next: Write): Write {
  if (previous.kind === 'profiles' && next.kind === 'profiles') {
    return { kind: 'profiles', changes: [...previous.changes, ...next.changes] }
  }
  if (previous.kind === 'user' && next.kind === 'user' && next.patch) {
    return {
      kind: 'user', data: applyUserChanges(previous.data, next),
      patch: previous.patch && { ...previous.patch, ...next.patch },
      cooks: [...previous.cooks ?? [], ...next.cooks ?? []],
    }
  }
  if (previous.kind === 'list' && next.kind === 'list' && next.operations) {
    return {
      kind: 'list', data: applyListOperations(previous.data, next),
      operations: previous.operations && [...previous.operations, ...next.operations],
    }
  }
  return next
}

export type UserPatch = Partial<Pick<UserData, 'favorite' | 'note' | 'rating'>>
export type CookingEvent = { id: string; date: string }

export function appendCooking(base: UserData, cooks: readonly CookingEvent[]): UserData {
  const ids = new Set(base.cookingEventIds)
  const cookedOn = [...base.cookedOn]
  for (const event of cooks) {
    if (ids.has(event.id)) continue
    ids.add(event.id)
    cookedOn.push(event.date)
  }
  return { ...base, cookedOn, cookingEventIds: [...ids] }
}

export function applyUserChanges(base: UserData | undefined, write: Extract<Write, { kind: 'user' }>) {
  if (!base || !write.patch) return write.data
  const data = { ...base, ...write.patch, updatedAt: write.data.updatedAt }
  return write.cooks?.length ? appendCooking(data, write.cooks) : data
}

type ListOperation = { title: string; recipeIds?: RecipeList['recipeIds'] } | { recipe: UserData['id']; included: boolean }
export type ListWrite = Extract<Write, { kind: 'list' }>

export function applyListOperations(base: ListWrite['data'], write: ListWrite) {
  if (!write.operations) return write.data
  let title = base.title
  let ids = new Set(base.recipeIds)
  for (const op of write.operations) {
    if ('title' in op) {
      title = op.title
      if (op.recipeIds) ids = new Set(op.recipeIds)
    } else if (op.included) ids.add(op.recipe)
    else ids.delete(op.recipe)
  }
  return { ...base, title, recipeIds: [...ids], updatedAt: write.data.updatedAt }
}

function append(queue: Queue, path: string, entry: Entry) {
  queue.set(path, [...(queue.get(path) ?? []), entry])
}

export class Outbox {
  private readonly key: string
  private committed: Queue = new Map()
  private staging = new Map<string, Entry & { path: string }>()
  private serial = Promise.resolve()

  constructor(namespace: string) {
    this.key = 'outbox:' + namespace
  }

  private run(task: () => Promise<void>) {
    const operation = this.serial.then(task)
    this.serial = operation.catch(() => {})
    return operation
  }

  settle() { return this.serial }

  load(legacy?: Map<string, Write>) {
    return this.run(async () => {
      if (legacy?.size) {
        await update<Queue>(this.key, (current) => current ?? new Map(
          [...legacy].map(([path, write]) => [path, [{ revision: crypto.randomUUID(), write }]]),
        ), database)
      }
      this.committed = await get<Queue>(this.key, database) ?? new Map()
    })
  }

  private async change(apply: (queue: Queue) => void) {
    let saved: Queue = new Map()
    await update<Queue>(this.key, (queue = new Map()) => {
      apply(queue)
      saved = queue
      return queue
    }, database)
    this.committed = saved
  }

  enqueue(path: string, write: Write) {
    const entry = { revision: crypto.randomUUID(), write }
    this.staging.set(entry.revision, { ...entry, path })
    return this.run(async () => {
      try { await this.change(queue => append(queue, path, entry)) }
      finally { this.staging.delete(entry.revision) }
    })
  }

  get saving() { return new Set([...this.staging.values()].map(item => item.path)) }

  view() {
    const queue = new Map(this.committed)
    for (const entry of this.staging.values()) append(queue, entry.path, entry)
    return new Map([...queue].map(([path, entries]) => [path, entries.map(item => item.write).reduce(combine)]))
  }

  revision(path: string) { return this.committed.get(path)?.at(-1)?.revision }

  // Each prefix is a version that the sender could have submitted before the next edit.
  *listRevisions(path: string): Generator<{ revision: string; write: ListWrite }> {
    let combined: Write | undefined
    for (const { revision, write } of this.committed.get(path) ?? []) {
      if (write.kind !== 'list') return
      combined = combined ? combine(combined, write) : write
      if (combined.kind === 'list') yield { revision, write: combined }
    }
  }

  /** Drops the revisions up to `revision`. `sha` is the version they produced, which a deletion queued in the meantime refers to. */
  acknowledge(path: string, revision: string, sha?: string) {
    return this.run(() => this.change(queue => {
      const entries = queue.get(path) ?? []
      const index = entries.findIndex(item => item.revision === revision)
      if (index < 0) return
      const later = entries.slice(index + 1)
      if (!later.length) queue.delete(path)
      else queue.set(path, later.map(entry =>
        sha && entry.write.kind === 'delete' ? { ...entry, write: { kind: 'delete', sha } } : entry))
    }))
  }
}
