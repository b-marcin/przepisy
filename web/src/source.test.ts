import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProfilesFile, RecipeId, UserData } from '../../shared/recipe'
import { applyProfileChanges, newProfileId, requireProfiles } from './profiles'
import { GitHubSource, RateLimitError } from './source'

const source = new GitHubSource({ token: 'token', repo: 'owner/recipes' })
const root = 'https://api.github.com/repos/owner/recipes'
const data: UserData = {
  schema: 1, id: 'r1' as RecipeId, note: 'Więcej mąki', favorite: true, rating: 4, cookedOn: [], updatedAt: '',
}
const response = (value: unknown, status = 200) => Response.json(value, { status })
const original = requireProfiles('{"schema":1,"profiles":[{"id":"ala","name":"Ala","role":"admin"},{"id":"olek","name":"Olek","role":"member"}]}')
const lucja = newProfileId('Łucja', new Set())
const addLucja = (file: ProfilesFile) => applyProfileChanges(file, [{ kind: 'add', id: lucja, name: 'Łucja' }])
const decodeBase64 = (value: string) => new TextDecoder().decode(Uint8Array.from(atob(value), (character) => character.charCodeAt(0)))
const profilesResponse = (file: ProfilesFile, sha: string) => response({
  sha, content: btoa(Array.from(new TextEncoder().encode(JSON.stringify(file)), (byte) => String.fromCharCode(byte)).join(''))
    .replace(/.{24}/g, '$&\r\n '),
})

afterEach(() => vi.unstubAllGlobals())

describe('GitHubSource', () => {
  it('pobiera migawkę w jednym żądaniu i pomija pozostałe pliki', async () => {
    const fetch = vi.fn().mockResolvedValue(response({ tree: [
      { type: 'blob', path: 'recipes/r1.json', sha: 'a' },
      { type: 'blob', path: 'images/r1.avif', sha: 'b' },
      { type: 'blob', path: 'profiles/ala/user/r1.json', sha: 'c' },
      { type: 'blob', path: 'user/r1.json', sha: 'legacy' },
      { type: 'blob', path: 'profiles.json', sha: 'profiles' },
      { type: 'blob', path: 'categories.json', sha: 'categories' },
      { type: 'tree', path: 'recipes', sha: 'd' },
      { type: 'blob', path: 'README.md', sha: 'e' },
    ] }))
    vi.stubGlobal('fetch', fetch)
    expect(await source.snapshot()).toEqual({ files: {
      'recipes/r1.json': 'a', 'images/r1.avif': 'b', 'profiles/ala/user/r1.json': 'c', 'profiles.json': 'profiles',
      'categories.json': 'categories',
    } })
    expect(fetch).toHaveBeenCalledExactlyOnceWith(root + '/git/trees/HEAD?recursive=1',
      expect.objectContaining({ headers: new Headers({ Authorization: 'Bearer token', Accept: 'application/vnd.github+json' }) }))
  })

  it('dekoduje dane Base64 z podziałem na wiersze', async () => {
    const fetch = vi.fn().mockResolvedValue(response({ content: 'AP8A\nAQ==' }))
    vi.stubGlobal('fetch', fetch)
    expect(await source.readBlob('abc')).toEqual(Uint8Array.of(0, 255, 0, 1))
    expect(fetch.mock.calls[0][0]).toBe(root + '/git/blobs/abc')
  })

  it.each([409, 422])('surfaces %i so the store can reapply the edit to fresh data', async (status) => {
    const fetch = vi.fn().mockResolvedValue(response({}, status))
    vi.stubGlobal('fetch', fetch)
    await expect(source.write('profiles/ala/user/r1.json', data, 'old')).rejects.toMatchObject({ status })
    expect(fetch).toHaveBeenCalledOnce()
    const body = JSON.parse(fetch.mock.calls[0][1].body)
    expect(body.sha).toBe('old')
    expect(JSON.parse(decodeBase64(body.content))).toEqual(data)
  })
})

describe('inviteProfiles', () => {
  it('reads the known file in one request', async () => {
    const fetch = vi.fn().mockResolvedValue(profilesResponse(original, 'profiles'))
    vi.stubGlobal('fetch', fetch)
    expect(await source.inviteProfiles()).toEqual(original)
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([root + '/contents/profiles.json'])
  })

  it('treats a malformed file as a stale invite', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ sha: 'abc', content: 'e30=' })))
    expect(await source.inviteProfiles()).toBeNull()
  })

  it.each([200, 404])('checks repository access after a missing file (repository HTTP %i)', async (status) => {
    const fetch = vi.fn().mockResolvedValueOnce(response({}, 404)).mockResolvedValueOnce(response({}, status))
    vi.stubGlobal('fetch', fetch)
    const result = source.inviteProfiles()
    if (status === 404) await expect(result).rejects.toMatchObject({ status: 404 })
    else expect(await result).toBeNull()
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([root + '/contents/profiles.json', root])
  })
})

