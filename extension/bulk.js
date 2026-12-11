import { normalizeSettings, readSettings } from "./settings.js"
import { createGitHub, fetchPhoto } from "./github.js"
import { AlgoliaError, planSearch, searchRecipes } from "./bulk-search.js"
import { CookidooTabError, createTabSearchClient, inCookidooTab } from "./cookidoo-tab.js"
import { lookupCategories, missingIds, syncCategories } from "./categories.js"
import { runCapture } from "./bulk-run.js"
import { categoryStatus, clock, isSaved, render, renderPreview, renderRunningSummary, renderRunRow } from "./bulk-view.js"

export { render }

const initial = { rating: 4.6, reviews: 1000, overwrite: false }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export function runPage(root) {
  const tab = new URL(location.href).searchParams.get("tab")
  const tabId = /^\d+$/.test(tab ?? "") ? Number(tab) : -1
  let state
  let source
  let settings
  let github
  let library
  let search
  let revision = 0
  let debounce
  let stopping = false
  let overwrite = false
  let queue
  let categories

  function show(next, changed = []) {
    const previous = state?.type
    state = next
    if (previous === "filter" && next.type === "filter") {
      root.querySelector("[data-preview]").innerHTML = renderPreview(next)
      return
    }
    if (previous === "running" && next.type === "running") {
      root.querySelector("[data-run-summary]").innerHTML = renderRunningSummary(next)
      for (const row of changed) queue.get(row.id).innerHTML = renderRunRow(row)
      return
    }
    root.innerHTML = render(next)
    queue = next.type === "running"
      ? new Map([...root.querySelectorAll(".run-list [data-recipe]")].map(item => [item.dataset.recipe, item]))
      : null
    const heading = root.querySelector("h1")
    heading.tabIndex = -1
    heading.focus({ preventScroll: true })
  }

  function failed(error, rows, categoryMessage) {
    const tabGone = error instanceof CookidooTabError
    show(tabGone && !rows ? { type: "tabGone" } : {
      type: "error", tabGone, rows, categoryMessage, message: error.message || "Wystąpił nieoczekiwany błąd.",
      settings: [401, 403, 404].includes(error.status) || error.name === "SettingsError"
    })
  }

  async function searchTab() {
    const current = await chrome.tabs.get(tabId).catch(() => null)
    const route = globalThis.Cookidoo.searchLocation(current?.url)
    if (!route || (source && (route.origin !== source.origin || route.lang !== source.lang))) throw new CookidooTabError()
    return route
  }

  async function inTab(operation, args = []) {
    const route = await searchTab()
    try {
      return await inCookidooTab(tabId, route, operation, args)
    } catch (error) {
      await searchTab()
      throw error
    }
  }

  async function updatePreview(next, delay = 0) {
    clearTimeout(debounce)
    const id = ++revision
    show({ ...next, pendingPreview: next.valid !== false, hits: null, pending: null })
    if (next.valid === false) return
    if (delay) debounce = setTimeout(load, delay)
    else await load()

    async function load() {
      const active = () => id === revision && state.type === "filter"
      try {
        const found = await searchRecipes(search.request, next, { post: search.post, baseline: next.total, active })
        if (!found || !active()) return
        const existing = found.hits.filter(hit => library.ids.has(hit.id)).length
        const pending = next.overwrite ? found.hits : found.hits.filter(hit => !library.ids.has(hit.id))
        show({ ...next, ...found, existing, pending, pendingPreview: false })
      } catch (error) {
        if (active()) failed(error)
      }
    }
  }

  async function connect(reload = false) {
    ++revision
    clearTimeout(debounce)
    show({ type: "connecting" })
    try {
      source = await searchTab()
      const reloadAt = Date.now()
      if (reload) await chrome.tabs.reload(tabId)
      const deadline = Date.now() + (reload ? 20_000 : 0)
      let captured
      do {
        try { captured = await inTab("capture") }
        catch (error) {
          if (!reload) throw error
          await searchTab()
        }
        if (reload && captured?.at < reloadAt) captured = null
        if (captured || Date.now() >= deadline) break
        await sleep(Math.min(500, deadline - Date.now()))
      } while (true)
      if (!captured) {
        show({ type: "needsReload" })
        return
      }
      if (!settings) {
        try {
          const config = normalizeSettings(await readSettings())
          if (!config.token) throw new Error("Dodaj token GitHub w ustawieniach, aby zapisywać przepisy.")
          settings = config
        } catch (error) {
          error.name = "SettingsError"
          throw error
        }
      }
      github ??= createGitHub(settings, {
        onWait: rateUntil => {
          if (state.type === "running") show({ ...state, rateUntil, time: Date.now() })
        }
      })
      const post = createTabSearchClient(inTab, captured)
      search = { request: captured.request, post }
      const [summary, snapshot, stored, categoryFile] = await Promise.all([
        post(planSearch(captured.request, 0, 1)),
        library ?? github.listLibrary(),
        chrome.storage.local.get("bulkFilter"),
        github.readJson("categories.json").catch(() => undefined)
      ])
      if (!Number.isSafeInteger(summary.nbHits) || summary.nbHits < 0) throw new AlgoliaError()
      library = snapshot
      categories = { missing: null }
      try {
        if (categoryFile !== undefined) {
          categories.missing = missingIds(categoryFile ? categoryFile.data : null, library.ids).length
        }
      } catch {}
      const { rating = initial.rating, reviews = initial.reviews } = stored.bulkFilter ?? {}
      await updatePreview({
        ...initial, rating, reviews, categories, query: captured.request.query, total: summary.nbHits, type: "filter"
      })
    } catch (error) {
      failed(error)
    }
  }

  async function updateCategories(refresh) {
    try {
      const { ids } = await github.listLibrary()
      const { lookedUp } = await syncCategories({
        github, libraryIds: ids, refresh,
        lookup: ids => lookupCategories(ids, { indexName: search.request.indexName, post: search.post })
      })
      categories.missing = 0
      return lookedUp ? "Sprawdzono kategorie dla " + lookedUp.toLocaleString("pl-PL") +
        (lookedUp === 1 ? " przepisu." : " przepisów.") : "Kategorie są aktualne."
    } catch {
      return "Nie udało się uzupełnić kategorii. Spróbuj ponownie."
    }
  }

  async function backfillCategories() {
    if (state.type !== "filter" || categories.busy || categories.missing === 0) return
    const current = categories
    function update() {
      if (state.type !== "filter" || categories !== current) return
      // Keep the status region in place so assistive technology can announce updates.
      root.querySelector("[data-category-status]").textContent = categoryStatus(current)
      const control = root.querySelector('[data-action="categories"]')
      control.disabled = current.busy
      control.hidden = current.missing === 0
      root.querySelector('[data-action="save"]')?.toggleAttribute("disabled", current.busy || !state.pending?.length)
    }
    current.busy = true
    update()
    current.message = await updateCategories()
    current.busy = false
    update()
  }

  async function capture(hits) {
    stopping = false
    const started = Date.now()
    show({ type: "running", rows: hits.map(({ id, title }) => ({ id, title, status: "queued" })), started, time: started, processed: 0 })
    const timer = setInterval(() => {
      const notice = root.querySelector("[data-rate-until]:not([hidden])")
      if (notice) notice.textContent = "GitHub ogranicza tempo, wznowienie za " + clock(Number(notice.dataset.rateUntil) - Date.now())
    }, 1000)
    try {
      const result = await runCapture(hits, {
        ...source, library, github, overwrite, sleep, stopping: () => stopping,
        fetchPhoto: url => fetchPhoto(url, AbortSignal.timeout(30_000)),
        fetchRecipeHtml: url => inTab("recipe", [url]),
        parse: (html, url) => globalThis.Cookidoo.parseCookidoo(new DOMParser().parseFromString(html, "text/html"), url),
        update: ({ changed, ...progress }) => show({ ...state, ...progress, type: "running", time: Date.now() }, changed)
      })
      const saved = result.rows.filter(isSaved).map(row => row.id)
      let categoryMessage
      if (!result.fatal || saved.length) {
        const stop = root.querySelector('[data-action="stop"]')
        if (stop) stop.disabled = true
        show({ ...state, updatingCategories: true })
        categoryMessage = await updateCategories(saved)
      }
      if (result.fatal) failed(result.fatal, result.rows, categoryMessage)
      else show({ ...result, type: "done", appUrl: settings.appUrl, categoryMessage })
    } catch (error) {
      failed(error)
    } finally {
      clearInterval(timer)
    }
  }

  root.addEventListener("input", event => {
    if (state.type !== "filter" || !["rating", "reviews", "overwrite"].includes(event.target.id)) return
    const rating = root.querySelector("#rating")
    const reviews = root.querySelector("#reviews")
    const overwrite = root.querySelector("#overwrite").checked
    const valid = rating.validity.valid && reviews.validity.valid && Number.isSafeInteger(reviews.valueAsNumber)
    const thresholds = { rating: rating.valueAsNumber, reviews: reviews.valueAsNumber }
    if (valid) void chrome.storage.local.set({ bulkFilter: thresholds }).catch(() => {})
    void updatePreview({ ...state, ...thresholds, overwrite, valid }, 400)
  })
  root.addEventListener("click", event => {
    const control = event.target.closest("[data-action]")
    switch (control?.dataset.action) {
      case "reload": void connect(true); break
      case "connect": void connect(); break
      case "options": void chrome.runtime.openOptionsPage(); break
      case "save":
        if (!categories?.busy && state.pending?.length) {
          overwrite = state.overwrite
          void capture(state.pending)
        }
        break
      case "categories": void backfillCategories(); break
      case "retry": void capture(state.rows.filter(row => row.status === "failed" || (state.type === "error" && row.status === "skipped"))); break
      case "stop":
        stopping = true
        control.disabled = true
        control.textContent = "Zatrzymywanie…"
        break
    }
  })
  root.addEventListener("error", event => {
    if (event.target.matches(".thumb img")) event.target.remove()
  }, true)
  void connect()
}

if (typeof document !== "undefined") runPage(document.querySelector("#bulk-state"))
