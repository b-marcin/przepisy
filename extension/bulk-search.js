export class CookidooSessionError extends Error {
  constructor() {
    super("Zaloguj się do Cookidoo w tej karcie i spróbuj ponownie.")
  }
}

export class AlgoliaError extends Error {
  constructor() {
    super("Wyszukiwanie Cookidoo jest chwilowo niedostępne. Spróbuj ponownie.")
  }
}

const length = 1000
const omitted = [
  "page", "hitsPerPage", "offset", "length", "facets", "facetingAfterDistinct", "maxValuesPerFacet",
  "sortFacetValuesBy", "analyticsTags", "attributesToHighlight", "highlightPreTag", "highlightPostTag",
  "restrictHighlightAndSnippetArrays", "attributesToSnippet", "snippetEllipsisText"
]

export function thumbnail(template) {
  if (typeof template !== "string") return null
  const url = URL.parse(template.replace("{assethost}", "assets.tmecosys.com")
    .replace("{transformation}", "t_web_rdp_recipe_584x480"))
  return url?.origin === "https://assets.tmecosys.com" && !url.username && !url.password ? url.href : null
}

export function planSearch(request, offset, size, filters = []) {
  const base = { ...request }
  for (const field of omitted) delete base[field]
  const original = Array.isArray(base.numericFilters) ? base.numericFilters :
    typeof base.numericFilters === "string" && base.numericFilters.trim() ? [base.numericFilters] : []
  return {
    ...base, offset, length: size, clickAnalytics: false, analytics: false,
    attributesToRetrieve: ["id", "title", "rating", "numberOfRatings", "image", "totalTime"],
    numericFilters: [...original, ...filters]
  }
}

export async function searchRecipes(request, { rating, reviews }, { post, baseline, active = () => true }) {
  const matches = new Map()

  async function page(filters, offset, size) {
    const result = await post(planSearch(request, offset, size, filters))
    if (!active()) return null
    if (offset > 0 && (result.limited || (result.offset !== undefined && result.offset !== offset))) return { hits: [] }
    if (!Number.isSafeInteger(result.nbHits) || result.nbHits < 0 || !Array.isArray(result.hits)) throw new AlgoliaError()
    return result
  }

  const filters = ["rating>=" + rating, "numberOfRatings>=" + reviews]
  let first = await page(filters, 0, length)
  if (!first) return null
  let scan = false
  let total = baseline
  if (first.nbHits === 0) {
    const probe = await page(["numberOfRatings>=0"], 0, 1)
    if (!probe) return null
    if (probe.nbHits === 0 && baseline !== 0) {
      const unfiltered = await page([], 0, length)
      if (!unfiltered) return null
      total = unfiltered.nbHits
      if (total > 0) {
        scan = true
        first = unfiltered
      }
    }
  }
  let scanned = 0
  let incomplete = false
  for (let offset = 0, current = first; current; offset += length) {
    for (const hit of current.hits) {
      if (typeof hit?.id !== "string" || !/^r\d+$/i.test(hit.id) || typeof hit.title !== "string" ||
          !Number.isFinite(hit.rating) || !Number.isFinite(hit.numberOfRatings) ||
          hit.rating < rating || hit.numberOfRatings < reviews) continue
      const id = hit.id.toLowerCase()
      if (!matches.has(id)) matches.set(id, id === hit.id ? hit : { ...hit, id })
    }
    scanned += current.hits.length
    if (offset + length >= first.nbHits) break
    if (!current.hits.length) {
      incomplete = true
      break
    }
    current = await page(scan ? [] : filters, offset + length, length)
    if (!current) return null
  }
  return {
    hits: [...matches.values()],
    coverage: scan || incomplete || scanned < first.nbHits ? { scanned, total: scan ? total : first.nbHits } : null
  }
}

export function createSearchClient(captured, { post, token }) {
  const url = URL.parse(captured.url)
  if (url?.protocol !== "https:" || url.port || url.username || url.password ||
      !/^[a-z0-9-]+\.algolia\.net$/i.test(url.hostname) || url.pathname !== "/1/indexes/*/queries") throw new AlgoliaError()

  let refreshing
  function refreshKey() {
    refreshing ??= Promise.resolve().then(token).then(refreshed => {
      if (!refreshed.ok || refreshed.redirected || typeof refreshed.apiKey !== "string" || !refreshed.apiKey) {
        throw new CookidooSessionError()
      }
      url.searchParams.set("x-algolia-api-key", refreshed.apiKey)
    }).finally(() => { refreshing = null })
    return refreshing
  }

  return async request => {
    if (!url.searchParams.get("x-algolia-api-key")) await refreshKey()
    const address = url.href
    let response = await post(address, request)
    if ([401, 403].includes(response.status)) {
      if (address === url.href) await refreshKey()
      response = await post(url.href, request)
    }
    if (!Array.isArray(request) && response.status === 400 &&
        /offset|pagination|paginating|paginationLimitedTo/i.test(response.message ?? "")) {
      return { limited: true }
    }
    if (!response.ok) throw new AlgoliaError()
    return response.result ?? {}
  }
}
