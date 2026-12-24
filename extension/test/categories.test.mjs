import assert from "node:assert/strict"
import test from "node:test"
import { AlgoliaError } from "../bulk-search.js"
import { categoryRequests, lookupCategories, mergeCategories, missingIds, syncCategories } from "../categories.js"
import { createGitHub } from "../github.js"

const indexName = "recipes-production-pl-by-totalTime-asc"
const objectId = request => request.filters.split(":")[1]
const responseFor = id => ({
  nbHits: id === "r9997" ? 0 : 1,
  ...(id === "r675139" && { facets: { "categories.id": { "VrkNavCategory-RPF-004": 1, "VrkNavCategory-RPF-003": 1 } } })
})

test("facet requests match the Cookidoo request contract", () => {
  assert.deepEqual(categoryRequests(["r675139"], indexName), [{
    indexName, query: "", hitsPerPage: 0, facets: ["categories.id"],
    filters: "objectID:r675139", analytics: false, clickAnalytics: false
  }])
})

test("lookup sends up to 50 unique IDs per POST, preserving raw category IDs", async () => {
  const ids = ["r675139", "r111569", "r9997", ...Array.from({ length: 98 }, (_, i) => "r" + i)]
  const batches = []
  const found = await lookupCategories([...ids, "r675139"], {
    indexName,
    post: async requests => {
      batches.push(requests.map(objectId))
      return requests.map(request => responseFor(objectId(request)))
    }
  })
  assert.deepEqual(batches.map(batch => batch.length), [50, 50, 1])
  assert.deepEqual(batches.flat(), ids)
  assert.equal(found.size, ids.length)
  assert.deepEqual(found.get("r675139"), ["VrkNavCategory-RPF-003", "VrkNavCategory-RPF-004"])
  assert.deepEqual(found.get("r111569"), [])
  assert.deepEqual(found.get("r9997"), [])
})

test("lookup rejects malformed results instead of recording missing categories", async () => {
  for (const results of [null, [], [null], [{}], [{ nbHits: -1 }], [{ nbHits: 2 }], [{ nbHits: "1" }],
    [{ nbHits: 1, facets: [] }], [{ nbHits: 1, facets: { "categories.id": null } }],
    [{ nbHits: 1, facets: { "categories.id": { wrong: "1" } } }],
    [{ nbHits: 0, facets: { "categories.id": { unexpected: 1 } } }]
  ]) {
    await assert.rejects(lookupCategories(["r1"], { indexName, post: async () => results }), AlgoliaError)
  }
})

test("merge retains old IDs and treats empty arrays as already looked up", () => {
  const file = { schema: 1, recipes: { r90: [], r20: ["B"] } }
  assert.deepEqual(missingIds(file, new Set(["r90", "r60", "r20"])), ["r60"])
  const result = mergeCategories(file, new Map([["r10", ["Z", "A"]], ["r20", ["B"]], ["r60", []]]))
  assert.deepEqual(result, { data: { schema: 1, recipes: { r10: ["A", "Z"], r20: ["B"], r60: [], r90: [] } }, changed: 2 })
  assert.deepEqual(Object.keys(result.data.recipes), ["r10", "r20", "r60", "r90"])
  assert.deepEqual(file.recipes, { r90: [], r20: ["B"] })
  assert.deepEqual(missingIds(null, ["r90"]), ["r90"])
  assert.throws(() => mergeCategories({ schema: 2, recipes: {} }, new Map()))
})

test("does not publish an unreadable category map when an existing recipe key is malformed", () => {
  const file = { schema: 1, recipes: { R42: ["A"] } }
  assert.throws(() => mergeCategories(file, new Map([["r43", ["B"]]])), /kategorii/)
})

test("sync backfills missing IDs, refreshes saved IDs and writes only once", async () => {
  const encode = data => Buffer.from(JSON.stringify(data)).toString("base64")
  let content = encode({ schema: 1, recipes: { r111569: ["old"], r90: [] } })
  let writes = 0
  const github = createGitHub({ token: "token", repo: "owner/repo" }, {
    fetch: async (url, init) => {
      if (url.includes("/git/trees/")) {
        return Response.json({ tree: ["r111569", "r675139", "r9997", "r90"].map(id => ({ type: "blob", path: "recipes/" + id + ".json" })) })
      }
      if (init.method === "PUT") {
        content = JSON.parse(init.body).content
        writes++
        return new Response()
      }
      return Response.json({ sha: "sha", encoding: "base64", content })
    }
  })
  const lookups = []
  const lookup = ids => {
    lookups.push(ids)
    return lookupCategories(ids, { indexName, post: async requests => requests.map(request => responseFor(objectId(request))) })
  }
  const args = { github, lookup, refresh: ["r111569", "r675139"] }
  assert.deepEqual(await syncCategories(args), { lookedUp: 3, changed: 3 })
  assert.deepEqual(await syncCategories(args), { lookedUp: 2, changed: 0 })
  assert.deepEqual(await syncCategories({ ...args, refresh: [] }), { lookedUp: 0, changed: 0 })
  assert.deepEqual(lookups, [["r111569", "r675139", "r9997"], ["r111569", "r675139"]])
  assert.equal(writes, 1)
})
