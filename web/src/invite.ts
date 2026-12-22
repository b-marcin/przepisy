import type { ProfileId } from '../../shared/recipe'
import { decodeBase64, encodeBase64 } from './base64'
import { isProfileId, record } from './profiles'
import { isRepositoryName } from './source'

export interface Invite { v: 1; repo: string; token: string; profile: ProfileId }

export const inviteHref = (payload: string) => '#/zaproszenie/' + payload

export function encodeInvite(invite: Invite): string {
  return encodeBase64(JSON.stringify(invite)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function decodeInvite(payload: string): Invite | null {
  if (!payload || /[^A-Za-z0-9_-]/.test(payload)) return null
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(decodeBase64(base64))
    if (encodeBase64(text).replace(/=+$/, '') !== base64) return null
    const value: unknown = JSON.parse(text)
    if (!record(value) || value.v !== 1 || !isRepositoryName(value.repo) ||
      typeof value.token !== 'string' || !value.token || /\s/.test(value.token) || !isProfileId(value.profile)) return null
    return { v: 1, repo: value.repo, token: value.token, profile: value.profile }
  } catch {
    return null
  }
}

export function inviteUrl(invite: Invite, base = location.origin + location.pathname): string {
  return base + inviteHref(encodeInvite(invite))
}

export function tokenTemplateUrl(owner: string, name: string): string {
  const url = new URL('https://github.com/settings/personal-access-tokens/new')
  url.search = new URLSearchParams({
    name: Array.from(`Przepisy ${name}`).slice(0, 40).join(''),
    description: `Dostęp do biblioteki przepisów dla ${name}`,
    target_name: owner,
    expires_in: 'none',
    contents: 'write',
  }).toString()
  return url.href
}
