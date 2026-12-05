import { promisifyRequest } from 'idb-keyval'
import type { ProfileId } from '../../shared/recipe'
import { database } from './library-cache'
import { isProfileId, record } from './profiles'

export interface Connection { token: string; repo: string }
export interface Device { connection: Connection | null; profile: ProfileId | null }

const connectionKey = 'przepisy:connection'
const profileKey = 'przepisy:device-profile'

export function sameDevice(a: Device, b: Device) {
  return a.profile === b.profile && a.connection?.repo === b.connection?.repo && a.connection?.token === b.connection?.token
}

function readValue(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') } catch { return null }
}

export function readDevice(): Device {
  const saved = readValue(connectionKey)
  const connection = record(saved) && typeof saved.token === 'string' && typeof saved.repo === 'string'
    ? { token: saved.token, repo: saved.repo } : null
  // Older connections stored the profile separately. Fixture-only devices still do.
  const profile = record(saved) && 'profile' in saved ? saved.profile : readValue(profileKey)
  return { connection, profile: isProfileId(profile) ? profile : null }
}

export function saveDevice({ connection, profile }: Device) {
  if (connection) {
    localStorage.setItem(connectionKey, JSON.stringify({ ...connection, profile }))
    localStorage.removeItem(profileKey)
  } else {
    if (profile) localStorage.setItem(profileKey, JSON.stringify(profile))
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
