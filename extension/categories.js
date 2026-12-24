import { AlgoliaError } from "./bulk-search.js"

export const categoriesPath = "categories.json"
const batchSize = 50
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value)

export function categoryRequests(ids, indexName) {
  return Array.from(ids, id => ({
    indexName, query: "", hitsPerPage: 0, facets: ["categories.id"],
    filters: "objectID:" + id, analytics: false, clickAnalytics: false
  }))
}

function categoryIds(result) {
  if (!isRecord(result) || result.status >= 400 || (result.nbHits !== 0 && result.nbHits !== 1) ||
      (result.facets !== undefined && !isRecord(result.facets))) throw new AlgoliaError()
  const facet = result.facets?.["categories.id"]
  if (facet !== undefined && (!isRecord(facet) ||
      Object.entries(facet).some(([id, count]) => !id || count !== 1 || result.nbHits === 0))) throw new AlgoliaError()
  return Object.keys(facet ?? {}).sort()
}

export async function lookupCategories(ids, { indexName, post }) {
  const unique = [...new Set(ids)]
  const found = new Map()
  for (let start = 0; start < unique.length; start += batchSize) {
    const batch = unique.slice(start, start + batchSize)
    const results = await post(categoryRequests(batch, indexName))
    if (!Array.isArray(results) || results.length !== batch.length) throw new AlgoliaError()
    batch.forEach((id, index) => found.set(id, categoryIds(results[index])))
  }
  return found
}

function recipeMap(file) {
  if (file === null) return {}
  if (file?.schema !== 1 || !isRecord(file.recipes) || Object.entries(file.recipes).some(
    ([recipe, ids]) => !/^r\d+$/.test(recipe) || !Array.isArray(ids) || ids.some(id => typeof id !== "string")
  )) throw new Error("Nie udało się odczytać kategorii w bibliotece.")
  return file.recipes
}

export function mergeCategories(file, found) {
  const entries = new Map(Object.entries(recipeMap(file)))
  let changed = 0
  for (const [id, values] of found) {
    const ids = [...new Set(values)].sort()
    const previous = entries.get(id)
    if (!previous || previous.length !== ids.length || ids.some((value, index) => value !== previous[index])) {
      entries.set(id, ids)
      changed++
    }
  }
  const recipes = Object.fromEntries([...entries.keys()].sort().map(id => [id, entries.get(id)]))
  return { data: { schema: 1, recipes }, changed }
}

export function missingIds(file, libraryIds) {
  const recipes = recipeMap(file)
  return [...libraryIds].filter(id => !Object.hasOwn(recipes, id))
}

/** Merges the found categories into the library's file. A concurrent change is read and merged again once. */
export async function saveCategories(github, found, current) {
  for (let attempt = 0; ; attempt++) {
    const { data, changed } = mergeCategories(current ? current.data : null, found)
    if (!changed) return 0
    try {
      await github.writeJson(categoriesPath, data, "Zaktualizuj kategorie (" + changed + ")", current?.sha)
      return changed
    } catch (error) {
      if (attempt || ![409, 422].includes(error.status)) throw error
      current = await github.readJson(categoriesPath)
    }
  }
}

/** Looks up the recipes to refresh and every library recipe the file does not know yet. */
export async function syncCategories({ github, lookup, refresh = [] }) {
  const { ids: libraryIds } = await github.listLibrary()
  const current = await github.readJson(categoriesPath)
  const ids = [...new Set([...refresh, ...missingIds(current ? current.data : null, libraryIds)])]
  if (!ids.length) return { lookedUp: 0, changed: 0 }
  const found = await lookup(ids)
  return { lookedUp: found.size, changed: await saveCategories(github, found, current) }
}
