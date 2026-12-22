import type { ProfileId, RecipeList } from '../../shared/recipe'
import type { Catalogue } from './catalogue'
import type { ListWrite, Write } from './outbox'
import { listPath, listWithTitle } from './profiles'

type Version = { revision: string; write: ListWrite }

/** The next thing to do for one path. `through` is the last revision it covers, and all of them when absent. */
export type SendStep =
  | { path: string; write: Write; through?: string }
  | { path: string; received: string }

export interface SendPlan {
  next?: SendStep
  /** Lists that need the user's decision, by path. */
  conflicts: ReadonlyMap<string, string>
}

function sameList(a: RecipeList, b: RecipeList) {
  return a.id === b.id && a.title === b.title && a.createdAt === b.createdAt && a.updatedAt === b.updatedAt &&
    a.recipeIds.length === b.recipeIds.length && a.recipeIds.every((id, i) => id === b.recipeIds[i])
}

const setsTitle = (write: ListWrite) => !write.operations || write.operations.some(op => 'title' in op)

/** Break a cycle of swapped titles with an intermediate name the user actually chose. */
function breakTitleCycle(waiting: ReadonlyMap<string, string>, lists: readonly RecipeList[], versions: (path: string) => Iterable<Version>) {
  for (const [path, owner] of waiting) {
    const seen = new Set<string>()
    let next: string | undefined = owner
    while (next && next !== path && !seen.has(next)) {
      seen.add(next)
      next = waiting.get(next)
    }
    if (next !== path) continue
    for (const { revision, write } of versions(path)) {
      if (write.operations && setsTitle(write) && !listWithTitle(write.data.title, lists)) return { path, write, through: revision }
    }
  }
}

export function planSend(outbox: ReadonlyMap<string, Write>, catalogue: Catalogue, profile: ProfileId, { sendable, versions }: {
  sendable: (path: string) => boolean
  versions: (path: string) => Iterable<Version>
}): SendPlan {
  const lists = catalogue.lists.get(profile) ?? []
  const conflicts = new Map<string, string>()
  /** Paths whose title is taken, with the path of the list that holds it. */
  const waiting = new Map<string, string>()
  let next: SendStep | undefined
  let titled: SendStep | undefined

  for (const [path, write] of outbox) {
    const sha = catalogue.snapshot[path]
    const saved = lists.find(list => listPath(profile, list.id) === path)
    // A response can be lost before the sender records the SHA for a later edit or deletion.
    if (saved && (write.kind === 'list' && !write.operations || write.kind === 'delete' && sha !== write.sha)) {
      const received = [...versions(path)].find(version => sameList(saved, version.write.data))
      if (received) {
        if (sendable(path)) next ??= { path, received: received.revision }
        continue
      }
    }
    if (write.kind === 'delete' && sha && sha !== write.sha) {
      conflicts.set(path, 'Lista „' + (saved?.title ?? path) + '” zmieniła się na innym urządzeniu. Nie usunięto jej.')
      continue
    }
    if (write.kind === 'list' && write.operations && !sha) {
      conflicts.set(path, 'Lista „' + write.data.title + '” została usunięta na innym urządzeniu. Zachowano lokalną kopię.')
      continue
    }
    if (catalogue.invalid.has(path)) continue
    if (write.kind === 'list' && !write.operations && saved) {
      conflicts.set(path, 'Lista „' + write.data.title + '” ma inną wersję na innym urządzeniu. Zachowano lokalną kopię.')
      continue
    }
    if (!sendable(path)) continue
    if (write.kind !== 'list' || !setsTitle(write)) {
      next ??= { path, write }
      continue
    }
    const owner = listWithTitle(write.data.title, lists, write.data.id)
    if (owner) waiting.set(path, listPath(profile, owner.id))
    // Send titles last. A later list may reuse the temporary name needed to complete a swap.
    else titled ??= { path, write }
  }

  next ??= breakTitleCycle(waiting, lists, versions) ?? titled
  if (!next) for (const path of waiting.keys()) {
    const write = outbox.get(path)
    if (write?.kind === 'list') conflicts.set(path, 'Lista „' + write.data.title + '” już istnieje. Zmień nazwę lokalnej listy.')
  }
  return { next, conflicts }
}
