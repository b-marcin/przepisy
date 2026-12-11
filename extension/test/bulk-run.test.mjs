import assert from "node:assert/strict"
import test from "node:test"
import { runCapture } from "../bulk-run.js"
import { CookidooSessionError } from "../bulk-search.js"

const hits = Array.from({ length: 12 }, (_, i) => ({ id: "r" + (i + 1), title: "Przepis " + (i + 1) }))

const publishedImages = batch => new Map(batch.map(({ recipe, photo }) => [recipe.id, photo]))

function scenario(overrides = {}) {
  const flushes = []
  const fetches = []
  const waits = []
  let time = 0
  const deps = {
    origin: "https://cookidoo.pl", lang: "pl", random: () => 0, now: () => time,
    sleep: async ms => { waits.push(ms); time += ms },
    fetchRecipeHtml: async url => {
      fetches.push(url)
      return { status: 200, finalUrl: url, html: "steps" }
    },
    parse: (html, url) => ({ recipe: {
      id: url.split("/").at(-1), ingredientGroups: [{ items: ["ingredient"] }],
      stepGroups: html === "steps" ? [{ steps: [{ segments: ["step"] }] }] : []
    }, imageUrl: "https://assets.tmecosys.com/photo" }),
    fetchPhoto: async () => ({ extension: "webp" }),
    github: { flushBatch: async captures => { flushes.push(captures.map(capture => capture.recipe.id)); return publishedImages(captures) } },
    library: { ids: new Set(), images: new Map() },
    ...overrides
  }
  return { deps, flushes, fetches, waits, advance: ms => { time += ms } }
}

test("a create-only batch counts only recipes published after rechecking the branch", async () => {
  const { deps } = scenario({
    overwrite: false,
    github: { flushBatch: async (captures, options) => {
      assert.deepEqual(captures.map(({ recipe }) => recipe.id), ["r1", "r2"])
      assert.equal(options.overwrite, false)
      return publishedImages(captures.slice(1))
    } },
  })
  const { rows, fatal } = await runCapture(hits.slice(0, 2), deps)
  assert.equal(fatal, null)
  assert.deepEqual(rows.map(row => row.status), ["skipped", "saved"])
})

test("stop finishes the current recipe, commits it, then skips the remaining work", async () => {
  let stop = false
  const { deps, fetches, flushes } = scenario({ stopping: () => stop })
  const fetch = deps.fetchRecipeHtml
  deps.fetchRecipeHtml = async url => { stop = true; return fetch(url) }
  const { rows, stopped, fatal } = await runCapture(hits.slice(0, 3), deps)
  assert.equal(stopped, true)
  assert.equal(fatal, null)
  assert.deepEqual(fetches, ["https://cookidoo.pl/recipes/recipe/pl/r1"])
  assert.deepEqual(flushes, [["r1"]])
  assert.deepEqual(rows.map(row => row.status), ["saved", "skipped", "skipped"])
})

test("three consecutive recipes without steps stop with the session error and flush prior captures", async () => {
  let attempts = 0
  const { deps, flushes } = scenario({
    fetchRecipeHtml: async url => ({ status: 200, finalUrl: url, html: ++attempts === 1 ? "steps" : "" })
  })
  const { rows, fatal } = await runCapture(hits.slice(0, 5), deps)
  assert.ok(fatal instanceof CookidooSessionError)
  assert.equal(attempts, 4)
  assert.deepEqual(flushes, [["r1"]])
  assert.deepEqual(rows.map(row => row.status), ["saved", "failed", "failed", "failed", "skipped"])
  assert.match(rows[3].reason, /Brak kroków/)
})

test("recipe authorization errors and redirects abort immediately", async () => {
  for (const reply of [{ status: 401 }, { status: 403 }, { status: 200, finalUrl: "https://cookidoo.pl/login" }]) {
    const { deps, flushes } = scenario({ fetchRecipeHtml: async () => reply })
    const { rows, fatal } = await runCapture(hits.slice(0, 2), deps)
    assert.ok(fatal instanceof CookidooSessionError)
    assert.deepEqual(rows.map(row => row.status), ["failed", "skipped"])
    assert.deepEqual(flushes, [])
  }
})

test("a retained photo counts as saved even if the new download failed", async () => {
  const { deps } = scenario({
    overwrite: true,
    fetchPhoto: async () => { throw Error("Pobieranie nie powiodło się") },
    github: { flushBatch: async () => new Map([["r1", { path: "images/r1.jpg" }]]) },
  })
  const { rows } = await runCapture(hits.slice(0, 1), deps)
  assert.equal(rows[0].status, "saved")
})

