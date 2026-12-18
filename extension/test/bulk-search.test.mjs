import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import vm from "node:vm"
import { CookidooSessionError, createSearchClient, searchRecipes, thumbnail } from "../bulk-search.js"

const fixture = JSON.parse(readFileSync(new URL("../../fixtures/synthetic/algolia-search.json", import.meta.url), "utf8"))
const code = readFileSync(new URL("../search-hook.js", import.meta.url), "utf8")
const request = fixture.requestBody.requests[0]
const thresholds = { rating: 4.6, reviews: 1000 }
const hit = (id, rating = 4.6, numberOfRatings = 1000) => ({ id: "r" + id, title: "Przepis", rating, numberOfRatings })

test("the manifest installs the MAIN hook on search routes for each supported market", () => {
  const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"))
  const markets = ["pl", "de", "at", "ch", "co.uk", "com.au", "international", "es", "it", "fr", "nl", "pt"]
  const hosts = markets.map(market => "https://*.cookidoo." + market)
  const hook = manifest.content_scripts.find(script => script.js.includes("search-hook.js"))
  assert.equal(hook.world, "MAIN")
  assert.equal(hook.run_at, "document_start")
  assert.deepEqual([...hook.matches].sort(), hosts.map(host => host + "/search/*").sort())
  for (const host of hosts) assert.ok(manifest.host_permissions.includes(host + "/*"))
  assert.equal(manifest.background, undefined)
})

function hook() {
  const calls = []
  class XMLHttpRequest {
    open(...args) { calls.push([this, args]); return "opened" }
    send(...args) { calls.push([this, args]); return "sent" }
  }
  const response = Promise.resolve("response")
  const window = { fetch(...args) { calls.push([this, args]); return response } }
  const context = vm.createContext({ URL, Request, window, XMLHttpRequest, location: { href: "https://cookidoo.pl/search/pl" } })
  vm.runInContext(code, context)
  return { window, response, xhr: new XMLHttpRequest(), calls }
}

test("MAIN hook captures only recipe hit requests and preserves receivers, arguments, results", () => {
  const { window, xhr, response, calls } = hook()
  const body = JSON.stringify(fixture.requestBody)
  assert.equal(xhr.open("POST", fixture.requestUrl, true), "opened")
  assert.equal(xhr.send(body), "sent")
  const first = window.__przepisySearch
  assert.equal(first.url, fixture.requestUrl)
  assert.deepEqual(JSON.parse(JSON.stringify(first.request)), request)
  assert.ok(first.at <= Date.now())
  assert.equal(Object.keys(window).includes("__przepisySearch"), false)

  const ignored = { method: "POST", body: JSON.stringify({ requests: [
    { indexName: "collections-production-pl" },
    { indexName: "recipes-test", type: "facet" },
    { indexName: "recipes-test", hitsPerPage: 0 }
  ] }) }
  assert.equal(window.fetch(fixture.requestUrl, ignored), response)
  assert.equal(window.__przepisySearch, first)
  for (const url of ["https://wrong.example/1/indexes/*/queries", fixture.requestUrl]) {
    assert.equal(window.fetch(url, { method: "POST", body: "[" }), response)
  }
  assert.equal(window.fetch(fixture.requestUrl, { get method() { throw Error("inspection") } }), response)
  assert.equal(window.__przepisySearch, first)

  const next = { method: "post", body: JSON.stringify({ requests: [{ indexName: "recipes-new" }] }) }
  assert.equal(window.fetch("https://example.algolia.net/1/indexes/*/queries", next), response)
  assert.equal(window.__przepisySearch.request.indexName, "recipes-new")
  assert.deepEqual(calls[0], [xhr, ["POST", fixture.requestUrl, true]])
  assert.deepEqual(calls[1], [xhr, [body]])
  assert.deepEqual(calls[2], [window, [fixture.requestUrl, ignored]])
})

test("a Request body is captured asynchronously without an older read replacing a later request", async () => {
  const { window, response } = hook()
  const wrapped = new Request(fixture.requestUrl, { method: "POST", body: JSON.stringify(fixture.requestBody) })
  assert.equal(window.fetch(wrapped), response)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(window.__przepisySearch.request.indexName, request.indexName)
  const next = new Request(fixture.requestUrl, { method: "POST", body: JSON.stringify(fixture.requestBody) })
  window.fetch(next)
  window.fetch(fixture.requestUrl, { method: "POST", body: '{"requests":[{"indexName":"recipes-latest"}]}' })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(window.__przepisySearch.request.indexName, "recipes-latest")
  assert.equal(next.bodyUsed, false)
})

