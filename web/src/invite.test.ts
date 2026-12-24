// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { decodeInvite, encodeInvite, inviteHref, inviteUrl, tokenTemplateUrl, type Invite } from './invite'
import { isProfileId } from './profiles'
import { parseRoute } from './router'

const profile = 'olek'
if (!isProfileId(profile)) throw new Error('Invalid fixture profile')
const invite: Invite = { v: 1, repo: 'Ala/przepisy-data', token: 'fixture-żółć🤍', profile }

describe('invite links', () => {
  it('round-trips UTF-8 in an unpadded URL-safe fragment', () => {
    const payload = encodeInvite(invite)
    expect(payload).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(decodeInvite(payload)).toEqual(invite)
    const url = new URL(inviteUrl(invite, 'https://example.com/przepisy/'))
    expect(url.pathname).toBe('/przepisy/')
    expect(url.search).toBe('')
    expect(url.hash).toBe(inviteHref(payload))
    expect(parseRoute(url.hash)).toEqual({ kind: 'invite', payload })
  })

  it.each(['', 'bad*', 'a', 'e30=', 'e30\n', 'e31', '_w', 'eyJ9'])('rejects malformed payload %j', (payload) => {
    expect(decodeInvite(payload)).toBeNull()
  })

  it.each([
    { v: 2 }, { v: '1' }, { repo: 'https://github.com/Ala/przepisy-data' }, { repo: 'Ala/' },
    { repo: 'Ala/p rzepisy' }, { repo: 'Ala/przepisy-data\n' }, { token: '' }, { token: 'abc\tdef' },
    { repo: 'Ala/..' }, { repo: 'Ala/.' }, { repo: '../przepisy' }, { repo: './przepisy' },
    { token: 42 }, { profile: 'Olek/../ala' }, { profile: 'olek\n' }, { profile: null },
  ])('rejects invalid fields %j', (changes) => {
    const data = new TextEncoder().encode(JSON.stringify({ ...invite, ...changes }))
    const payload = btoa(Array.from(data, (byte) => String.fromCharCode(byte)).join(''))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    expect(decodeInvite(payload)).toBeNull()
  })
})

it('prefills exactly the supported fine-grained token settings', () => {
  const name = 'Olek & żółć+🍋 ' + 'ł'.repeat(40)
  const url = new URL(tokenTemplateUrl('ala-org', name))
  expect(url.origin + url.pathname).toBe('https://github.com/settings/personal-access-tokens/new')
  expect(Array.from(url.searchParams)).toEqual([
    ['name', 'Przepisy Olek & żółć+🍋 ' + 'ł'.repeat(17)],
    ['description', `Dostęp do biblioteki przepisów dla ${name}`],
    ['target_name', 'ala-org'], ['expires_in', 'none'], ['contents', 'write'],
  ])
})