describe('updateProfiles', () => {
  it('czyta i zapisuje wszystkie osoby z polskimi imionami przez Contents API', async () => {
    const before = applyProfileChanges(original, [{ kind: 'rename', id: original.profiles[1].id, name: 'Żaneta' }])
    const fetch = vi.fn().mockResolvedValueOnce(profilesResponse(before, 'latest'))
      .mockResolvedValueOnce(response({ content: { sha: 'saved' } }))
    vi.stubGlobal('fetch', fetch)
    const expected = addLucja(before)
    expect(await source.updateProfiles(addLucja)).toEqual({ sha: 'saved', file: expected })
    expect(fetch.mock.calls.map(([url, init]) => [url, init.method ?? 'GET'])).toEqual(
      ['GET', 'PUT'].map((method) => [root + '/contents/profiles.json', method]),
    )
    const { sha, content, message } = JSON.parse(fetch.mock.calls[1][1].body)
    expect(sha).toBe('latest')
    expect(message).toBe('Zaktualizuj profile')
    expect(decodeBase64(content)).toBe(JSON.stringify(expected, null, 2) + '\n')
  })

  it.each([409, 422])('po konflikcie %i ponownie czyta i zachowuje dodaną zdalnie osobę', async (status) => {
    const remote = applyProfileChanges(original, [{ kind: 'add', id: newProfileId('Ewa', new Set()), name: 'Ewa' }])
    const fetch = vi.fn().mockResolvedValueOnce(profilesResponse(original, 'first'))
      .mockResolvedValueOnce(response({}, status)).mockResolvedValueOnce(profilesResponse(remote, 'second'))
      .mockResolvedValueOnce(response({ content: { sha: 'saved' } }))
    vi.stubGlobal('fetch', fetch)
    expect(await source.updateProfiles(addLucja)).toEqual({ sha: 'saved', file: addLucja(remote) })
    const attempts = fetch.mock.calls.filter(([, init]) => init.method === 'PUT').map(([, init]) => JSON.parse(init.body))
    expect(fetch.mock.calls.map(([, init]) => init.method ?? 'GET')).toEqual(['GET', 'PUT', 'GET', 'PUT'])
    expect(attempts.map(({ sha }) => sha)).toEqual(['first', 'second'])
    expect(attempts.map(({ content }) => JSON.parse(decodeBase64(content)))).toEqual([
      addLucja(original), addLucja(remote),
    ])
  })

  it('kończy po trzech konfliktach', async () => {
    const fetch = vi.fn().mockImplementation(async (_url, init) => init.method === 'PUT'
      ? response({}, 409) : profilesResponse(original, 'latest'))
    vi.stubGlobal('fetch', fetch)
    await expect(source.updateProfiles(addLucja)).rejects.toHaveProperty('status', 409)
    expect(fetch.mock.calls.map(([, init]) => init.method ?? 'GET')).toEqual(['GET', 'PUT', 'GET', 'PUT', 'GET', 'PUT'])
  })

  it.each([404, 200])('nie zapisuje, gdy odczyt zwraca %i bez prawidłowego pliku', async (status) => {
    const fetch = vi.fn().mockResolvedValueOnce(response({ sha: 'latest', content: 'e30=' }, status))
    vi.stubGlobal('fetch', fetch)
    await expect(source.updateProfiles(addLucja)).rejects.toThrow('Plik profiles.json jest nieprawidłowy. Nic nie zapisano.')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('nie zapisuje zmiany, która usuwa osobę z odczytanego pliku', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(profilesResponse(original, 'latest'))
    vi.stubGlobal('fetch', fetch)
    await expect(source.updateProfiles((file) => {
      file.profiles.pop()
      return file
    })).rejects.toThrow('Nic nie zapisano.')
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

it.each([404, 409, 422])('reports delete failure %i without targeting another version', async status => {
  const fetch = vi.fn().mockResolvedValue(response({}, status))
  vi.stubGlobal('fetch', fetch)
  const path = 'profiles/ala/lists/aaaaaaaaaa.json'
  await expect(source.delete(path, 'old')).rejects.toMatchObject({ status })
  expect(fetch).toHaveBeenCalledOnce()
  const [url, init] = fetch.mock.calls[0]
  expect([url, init.method, JSON.parse(init.body).sha]).toEqual([root + '/contents/' + path, 'DELETE', 'old'])
})

it('uses the supplied tree and ETag on a 304', async () => {
  const tree = [{ type: 'blob', path: 'recipes/r1.json', sha: 'a' }]
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ tree }, { headers: { etag: '"tree"' } }))
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(Response.json({ tree: [] }))
  vi.stubGlobal('fetch', fetch)
  const previous = await source.snapshot()
  expect(previous).toEqual({ files: { 'recipes/r1.json': 'a' }, etag: '"tree"' })
  expect(await source.snapshot(previous)).toBe(previous)
  expect(fetch.mock.calls[1][1].headers.get('if-none-match')).toBe('"tree"')
  expect(await source.snapshot()).toEqual({ files: {} })
  expect(fetch.mock.calls[2][1].headers.has('if-none-match')).toBe(false)
})

it('rejects a 304 on a non-tree REST request', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 304 })))
  await expect(source.delete('profiles/ala/lists/aaaaaaaaaa.json', 'old')).rejects.toMatchObject({ status: 304 })
})

