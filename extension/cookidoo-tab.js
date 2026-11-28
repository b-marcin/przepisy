import { AlgoliaError, createSearchClient } from "./bulk-search.js"
import { lookupCategories } from "./categories.js"

const appId = "3TA8NT85XJ"

export class CookidooTabError extends Error {
  constructor() {
    super("Karta Cookidoo została zamknięta lub opuściła wyniki wyszukiwania.")
    this.name = "CookidooTabError"
  }
}

export async function inCookidooTab(tabId, route, operation, args = []) {
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target: { tabId }, world: "MAIN",
    func: async (expected, name, args) => {
      const path = location.pathname.replace(/\/$/, "")
      const matches = expected.canonical
        ? location.origin + path === expected.canonical
        : location.origin === expected.origin && path.startsWith("/search/") && path.split("/")[2] === expected.lang
      if (!matches) return { moved: true }

      try {
        if (name === "capture") return { value: window.__przepisySearch ?? null }
        if (name === "post") {
          const [url, requests] = args
          // A Blob keeps the extension's queries out of the page's string-body capture.
          const body = new Blob([JSON.stringify({ requests })], { type: "text/plain;charset=UTF-8" })
          const response = await fetch(url, {
            method: "POST", body, credentials: "omit", redirect: "error", signal: AbortSignal.timeout(30_000)
          })
          const data = await response.json().catch(() => null)
          const results = data?.results
          const error = Array.isArray(results) && (results.find(result => [401, 403].includes(result?.status)) ??
            results.find(result => result?.status >= 400))
          const status = response.ok ? error?.status ?? response.status : response.status
          return { value: { ok: response.ok && !error, status, message: error?.message ?? data?.message, results } }
        }
        if (name === "token") {
          const response = await fetch("/search/api/subscription/token", {
            credentials: "include", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(30_000)
          })
          const data = response.ok ? await response.json().catch(() => null) : null
          return { value: { ok: response.ok, redirected: response.redirected, apiKey: data?.apiKey } }
        }
        const response = await fetch(args[0], { credentials: "include", signal: AbortSignal.timeout(45_000) })
        return { value: { status: response.status, finalUrl: response.url, html: response.ok ? await response.text() : "" } }
      } catch {
        return { failed: true }
      }
    },
    args: [route, operation, args]
  })
  if (!result || result.moved) throw new CookidooTabError()
  if (!result.failed) return result.value
  if (operation === "token") return { ok: false }
  if (operation === "post") throw new AlgoliaError()
  throw new Error("Nie udało się połączyć z Cookidoo.")
}

export function createTabSearchClient(inTab, captured) {
  const url = captured?.url ?? "https://" + appId.toLowerCase() + "-dsn.algolia.net/1/indexes/*/queries?x-algolia-application-id=" + appId
  return createSearchClient({ url }, {
    token: () => inTab("token"),
    post: async (url, request) => {
      const batch = Array.isArray(request)
      const response = await inTab("post", [url, batch ? request : [request]])
      return { ...response, result: batch ? response.results : response.results?.[0] }
    }
  })
}

export function recipeCategoryLookup(tabId, route) {
  const indexName = "recipes-production-" + route.lang.split(/[-_]/)[0].toLowerCase()
  const post = createTabSearchClient((operation, args) => inCookidooTab(tabId, route, operation, args))
  return ids => lookupCategories(ids, { indexName, post })
}