test("numeric search makes three requests, keeps ranking constraints, rechecks and deduplicates", async () => {
  const calls = []
  const pages = [[hit(1), hit(2, 4.5)], [hit(1), hit(3, 5, 999)], [hit(4)]]
  const result = await searchRecipes(request, thresholds, {
    post: async planned => ({ nbHits: 2500, hits: pages[calls.push(planned) - 1] })
  })
  assert.deepEqual(result.hits.map(hit => hit.id), ["r1", "r4"])
  assert.deepEqual(calls.map(call => [call.offset, call.length]), [[0, 1000], [1000, 1000], [2000, 1000]])
  for (const planned of calls) {
    for (const key of ["indexName", "query", "filters", "distinct", "queryLanguages", "ruleContexts", "enableRules", "ignorePlurals"]) {
      assert.deepEqual(planned[key], request[key])
    }
    for (const key of ["facets", "analyticsTags", "attributesToHighlight"]) assert.equal(key in planned, false)
    assert.deepEqual(planned.attributesToRetrieve, ["id", "title", "rating", "numberOfRatings", "image", "totalTime"])
    assert.deepEqual(planned.numericFilters, ["rating>=4.6", "numberOfRatings>=1000"])
    assert.equal(planned.analytics, false)
    assert.equal(planned.clickAnalytics, false)
  }
  assert.match(thumbnail(fixture.responseFirstResult.hits[0].image), /^https:\/\/assets\.tmecosys\.com\/image\/upload\/t_web_rdp_recipe_584x480\//)
})

test("keeps a single numeric constraint on the threshold, probe and fallback requests", async () => {
  const filters = []
  const responses = [{ nbHits: 0, hits: [] }, { nbHits: 0, hits: [] }, { nbHits: 1, hits: [hit(1)] }]
  await searchRecipes({ ...request, numericFilters: "totalTime<=1800" }, thresholds, {
    baseline: 1, post: async planned => {
      filters.push(planned.numericFilters)
      return responses.shift()
    }
  })
  assert.deepEqual(filters, [
    ["totalTime<=1800", "rating>=4.6", "numberOfRatings>=1000"],
    ["totalTime<=1800", "numberOfRatings>=0"], ["totalTime<=1800"]
  ])
})

test("uses web library IDs for deduplication and rejects non-string IDs", async () => {
  const hits = [{ ...hit(1), id: "R1" }, hit(1), { ...hit(2), id: ["r2"] }]
  const result = await searchRecipes(request, thresholds, { post: async () => ({ nbHits: hits.length, hits }) })
  assert.deepEqual(result.hits, [hit(1)])
})

test("empty numeric search probes, then falls back and reports the scan limit", async () => {
  const page = Array.from({ length: 1000 }, (_, i) => hit(i, 5, i === 0 ? 2000 : 50))
  const responses = [{ nbHits: 0, hits: [] }, { nbHits: 0, hits: [] }, { nbHits: 18670, hits: page }, { limited: true }]
  const calls = []
  const result = await searchRecipes(request, thresholds, { baseline: 18670, post: async req => {
    calls.push([req.offset, req.length, req.numericFilters])
    return responses.shift()
  } })
  assert.deepEqual(result, { hits: [page[0]], coverage: { scanned: 1000, total: 18670 } })
  assert.deepEqual(calls, [
    [0, 1000, ["rating>=4.6", "numberOfRatings>=1000"]], [0, 1, ["numberOfRatings>=0"]],
    [0, 1000, []], [1000, 1000, []]
  ])
})

test("a successful numeric probe distinguishes a real zero from missing numeric support", async () => {
  const responses = [{ nbHits: 0, hits: [] }, { nbHits: 18670, hits: [hit(1)] }]
  assert.deepEqual(await searchRecipes(request, thresholds, { post: async () => responses.shift() }), { hits: [], coverage: null })
  assert.equal(responses.length, 0)
})

test("403 refreshes the secured key once and a redirected token request fails as a session error", async () => {
  const captured = { url: fixture.requestUrl }
  const keys = []
  const result = { nbHits: 2, hits: [] }
  const client = createSearchClient(captured, {
    post: async (url, sent) => {
      assert.equal(sent, request)
      keys.push(new URL(url).searchParams.get("x-algolia-api-key"))
      return keys.length === 1 ? { status: 403 } : { ok: true, result }
    },
    token: async () => ({ ok: true, apiKey: "refreshed" })
  })
  assert.equal(await client(request), result)
  assert.equal(await client(request), result)
  assert.deepEqual(keys, ["test", "refreshed", "refreshed"])
  await assert.rejects(createSearchClient(captured, {
    post: async () => ({ status: 401 }), token: async () => ({ ok: true, redirected: true, apiKey: "ignored" })
  })(request), CookidooSessionError)
})
