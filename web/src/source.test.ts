import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RecipeId, UserData } from '../../shared/recipe'
import { GitHubSource, RateLimitError } from './source'

const source = new GitHubSource('token', 'owner', 'recipes')
const root = 'https://api.github.com/repos/owner/recipes'
const data: UserData = {
  schema: 1, id: 'r1' as RecipeId, note: 'Więcej mąki', favorite: true, rating: 4, cookedOn: [], updatedAt: '',
}
const response = (value: unknown, status = 200) => Response.json(value, { status })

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

  it.each([409, 422])('po konflikcie %i odczytuje SHA i ponawia zapis UTF-8 raz', async (status) => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(response({}, status))
      .mockResolvedValueOnce(response({ sha: 'latest' }))
      .mockResolvedValueOnce(response({ content: { sha: 'saved' } }))
    vi.stubGlobal('fetch', fetch)
    expect(await source.write('profiles/ala/user/r1.json', data, 'old')).toBe('saved')
    const calls = fetch.mock.calls.map(([url, init]) => [url, init.method ?? 'GET'])
    expect(calls).toEqual(['PUT', 'GET', 'PUT'].map((method) => [root + '/contents/profiles/ala/user/r1.json', method]))
    const first = JSON.parse(fetch.mock.calls[0][1].body)
    const last = JSON.parse(fetch.mock.calls[2][1].body)
    expect(first.sha).toBe('old')
    expect(last.sha).toBe('latest')
    expect(JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(last.content), (character) => character.charCodeAt(0))))).toEqual(data)
  })

  it('tworzy plik, gdy zniknął między zapisem a ponownym odczytem', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(response({}, 409))
      .mockResolvedValueOnce(response({}, 404))
      .mockResolvedValueOnce(response({ content: { sha: 'new' } }))
    vi.stubGlobal('fetch', fetch)
    expect(await source.write('profiles/ala/user/r1.json', data, 'old')).toBe('new')
    expect(JSON.parse(fetch.mock.calls[2][1].body)).not.toHaveProperty('sha')
  })
})

it('usuwa plik przez Contents API i ponawia próbę z aktualnym SHA', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(response({}, 409))
    .mockResolvedValueOnce(response({ sha: 'latest' }))
    .mockResolvedValueOnce(response({}))
  vi.stubGlobal('fetch', fetch)
  const path = 'profiles/ala/lists/aaaaaaaaaa.json'
  await source.delete(path, 'old')
  const calls = fetch.mock.calls.map(([url, init]) => [url, init.method ?? 'GET', init.body && JSON.parse(init.body).sha])
  expect(calls).toEqual([
    [root + '/contents/' + path, 'DELETE', 'old'],
    [root + '/contents/' + path, 'GET', undefined],
    [root + '/contents/' + path, 'DELETE', 'latest'],
  ])
})

it('traktuje brak pliku jako udane usunięcie', async () => {
  const fetch = vi.fn().mockResolvedValue(response({}, 404))
  vi.stubGlobal('fetch', fetch)
  await source.delete('profiles/ala/lists/aaaaaaaaaa.json')
  expect(fetch).toHaveBeenCalledTimes(1)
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
  const source = new GitHubSource('token', 'owner', 'recipes')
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

it('reads missing GraphQL results via REST and still tries GraphQL on the next read', async () => {
  const source = new GitHubSource('token', 'owner', 'recipes')
  const fetch = vi.fn()
    .mockResolvedValueOnce(response({ data: { repository: {
      b0: { oid: 'first', text: 'text' }, b1: { oid: 'missing', text: null },
    } } }))
    .mockResolvedValueOnce(response({ content: 'b3RoZXI=' }))
    .mockResolvedValueOnce(response({ data: { repository: { b0: { oid: 'next', text: 'next' } } } }))
  vi.stubGlobal('fetch', fetch)
  expect(await source.readTexts(['first', 'missing'])).toEqual(new Map([['first', 'text'], ['missing', 'other']]))
  expect(await source.readTexts(['next'])).toEqual(new Map([['next', 'next']]))
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    'https://api.github.com/graphql', root + '/git/blobs/missing', 'https://api.github.com/graphql',
  ])
})

it.each([
  { status: 200, body: { errors: [{ type: 'RATE_LIMITED' }] } },
  { status: 403, body: { message: 'API rate limit exceeded' } },
  { status: 429, body: {} },
])('classifies GraphQL rate limits without falling back, HTTP $status', async ({ status, body }) => {
  const source = new GitHubSource('token', 'owner', 'recipes')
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
