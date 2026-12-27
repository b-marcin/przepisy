import assert from "node:assert/strict"
import test from "node:test"
import { createGitHub } from "../github.js"

const recipe = {
  id: "r42", title: "Żurek", image: null, ingredientGroups: [{ items: [{ text: "woda" }] }],
  stepGroups: [{ steps: [{ segments: [{ kind: "text", text: "Gotuj" }] }] }]
}
const photo = { mime: "image/webp", extension: "webp", content: "cGhvdG8=" }
const capture = { recipe, photo }
const config = { token: "example-token", repo: "owner/recipes" }

function fixture({ revisions = [[]], conflict = 409, failTree = false, limits = [] } = {}) {
  const calls = [], notices = []
  let time = 0, index = 0
  const github = createGitHub(config, {
    fetch: async (url, init) => {
      const path = url.split("/repos/owner/recipes")[1]
      calls.push({ method: init.method, path, body: init.body && JSON.parse(init.body), time })
      if (limits.length) return limits.shift()
      const json = Response.json
      switch (path) {
        case "": return json({ default_branch: "release/main" })
        case "/git/ref/heads/release/main": return json({ object: { sha: "head" + index } })
        case "/git/commits/head" + index: return json({ tree: { sha: "base" + index } })
        case "/git/trees/base" + index + "?recursive=1":
          return json({ tree: revisions[index].map(path => ({ type: "blob", path })) })
        case "/contents/recipes/r42.json?ref=head" + index: {
          const path = revisions[index].find(path => path.startsWith("images/"))
          const image = path && { path, mime: path.endsWith("jpg") ? "image/jpeg" : "image/avif", width: 800, height: 600 }
          return json({ sha: "existing", encoding: "base64", content: Buffer.from(JSON.stringify({ ...recipe, image })).toString("base64") })
        }
        case "/git/blobs": return json({ sha: "blob" })
        case "/git/trees": return failTree ? new Response(null, { status: 500 }) : json({ sha: "tree" + index })
        case "/git/commits": return json({ sha: "commit" + index })
        case "/git/refs/heads/release/main":
          return ++index < revisions.length ? new Response(null, { status: conflict }) : json({})
        default: throw Error("Unexpected request " + path)
      }
    },
    sleep: async ms => { time += ms }, now: () => time, onWait: until => notices.push(until)
  })
  const at = path => calls.filter(call => call.path === path).map(call => call.body)
  return { github, calls, at, notices }
}

test("single and batch publish the same bytes and only advance a complete tree", async context => {
  const old = "images/r42.jpg"
  const batch = fixture({ revisions: [[old]] })
  const result = await batch.github.flushBatch([capture], { overwrite: true })
  assert.deepEqual(result.get("r42"), { path: "images/r42.webp", mime: "image/webp", width: null, height: null })
  assert.deepEqual(batch.at("/git/blobs"), [{ content: photo.content, encoding: "base64" }])
  const [{ tree, base_tree }] = batch.at("/git/trees")
  assert.equal(base_tree, "base0")
  assert.deepEqual(tree.slice(0, 2), [
    { path: "images/r42.webp", mode: "100644", type: "blob", sha: "blob" },
    { path: old, mode: "100644", type: "blob", sha: null }
  ])
  assert.equal(tree[2].path, "recipes/r42.json")
  assert.deepEqual(batch.at("/git/commits"), [{ message: "Dodaj 1 przepis z Cookidoo", tree: "tree0", parents: ["head0"] }])
  assert.deepEqual(batch.at("/git/refs/heads/release/main"), [{ force: false, sha: "commit0" }])
  assert.deepEqual(batch.calls.filter(c => c.method !== "GET").map(c => c.time), [0, 1000, 2000, 3000])
  const popup = fixture({ revisions: [["recipes/r42.json", old]] })
  context.mock.method(globalThis, "fetch", async () => new Response("photo", { headers: { "Content-Type": "image/webp" } }))
  await popup.github.saveRecipe({ recipe, imageUrl: "https://assets.tmecosys.com/photo" }, () => {}, true)
  assert.deepEqual(popup.at("/git/trees"), batch.at("/git/trees"))
  assert.equal(popup.at("/git/commits")[0].message, "Zaktualizuj przepis: Żurek")
})

