import assert from "node:assert/strict"
import test from "node:test"
import { DOMParser, parseHTML } from "linkedom"
import Cookidoo from "../parse.js"
import { runPage } from "../bulk.js"
import { recipeCategoryLookup } from "../cookidoo-tab.js"
import { runPopup } from "../popup.js"

const route = Cookidoo.recipeLocation("https://cookidoo.de/recipes/recipe/de-DE/r42")

function stubGlobal(context, name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  context.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name])
}

test("recipe lookup uses a fresh Cookidoo token in MAIN and refreshes once on a batch auth error", async context => {
  stubGlobal(context, "location", new URL(route.canonical + "/"))
  stubGlobal(context, "chrome", { scripting: {
    async executeScript({ target, world, func, args }) {
      assert.deepEqual(target, { tabId: 4 })
      assert.equal(world, "MAIN")
      return [{ result: await func(...args) }]
    }
  } })
  let tokens = 0
  const posts = []
  context.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "/search/api/subscription/token") {
      assert.equal(init.credentials, "include")
      return Response.json({ apiKey: "token" + ++tokens })
    }
    assert.equal(init.credentials, "omit")
    assert.equal(init.method, "POST")
    assert.ok(init.body instanceof Blob)
    const address = new URL(url)
    assert.equal(address.hostname, "3ta8nt85xj-dsn.algolia.net")
    assert.equal(address.searchParams.get("x-algolia-application-id"), "3TA8NT85XJ")
    const { requests } = JSON.parse(await init.body.text())
    assert.ok(requests.every(request => request.indexName === "recipes-production-de"))
    posts.push([address.searchParams.get("x-algolia-api-key"), requests.length])
    return Response.json({ results: posts.length === 1
      ? [{ nbHits: 1 }, { status: 403 }] : requests.map(() => ({ nbHits: 0 })) })
  })
  const lookup = recipeCategoryLookup(4, route)
  assert.deepEqual(await lookup(["r42", "r43"]), new Map([["r42", []], ["r43", []]]))
  assert.deepEqual(await lookup(["r44"]), new Map([["r44", []]]))
  assert.deepEqual(posts, [["token1", 2], ["token2", 2], ["token2", 1]])
  assert.equal(tokens, 2)
})

