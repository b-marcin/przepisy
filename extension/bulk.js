import { normalizeSettings, readSettings } from "./settings.js"
import { createGitHub, fetchPhoto } from "./github.js"
import { AlgoliaError, createSearchClient, planSearch, searchRecipes } from "./bulk-search.js"
import { runCapture } from "./bulk-run.js"
import { clock, render, renderPreview, renderRunningSummary, renderRunRow } from "./bulk-view.js"

export { render }

const initial = { rating: 4.6, reviews: 1000, overwrite: false }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

class CookidooTabError extends Error {
  constructor() {
    super("Karta Cookidoo została zamknięta lub opuściła wyniki wyszukiwania.")
    this.name = "CookidooTabError"
  }
}

function runPage(root) {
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
  let queue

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

  function failed(error, rows) {
    const tabGone = error instanceof CookidooTabError
    show(tabGone && !rows ? { type: "tabGone" } : {
      type: "error", tabGone, rows, message: error.message || "Wystąpił nieoczekiwany błąd.",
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
      const [{ result } = {}] = await chrome.scripting.executeScript({
        target: { tabId }, world: "MAIN",
        func: async (expected, name, args) => {
          if (location.origin !== expected.origin || location.pathname.split("/")[2] !== expected.lang ||
              !location.pathname.startsWith("/search/")) return { moved: true }
          try {
            if (name === "capture") return { value: window.__przepisySearch ?? null }
            if (name === "post") {
              const [url, request] = args
              // A Blob keeps the extension's own query out of the page's string-body capture.
              const body = new Blob([JSON.stringify({ requests: [request] })], { type: "text/plain;charset=UTF-8" })
              const response = await fetch(url, {
                method: "POST", body, credentials: "omit", redirect: "error", signal: AbortSignal.timeout(30_000)
              })
              const data = await response.json().catch(() => ({}))
              const result = data.results?.[0]
              const status = result?.status ?? response.status
              return { value: { ok: response.ok && status < 400, status, message: result?.message ?? data.message, result } }
            }
            if (name === "token") {
              const response = await fetch("/search/api/subscription/token", {
                credentials: "include", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(30_000)
              })
              const data = response.ok ? await response.json().catch(() => ({})) : {}
              return { value: { ok: response.ok, redirected: response.redirected, apiKey: data.apiKey } }
            }
            const response = await fetch(args[0], { credentials: "include", signal: AbortSignal.timeout(45_000) })
            return { value: { status: response.status, finalUrl: response.url, html: response.ok ? await response.text() : "" } }
          } catch {
            return { failed: true }
          }
        },
        args: [route, operation, args]
      })
      if (result?.moved) throw new CookidooTabError()
      if (result?.failed) {
        if (operation === "token") return { ok: false }
        if (operation === "post") throw new AlgoliaError()
        throw new Error("Nie udało się połączyć z Cookidoo.")
      }
      if (!result) throw new CookidooTabError()
      return result.value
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
      const post = createSearchClient(captured, { post: (...args) => inTab("post", args), token: () => inTab("token") })
      search = { request: captured.request, post }
      const [summary, snapshot, stored] = await Promise.all([
        post(planSearch(captured.request, 0, 1)),
        library ?? github.listLibrary(),
        chrome.storage.local.get("bulkFilter")
      ])
      if (!Number.isSafeInteger(summary.nbHits) || summary.nbHits < 0) throw new AlgoliaError()
      library = snapshot
      const { rating = initial.rating, reviews = initial.reviews } = stored.bulkFilter ?? {}
      await updatePreview({ ...initial, rating, reviews, query: captured.request.query, total: summary.nbHits, type: "filter" })
    } catch (error) {
      failed(error)
    }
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
        ...source, library, github, sleep, stopping: () => stopping,
        fetchPhoto: url => fetchPhoto(url, AbortSignal.timeout(30_000)),
        fetchRecipeHtml: url => inTab("recipe", [url]),
        parse: (html, url) => globalThis.Cookidoo.parseCookidoo(new DOMParser().parseFromString(html, "text/html"), url),
        update: ({ changed, ...progress }) => show({ ...state, ...progress, type: "running", time: Date.now() }, changed)
      })
      if (result.fatal) failed(result.fatal, result.rows)
      else show({ ...result, type: "done", appUrl: settings.appUrl })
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
      case "save": if (state.pending?.length) void capture(state.pending); break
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
