import assert from "node:assert/strict"
import test from "node:test"
import { createGitHub } from "../github.js"

const config = { token: "example-token", repo: "owner/recipes" }
const recipe = { id: "r42", title: "Żurek", image: null }
const photo = { mime: "image/webp", extension: "webp", content: "cGhvdG8=" }
const ok = Response.json
const success = [
  { sha: "blob" }, { default_branch: "release/main" }, { object: { sha: "head" } },
  { tree: { sha: "base" } }, { sha: "tree" }, { sha: "commit" }, {}
]
const paths = [
  ["POST", "/git/blobs"], ["GET", ""], ["GET", "/git/ref/heads/release/main"], ["GET", "/git/commits/head"],
  ["POST", "/git/trees"], ["POST", "/git/commits"], ["PATCH", "/git/refs/heads/release/main"]
]

function fixture(responses) {
  const calls = []
  const sleeps = []
  const notices = []
  let time = 0
  const github = createGitHub(config, {
    fetch: async (url, init) => {
      calls.push({
        method: init.method ?? "GET", path: url.split("/repos/owner/recipes")[1],
        body: init.body && JSON.parse(init.body), time
      })
      assert.ok(responses.length, "unexpected request " + url)
      const response = responses.shift()
      return response instanceof Response ? response : ok(response)
    },
    sleep: async ms => { time += ms; sleeps.push(ms) },
    now: () => time,
    onWait: until => notices.push(until)
  })
  return { github, calls, sleeps, notices }
}

test("batch creates blobs and one fast-forward commit, deletes the old image, and matches popup JSON bytes", async context => {
  const { github, calls } = fixture([...success])
  const oldImage = "images/r42.jpg"
  await github.flushBatch([{ recipe, photo }], new Map([[recipe.id, [oldImage]]]))
  assert.deepEqual(calls.map(({ method, path }) => [method, path]), paths)
  assert.deepEqual(calls[0].body, { content: photo.content, encoding: "base64" })
  assert.deepEqual(calls[6].body, { force: false, sha: "commit" })
  assert.deepEqual(calls[5].body, { message: "Dodaj 1 przepis z Cookidoo", tree: "tree", parents: ["head"] })
  const { base_tree, tree } = calls[4].body
  assert.equal(base_tree, "base")
  assert.deepEqual(tree.slice(0, 2), [
    { path: "images/r42.webp", mode: "100644", type: "blob", sha: "blob" },
    { path: oldImage, mode: "100644", type: "blob", sha: null }
  ])
  const writes = calls.filter(call => call.method !== "GET")
  assert.deepEqual(writes.map(call => call.time), [0, 1000, 2000, 3000])
  const popup = fixture([new Response(null, { status: 404 }), new Response(null, { status: 404 }), {}, {}])
  context.mock.method(globalThis, "fetch", async () => new Response("photo", { headers: { "Content-Type": "image/webp" } }))
  await popup.github.saveRecipe({ recipe, imageUrl: "https://assets.tmecosys.com/photo" }, () => {})
  const popupJSON = Buffer.from(popup.calls.at(-1).body.content, "base64")
  assert.deepEqual(Buffer.from(tree[2].content), popupJSON)
})

for (const status of [409, 422]) test(status + " refreshes the head and builds again with the same blob", async () => {
  const { github, calls } = fixture([...success.slice(0, -1), new Response(null, { status }),
    { object: { sha: "head2" } }, { tree: { sha: "base2" } }, { sha: "tree2" }, { sha: "commit2" }, {}])
  await github.flushBatch([{ recipe, photo }], new Map())
  assert.deepEqual(calls.map(({ method, path }) => [method, path]), [...paths,
    ["GET", "/git/ref/heads/release/main"], ["GET", "/git/commits/head2"], ["POST", "/git/trees"],
    ["POST", "/git/commits"], ["PATCH", "/git/refs/heads/release/main"]])
  assert.deepEqual(calls[9].body, { ...calls[4].body, base_tree: "base2" })
  assert.equal(calls[11].body.sha, "commit2")
})

test("GitHub rate limits wait through injected sleep and retry the identical request", async () => {
  const { github, calls, notices, sleeps } = fixture([
    new Response(null, { status: 429, headers: { "retry-after": "45" } }),
    ...success.slice(0, 1), new Response(null, { status: 403, headers: {
      "x-ratelimit-remaining": "0", "x-ratelimit-reset": "50"
    } }), ...success.slice(1)
  ])
  await github.flushBatch([{ recipe, photo }], new Map())
  assert.deepEqual(sleeps, [45_000, 5000, 1000, 1000])
  assert.deepEqual(notices, [45_000, null, 50_000, null])
  assert.deepEqual({ ...calls[0], time: 45_000 }, calls[1])
  assert.deepEqual({ ...calls[2], time: 50_000 }, calls[3])
})

test("one recursive tree request indexes existing recipes and matching images", async () => {
  const { github, calls } = fixture([{ tree: [
    { path: "recipes/r42.json", type: "blob" }, { path: "images/r42.avif", type: "blob" },
    { path: "images/r42.jpg", type: "blob" }, { path: "user/r43.json", type: "blob" },
    { path: "recipes/nested/r44.json", type: "blob" }
  ] }])
  assert.deepEqual(await github.listLibrary(), {
    ids: new Set(["r42"]), images: new Map([["r42", ["images/r42.avif", "images/r42.jpg"]]])
  })
  assert.deepEqual(calls.map(call => call.path), ["/git/trees/HEAD?recursive=1"])
})

test("bulk reads wait on headerless rate limits but surface ordinary permission errors", async () => {
  for (const response of [
    new Response(null, { status: 429 }),
    ok({ message: "You have exceeded a secondary rate limit." }, { status: 403 })
  ]) {
    const { github, notices, sleeps } = fixture([response, { tree: [] }])
    assert.equal((await github.listLibrary()).ids.size, 0)
    assert.deepEqual(sleeps, [60_000])
    assert.deepEqual(notices, [60_000, null])
  }
  const denied = fixture([ok({ message: "Resource not accessible" }, { status: 403 })])
  await assert.rejects(denied.github.listLibrary(), { status: 403 })
  assert.deepEqual(denied.sleeps, [])
})