test("a missing step or failed tree cannot replace a recipe or publish an image alone", async context => {
  const { github, calls } = fixture({ failTree: true })
  await assert.rejects(github.saveRecipe({ recipe: { ...recipe, stepGroups: [] } }, () => {}, true), /Brak kroków/)
  assert.equal(calls.length, 0)
  context.mock.method(globalThis, "fetch", async () => new Response("photo", { headers: { "Content-Type": "image/webp" } }))
  await assert.rejects(github.saveRecipe({ recipe, imageUrl: "https://assets.tmecosys.com/photo" }, () => {}, true), { status: 500 })
  assert.ok(calls.some(c => c.path === "/git/blobs"))
  assert.ok(!calls.some(c => c.method === "PUT" || c.method === "PATCH"))
})

test("a failed replacement keeps the latest committed image and metadata, including on retry", async context => {
  const { github, at } = fixture({ revisions: [
    ["recipes/r42.json", "images/r42.jpg"], ["recipes/r42.json", "images/r42.avif"],
  ] })
  context.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }))
  const result = await github.saveRecipe({ recipe, imageUrl: "https://assets.tmecosys.com/photo" }, () => {}, true)
  assert.equal(result.withoutPhoto, false)
  const trees = at("/git/trees").map(body => body.tree)
  assert.deepEqual(trees.map(tree => tree.map(entry => entry.path)), [["recipes/r42.json"], ["recipes/r42.json"]])
  assert.deepEqual(trees.map(tree => JSON.parse(tree[0].content).image), [
    { path: "images/r42.jpg", mime: "image/jpeg", width: 800, height: 600 },
    { path: "images/r42.avif", mime: "image/avif", width: 800, height: 600 }
  ])
})

test("download failure still permits a new recipe without a photo", async context => {
  const { github, at } = fixture()
  context.mock.method(globalThis, "fetch", async () => new Response(null, { status: 500 }))
  const steps = []
  assert.deepEqual(await github.saveRecipe({ recipe, imageUrl: "https://assets.tmecosys.com/photo" }, step => steps.push(step)), { withoutPhoto: true })
  assert.deepEqual(steps, ["recipe"])
  assert.deepEqual(JSON.parse(at("/git/trees")[0].tree[0].content), recipe)
  assert.equal(at("/git/commits")[0].message, "Dodaj przepis: Żurek")
})

for (const conflict of [409, 422]) test(conflict + " rebuilds against current images and reuses the upload", async () => {
  const { github, at } = fixture({ revisions: [["images/r42.jpg"], ["images/r42.avif"]], conflict })
  await github.flushBatch([capture], { overwrite: true })
  assert.equal(at("/git/blobs").length, 1)
  assert.deepEqual(at("/git/trees").map(({ tree, base_tree }) => [base_tree, tree[1].path]), [
    ["base0", "images/r42.jpg"], ["base1", "images/r42.avif"]
  ])
  assert.equal(at("/git/refs/heads/release/main")[1].sha, "commit1")
})

test("create-only skips a recipe that appears after preview or after a ref conflict", async () => {
  for (const revisions of [[["recipes/r42.json"]], [[], ["recipes/r42.json"]]]) {
    const { github, at } = fixture({ revisions })
    assert.deepEqual(await github.flushBatch([capture]), new Map())
    assert.equal(at("/git/trees").length, revisions.length - 1)
    assert.equal(at("/git/refs/heads/release/main").length, revisions.length - 1)
  }
})

test("rate limits delay and retry the same request", async () => {
  const { github, calls, notices } = fixture({ limits: [
    new Response(null, { status: 429, headers: { "retry-after": "45" } }),
    new Response(null, { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "50" } })
  ] })
  await github.flushBatch([capture])
  assert.deepEqual(notices, [45000, null, 50000, null])
  assert.deepEqual(calls.slice(0, 3).map(c => [c.path, c.time]), [["", 0], ["", 45000], ["", 50000]])
})

