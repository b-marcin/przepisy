import { promisifyRequest } from 'idb-keyval'
import type { ProfileId } from '../../shared/recipe'
import { database } from './library-cache'
import { readLocal, writeLocal } from './local'
import { isProfileId, record } from './profiles'

export interface Connection { token: string; repo: string }
export interface Device { connection: Connection | null; profile: ProfileId | null }

const connectionKey = 'przepisy:connection'
const profileKey = 'przepisy:device-profile'

export function sameDevice(a: Device, b: Device) {
  return a.profile === b.profile && a.connection?.repo === b.connection?.repo && a.connection?.token === b.connection?.token
}

export function readDevice(): Device {
  const saved = readLocal(connectionKey)
  const connection = record(saved) && typeof saved.token === 'string' && typeof saved.repo === 'string'
    ? { token: saved.token, repo: saved.repo } : null
  // Older connections stored the profile separately. Fixture-only devices still do.
  const profile = record(saved) && 'profile' in saved ? saved.profile : readLocal(profileKey)
  return { connection, profile: isProfileId(profile) ? profile : null }
}

export function saveDevice({ connection, profile }: Device) {
  if (connection) {
    writeLocal(connectionKey, { ...connection, profile })
    localStorage.removeItem(profileKey)
  } else {
    if (profile) writeLocal(profileKey, profile)
    else localStorage.removeItem(profileKey)
    localStorage.removeItem(connectionKey)
  }
}

export function subscribeDevice(listener: () => void) {
  function changed(event: StorageEvent) {
    if (event.storageArea === localStorage && (event.key === null || event.key === connectionKey || event.key === profileKey)) listener()
  }
  window.addEventListener('storage', changed)
  return () => window.removeEventListener('storage', changed)
}

export function withDeviceLock(change: () => void, signal?: AbortSignal): Promise<void> {
  if (navigator.locks) return navigator.locks.request(connectionKey, { signal }, change)
  // Where Web Locks are unavailable, an IndexedDB writer runs exclusively across tabs.
  return database('readwrite', async (store) => {
    await promisifyRequest(store.count(connectionKey))
    signal?.throwIfAborted()
    change()
  })
}