it('falls back to REST for the session when GraphQL access is denied', async () => {
  const source = new GitHubSource({ token: 'token', repo: 'owner/recipes' })
  const fetch = vi.fn()
    .mockResolvedValueOnce(response({ message: 'Resource not accessible' }, 403))
    .mockResolvedValueOnce(response({ content: 'dGV4dA==' }))
    .mockResolvedValueOnce(response({ content: 'b3RoZXI=' }))
  vi.stubGlobal('fetch', fetch)
  expect(await source.readTexts(['first'])).toEqual(new Map([['first', 'text']]))
  expect(await source.readTexts(['next'])).toEqual(new Map([['next', 'other']]))
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    'https://api.github.com/graphql', root + '/git/blobs/first', root + '/git/blobs/next',
  ])
})

it('waits until the HTTP date in Retry-After when the server sends an absolute time', async () => {
  const until = new Date(Date.now() + 180_000).toUTCString()
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, {
    status: 429, headers: { 'Retry-After': until },
  })))
  await expect(source.snapshot()).rejects.toMatchObject({ until: Date.parse(until) })
})

it('treats a bare HTTP 429 as throttling without spending the REST budget', async () => {
  const source = new GitHubSource({ token: 'token', repo: 'owner/recipes' })
  const fetch = vi.fn().mockImplementation(async () => new Response(null, { status: 429 }))
  vi.stubGlobal('fetch', fetch)
  await expect(source.readTexts(['first'])).rejects.toBeInstanceOf(RateLimitError)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('honours the longest limit even when another parallel blob read fails first', async () => {
  const source = new GitHubSource({ token: 'token', repo: 'owner/recipes' })
  const fetch = vi.fn()
    .mockResolvedValueOnce(response({ data: { repository: {} } }))
    .mockResolvedValueOnce(response({}, 404))
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '10' } }))
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '120' } }))
  vi.stubGlobal('fetch', fetch)
  const earliest = Date.now() + 120_000
  const error = await source.readTexts(['missing', 'short', 'long']).catch(error => error)
  expect(error).toBeInstanceOf(RateLimitError)
  expect(error.until).toBeGreaterThanOrEqual(earliest)
})

it('respects both a retry delay and a later reset for an exhausted budget', async () => {
  const reset = Math.floor(Date.now() / 1000) + 3600
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, {
    status: 403, headers: { 'Retry-After': '5', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) },
  })))
  await expect(source.snapshot()).rejects.toMatchObject({ until: reset * 1000 })
})

it('reads missing and truncated GraphQL results via REST and still tries GraphQL on the next read', async () => {
  const source = new GitHubSource({ token: 'token', repo: 'owner/recipes' })
  const fetch = vi.fn()
    .mockResolvedValueOnce(response({ data: { repository: {
      b0: { oid: 'first', text: 'text' }, b1: { oid: 'missing', text: null }, b2: { oid: 'long', isTruncated: true, text: 'cut' },
    } } }))
    .mockResolvedValueOnce(response({ content: 'b3RoZXI=' }))
    .mockResolvedValueOnce(response({ content: 'd2hvbGU=' }))
    .mockResolvedValueOnce(response({ data: { repository: { b0: { oid: 'next', text: 'next' } } } }))
  vi.stubGlobal('fetch', fetch)
  expect(await source.readTexts(['first', 'missing', 'long'])).toEqual(new Map([['first', 'text'], ['missing', 'other'], ['long', 'whole']]))
  expect(await source.readTexts(['next'])).toEqual(new Map([['next', 'next']]))
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    'https://api.github.com/graphql', root + '/git/blobs/missing', root + '/git/blobs/long', 'https://api.github.com/graphql',
  ])
})

it.each([
  { status: 200, body: { errors: [{ type: 'RATE_LIMITED' }] } },
  { status: 403, body: { message: 'API rate limit exceeded' } },
  { status: 429, body: {} },
])('classifies GraphQL rate limits without falling back, HTTP $status', async ({ status, body }) => {
  const source = new GitHubSource({ token: 'token', repo: 'owner/recipes' })
  const now = Date.now()
  const fetch = vi.fn().mockResolvedValue(Response.json(body, { status, headers: { 'retry-after': '15' } }))
  vi.stubGlobal('fetch', fetch)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  try {
    const request = source.readTexts(['first'])
    await expect(request).rejects.toBeInstanceOf(RateLimitError)
    await expect(request).rejects.toMatchObject({ until: now + 15_000 })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(source.restBudget).toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
})