test("popup keeps the saved state and recipe link when category lookup throws", { timeout: 8000 }, async context => {
  const parsed = { imageUrl: null, recipe: {
    id: route.id, title: "Zupa", lang: "de", times: { totalMin: 30 }, servings: null,
    ingredientGroups: [{ items: [{}] }], stepGroups: [{ steps: [{ segments: [{}] }] }]
  } }
  const operations = []
  stubGlobal(context, "Cookidoo", Cookidoo)
  stubGlobal(context, "chrome", {
    tabs: { query: async () => [{ id: 4, url: route.canonical }] },
    storage: { local: { get: async defaults => ({ ...defaults, token: "token", repo: "owner/repo" }) } },
    scripting: { executeScript: async options => {
      if (options.files) return [{ result: parsed }]
      operations.push(options.args[1])
      return [{ result: options.args[1] === "token" ? { value: { ok: true, apiKey: "key" } } : { failed: true } }]
    } }
  })
  const calls = []
  context.mock.method(globalThis, "fetch", async (url, init) => {
    const pathname = new URL(url).pathname
    calls.push([pathname, init.method ?? "GET"])
    if (pathname.endsWith("/git/trees/HEAD")) {
      return Response.json({ tree: [{ path: "recipes/r42.json", type: "blob" }] })
    }
    if (pathname.endsWith("/git/trees/base")) return Response.json({ tree: [] })
    if (pathname.includes("/git/") || pathname.endsWith("/owner/repo")) {
      return Response.json({ default_branch: "main", object: { sha: "head" }, tree: { sha: "base" }, sha: "ok" })
    }
    return new Response(null, { status: 404 })
  })

  const ready = Promise.withResolvers()
  const saved = Promise.withResolvers()
  const states = []
  let click
  runPopup({
    addEventListener(name, listener) { if (name === "click") click = listener },
    set innerHTML(html) {
      states.push(html)
      if (html.includes('data-action="save"')) ready.resolve()
      if (html.includes("Przepis zapisany")) saved.resolve(html)
      if (html.includes("Nie udało się")) {
        ready.reject(new Error(html))
        saved.reject(new Error(html))
      }
    }
  })
  await ready.promise
  click({ target: { closest: () => ({ dataset: { action: "save" } }) } })
  const html = await saved.promise
  assert.ok(states.some(state => state.includes("Uzupełnianie kategorii…")))
  assert.match(html, /Kategorie uzupełnimy przy następnym zapisie/)
  assert.match(html, /#\/r\/r42/)
  assert.deepEqual(operations, ["token", "post"])
  assert.deepEqual(calls.filter(([, method]) => method === "PATCH"), [["/repos/owner/repo/git/refs/heads/main", "PATCH"]])
})

test("bulk filter backfills the library and a completed run refreshes its saved recipe", { timeout: 8000 }, async context => {
  const { document, Event } = parseHTML('<main id="bulk-state"></main>')
  const root = document.querySelector("main")
  const source = "https://cookidoo.pl/search/pl"
  const captured = {
    url: "https://example-dsn.algolia.net/1/indexes/*/queries?x-algolia-api-key=captured",
    request: { indexName: "recipes-production-pl-by-totalTime-asc", query: "" }
  }
  const parsed = { recipe: {
    id: "r43", title: "Zupa", ingredientGroups: [{ items: [{}] }], stepGroups: [{ steps: [{ segments: [{}] }] }]
  } }
  const batches = []
  const hits = [{ id: "r43", title: "Zupa", rating: 5, numberOfRatings: 1200 }]
  stubGlobal(context, "Cookidoo", { ...Cookidoo, parseCookidoo: () => parsed })
  stubGlobal(context, "DOMParser", DOMParser)
  stubGlobal(context, "location", new URL("chrome-extension://test/bulk.html?tab=4"))
  stubGlobal(context, "chrome", {
    tabs: { get: async () => ({ url: source }) },
    storage: { local: { get: async defaults => typeof defaults === "string" ? {} : { ...defaults, token: "token" } } },
    scripting: { executeScript: async ({ args: [, operation, args] }) => {
      if (operation === "capture") return [{ result: { value: captured } }]
      if (operation === "recipe") return [{ result: { value: { status: 200, finalUrl: args[0], html: "<html></html>" } } }]
      assert.equal(operation, "post")
      const [url, requests] = args
      assert.equal(url, captured.url)
      assert.ok(requests.every(request => request.indexName === captured.request.indexName))
      if (requests[0].facets) batches.push(requests.map(request => request.filters))
      return [{ result: { value: { ok: true, results: requests.map(request =>
        request.facets ? { nbHits: 1, facets: { "categories.id": { id: 1 } } } : { nbHits: 1, hits }) } } }]
    } }
  })

  const writes = []
  let committed = false
  context.mock.method(globalThis, "fetch", async (url, init) => {
    const path = new URL(url).pathname.replace(/^\/repos\/[^/]+\/[^/]+/, "")
    switch (path) {
      case "/git/trees/tree":
      case "/git/trees/HEAD":
        return Response.json({ tree: (committed ? ["r42", "r43"] : ["r42"]).map(id => ({
          path: "recipes/" + id + ".json", type: "blob"
        })) })
      case "/contents/categories.json":
        if (init.method === "PUT") {
          writes.push(JSON.parse(init.body).content)
          return new Response()
        }
        return writes.length ? Response.json({ sha: "categories", encoding: "base64", content: writes.at(-1) })
          : new Response(null, { status: 404 })
      case "": return Response.json({ default_branch: "main" })
      case "/git/ref/heads/main": return Response.json({ object: { sha: "head" } })
      case "/git/commits/head": return Response.json({ tree: { sha: "tree" } })
      case "/git/trees": return Response.json({ sha: "new-tree" })
      case "/git/commits": return Response.json({ sha: "new-commit" })
      case "/git/refs/heads/main":
        committed = true
        return Response.json({})
      default: throw new Error("Unexpected request " + path)
    }
  })

  async function waitFor(selector, predicate = Boolean) {
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      const element = root.querySelector(selector)
      if (element && predicate(element)) return element
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.fail("Missing " + selector + " in " + root.textContent)
  }

  runPage(root)
  const backfill = await waitFor('[data-action="categories"]')
  assert.match(root.textContent, /Kategorie do sprawdzenia w 1 przepisie/)
  backfill.dispatchEvent(new Event("click", { bubbles: true }))
  assert.equal(backfill.disabled, true)
  assert.match(root.textContent, /Uzupełnianie kategorii/)
  await waitFor("[data-category-status]", element => element.textContent.includes("Sprawdzono kategorie"))
  assert.equal(backfill.hidden, true)
  const save = await waitFor('[data-action="save"]:not([disabled])')
  save.dispatchEvent(new Event("click", { bubbles: true }))
  await waitFor("h1", element => element.textContent === "Zapis zakończony")
  assert.match(root.textContent, /Sprawdzono kategorie dla 1 przepisu/)
  assert.deepEqual(batches, [["objectID:r42"], ["objectID:r43"]])
  assert.equal(writes.length, 2)
  assert.deepEqual(JSON.parse(Buffer.from(writes.at(-1), "base64")), { schema: 1, recipes: { r42: ["id"], r43: ["id"] } })
})