test("bulk reads wait until an absolute Retry-After time", async () => {
  const { github, notices, calls } = fixture({ limits: [
    new Response(null, { status: 429, headers: { "Retry-After": new Date(180_000).toUTCString() } }),
    Response.json({ tree: [] })
  ] })
  await github.listLibrary()
  assert.deepEqual(calls.map(call => call.time), [0, 180_000])
  assert.deepEqual(notices, [180_000, null])
})

test("bulk reads wait for a depleted budget even when Retry-After is shorter", async () => {
  const { github, calls } = fixture({ limits: [
    new Response(null, { status: 403, headers: {
      "retry-after": "5", "x-ratelimit-remaining": "0", "x-ratelimit-reset": "120"
    } }),
    Response.json({ tree: [] })
  ] })
  await github.listLibrary()
  assert.deepEqual(calls.map(call => call.time), [0, 120_000])
})

test("one recursive tree request indexes existing recipes and matching images", async () => {
  const { github, calls } = fixture({ limits: [Response.json({ tree: [
    { path: "recipes/r42.json", type: "blob" }, { path: "images/r42.avif", type: "blob" },
    { path: "images/r42.jpg", type: "blob" }, { path: "user/r43.json", type: "blob" },
    { path: "recipes/nested/r44.json", type: "blob" }
  ] })] })
  assert.deepEqual(await github.listLibrary(), {
    ids: new Set(["r42"]), images: new Map([["r42", ["images/r42.avif", "images/r42.jpg"]]])
  })
  assert.deepEqual(calls.map(call => call.path), ["/git/trees/HEAD?recursive=1"])
})

test("noncanonical recipe paths cannot hide valid captures or add invalid category keys", async () => {
  const { github } = fixture({ revisions: [["recipes/R42.json", "recipes/r43.JSON", "Recipes/r44.json", "recipes/r45.json"]] })
  const { ids } = await github.listLibrary("base0")
  assert.deepEqual([...ids], ["r45"])
})

test("updating a photo only deletes the recipe's previous image files", async () => {
  const { github, at } = fixture({ revisions: [["recipes/r42.json", "images/r42.jpg", "images/r42.txt", "images/r42.backup.jpg"]] })
  await github.flushBatch([capture], { overwrite: true })
  const [{ tree }] = at("/git/trees")
  assert.deepEqual(tree.filter(file => file.sha === null).map(file => file.path), ["images/r42.jpg"])
})

test("a truncated fallback tree cannot turn an unknown recipe into a new one", async () => {
  const { github, calls } = fixture({ limits: [
    Response.json({ default_branch: "release/main" }),
    Response.json({ object: { sha: "head0" } }),
    Response.json({ tree: { sha: "base0" } }),
    Response.json({ truncated: true, tree: [] }),
    Response.json({ truncated: true, tree: [] })
  ] })
  await assert.rejects(github.flushBatch([capture]), /odczytać wszystkie przepisy/)
  assert.ok(calls.every(call => call.method === "GET"))
})

test("bulk reads wait on headerless rate limits but surface ordinary permission errors", async () => {
  for (const response of [
    new Response(null, { status: 429 }),
    Response.json({ message: "You have exceeded a secondary rate limit." }, { status: 403 })
  ]) {
    const { github, notices, calls } = fixture({ limits: [response, Response.json({ tree: [] })] })
    assert.equal((await github.listLibrary()).ids.size, 0)
    assert.deepEqual(calls.map(call => call.time), [0, 60_000])
    assert.deepEqual(notices, [60_000, null])
  }
  const denied = fixture({ limits: [Response.json({ message: "Resource not accessible" }, { status: 403 })] })
  await assert.rejects(denied.github.listLibrary(), { status: 403 })
  assert.deepEqual(denied.notices, [])
})