test("photo failure saves a no-photo recipe and flags it only after commit", async () => {
  const statuses = []
  const { deps, flushes } = scenario({
    fetchPhoto: async () => { throw Error("Brak zdjęcia") },
    update: ({ rows }) => statuses.push(rows[0].status)
  })
  const { rows } = await runCapture(hits.slice(0, 1), deps)
  assert.deepEqual(flushes, [["r1"]])
  assert.deepEqual([...new Set(statuses)], ["queued", "fetching", "captured", "withoutPhoto"])
  assert.equal(rows[0].reason, "Brak zdjęcia")
  assert.equal(deps.library.ids.has("r1"), true)
})

test("Cookidoo retries 429 and 5xx up to three times and paces the next recipe", async () => {
  const statuses = [429, 500, 503, 200, 200]
  const { deps, waits } = scenario({
    fetchRecipeHtml: async url => ({ status: statuses.shift(), finalUrl: url, html: "steps" })
  })
  const { rows } = await runCapture(hits.slice(0, 2), deps)
  assert.deepEqual(rows.map(row => row.status), ["saved", "saved"])
  assert.deepEqual(waits, [30_000, 30_000, 30_000, 1500])
  assert.equal(statuses.length, 0)
})

test("the run flushes at ten captures, at the time limit and at the end", async () => {
  const first = scenario()
  await runCapture(hits, first.deps)
  assert.deepEqual(first.flushes.map(batch => batch.length), [10, 2])

  const slow = scenario()
  const fetch = slow.deps.fetchRecipeHtml
  slow.deps.fetchRecipeHtml = async url => {
    if (url.endsWith("/r2")) slow.advance(59_000)
    return fetch(url)
  }
  await runCapture(hits.slice(0, 3), slow.deps)
  assert.deepEqual(slow.flushes.map(batch => batch.length), [2, 1])
})

test("the time limit commits an aged batch while the next recipe is still downloading", async () => {
  let expire
  let finish
  let published
  const secondFetch = new Promise(resolve => { finish = resolve })
  const firstBatch = new Promise(resolve => { published = resolve })
  const { deps } = scenario({
    schedule: callback => { expire = callback; return () => {} },
    fetchRecipeHtml: async url => {
      if (url.endsWith("/r2")) {
        expire()
        await secondFetch
      }
      return { status: 200, finalUrl: url, html: "steps" }
    },
    github: { flushBatch: async batch => { const ids = batch.map(item => item.recipe.id); await published(ids); return publishedImages(batch) } }
  })
  const running = runCapture(hits.slice(0, 2), deps)
  assert.deepEqual(await firstBatch, ["r1"])
  finish()
  assert.deepEqual((await running).rows.map(row => row.status), ["saved", "saved"])
})

test("a failed write never marks its captures saved or starts a later batch", async () => {
  const { deps } = scenario({ github: { flushBatch: async () => { throw Error("GitHub niedostępny") } } })
  const { rows, fatal } = await runCapture(hits, deps)
  assert.match(fatal.message, /GitHub/)
  assert.equal(rows.filter(row => row.status === "failed").length, 10)
  assert.equal(rows.filter(row => row.status === "skipped").length, 2)
  assert.equal(deps.library.ids.size, 0)
})

test("a background commit failure remains the cause when the current download also fails", async () => {
  const writeError = new Error("Nie udało się zapisać partii.")
  const failedBatch = Promise.withResolvers()
  let expire
  const updates = []
  const { deps } = scenario({
    schedule(callback) { expire = callback; return () => {} },
    github: { flushBatch: async () => { throw writeError } },
    fetchRecipeHtml: async url => {
      if (url.endsWith("/r2")) {
        expire()
        await failedBatch.promise
        return { status: 404 }
      }
      return { status: 200, finalUrl: url, html: "steps" }
    },
    update({ changed, processed }) {
      for (const row of changed) {
        updates.push([row.id, row.status, processed])
        if (row.id === "r1" && row.status === "failed") failedBatch.resolve()
      }
    }
  })
  const { rows, fatal } = await runCapture(hits.slice(0, 3), deps)
  assert.equal(fatal, writeError)
  assert.deepEqual(rows.map(row => row.status), ["failed", "failed", "skipped"])
  assert.ok(updates.some(([id, status, processed]) => id === "r2" && status === "failed" && processed === 2))
})
