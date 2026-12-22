import type { ListId, Profile, ProfileId, Recipe, RecipeId, RecipeList, UserData } from '../../shared/recipe'
import type { Catalogue } from './catalogue'
import { applyListOperations, applyUserChanges, type Write } from './outbox'
import { activeProfiles, applyProfileChanges, isListId, profileFile, userPath } from './profiles'

export type SyncStatus =
  | { kind: 'idle' }
  | { kind: 'syncing' }
  | { kind: 'synced'; at: number }
  | { kind: 'pending' }
  | { kind: 'offline'; since: number }
  | { kind: 'rateLimited'; until: number }
  | { kind: 'authError' }
  | { kind: 'error'; message: string }

export interface LibraryState {
  catalogue: Catalogue | null
  /** Loaded photos by blob SHA, so they stay valid whichever catalogue refers to them. */
  photos: ReadonlyMap<string, Blob>
  deviceId: ProfileId | null
  previewId: ProfileId | null
  outbox: ReadonlyMap<string, Write>
  saving: ReadonlySet<string>
  saveError?: string
  profileConflict?: string
  listConflicts: ReadonlyMap<string, string>
  status: SyncStatus
}

export function deviceProfile(state: LibraryState) {
  return state.catalogue?.profiles?.find(({ id, archived }) => id === state.deviceId && !archived)
}

export function visibleProfiles(state: LibraryState): Profile[] {
  const own = deviceProfile(state)
  if (own?.role !== 'admin') return own ? [own] : []
  const active = activeProfiles(state.catalogue?.profiles ?? [])
  if (!state.outbox.has(profileFile)) return active
  const drafts = new Map(activeProfiles(profilesFor(state) ?? []).map(person => [person.id, person]))
  const available = active.filter(person => drafts.has(person.id))
  const visible = available.map(person => drafts.get(person.id)!)
  // The conflict flag is transient. Check the names themselves even on an offline restart.
  const names = new Set(visible.map(person => person.name.toLocaleLowerCase('pl')))
  return names.size === visible.length ? visible : available
}

export function viewingProfile(state: LibraryState) {
  return visibleProfiles(state).find(({ id }) => id === (state.previewId ?? state.deviceId)) ?? deviceProfile(state)
}

export function canEdit(state: LibraryState, profile = viewingProfile(state)?.id) {
  const own = deviceProfile(state)
  return !!own && own.id === profile && viewingProfile(state)?.id === own.id
}

export function canManageProfiles(state: LibraryState) {
  return deviceProfile(state)?.role === 'admin' && canEdit(state)
}

export function profilesFor(state: LibraryState) {
  const profiles = state.catalogue?.profiles
  const pending = state.outbox.get(profileFile)
  return profiles && pending?.kind === 'profiles'
    ? applyProfileChanges({ schema: 1, profiles }, pending.changes).profiles : profiles
}

export function pendingUser(state: LibraryState, id: RecipeId) {
  const profile = viewingProfile(state)
  const pending = profile && state.outbox.get(userPath(profile.id, id))
  return pending?.kind === 'user' ? pending.data : undefined
}

export function userFor(state: LibraryState, id: RecipeId, profile = viewingProfile(state)?.id): UserData {
  const pending = profile && state.outbox.get(userPath(profile, id))
  const saved = profile && state.catalogue?.users.get(profile)?.[id]
  return (pending?.kind === 'user' ? applyUserChanges(saved, pending) : saved) ?? {
    schema: 1, id, favorite: false, rating: null, note: '', cookedOn: [], updatedAt: '',
  }
}

export function recipePhoto({ catalogue, photos }: LibraryState, { image }: Recipe): { blob?: Blob } | undefined {
  const sha = image && catalogue?.snapshot[image.path]
  return sha ? { blob: photos.get(sha) } : undefined
}

export function listsFor(state: LibraryState, profile = viewingProfile(state)?.id): RecipeList[] {
  if (!profile) return []
  const lists = new Map<ListId, RecipeList>(state.catalogue?.lists.get(profile)?.map((list) => [list.id, list]))
  const prefix = 'profiles/' + profile + '/lists/'
  for (const [path, pending] of state.outbox) {
    if (!path.startsWith(prefix)) continue
    if (pending.kind === 'list') {
      const saved = lists.get(pending.data.id)
      lists.set(pending.data.id, saved ? applyListOperations(saved, pending) : pending.data)
    }
    if (pending.kind === 'delete' && !state.listConflicts.has(path)) {
      const id = path.slice(prefix.length, -5)
      if (isListId(id)) lists.delete(id)
    }
  }
  return [...lists.values()].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
}
