import assert from "node:assert/strict"
import test from "node:test"
import { createGitHub } from "../github.js"
import { render } from "../popup.js"

const config = { token: "example-token", repo: "owner/recipes" }
const recipe = { id: "r42", title: "Żurek", image: null }
const imageUrl = "https://assets.tmecosys.com/soup.jpg"
const json = value => Response.json(value)
const status = code => new Response(null, { status: code })

test("re-capture uploads the photo first and retries a stale image SHA exactly once", async context => {
  const calls = []
  const responses = [
    json({ sha: "recipe-sha" }),
    new Response(Uint8Array.of(1, 2, 3), { headers: { "Content-Type": "image/avif" } }),
    json({ sha: "image-sha" }),
    status(409),
    json({ sha: "newer-sha" }),
    status(200),
    status(200)
  ]
  context.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", headers: init?.headers, body: init?.body })
    return responses.shift()
  })
  const stages = []
  const saved = await createGitHub(config).saveRecipe({ recipe, imageUrl }, step => stages.push(step))

  assert.deepEqual(calls.map(call => [call.method, new URL(call.url).pathname]), [
    ["GET", "/repos/owner/recipes/contents/recipes/r42.json"],
    ["GET", "/soup.jpg"],
    ["GET", "/repos/owner/recipes/contents/images/r42.avif"],
    ["PUT", "/repos/owner/recipes/contents/images/r42.avif"],
    ["GET", "/repos/owner/recipes/contents/images/r42.avif"],
    ["PUT", "/repos/owner/recipes/contents/images/r42.avif"],
    ["PUT", "/repos/owner/recipes/contents/recipes/r42.json"]
  ])
  assert.equal(calls[0].headers.Authorization, "Bearer example-token")
  assert.equal(calls[1].headers, undefined)
  assert.deepEqual(JSON.parse(calls[3].body), { message: "Zaktualizuj przepis: Żurek", content: "AQID", sha: "image-sha" })
  assert.equal(JSON.parse(calls[5].body).sha, "newer-sha")
  const write = JSON.parse(calls[6].body)
  assert.equal(write.sha, "recipe-sha")
  assert.deepEqual(JSON.parse(Buffer.from(write.content, "base64").toString("utf8")), {
    ...recipe, image: { path: "images/r42.avif", mime: "image/avif", width: null, height: null }
  })
  assert.deepEqual(stages, ["recipe"])
  assert.deepEqual(saved, { withoutPhoto: false })
})

test("a photo that cannot be stored still saves the recipe without an image", async context => {
  const responses = [
    status(404), new Response("photo", { headers: { "Content-Type": "image/webp" } }),
    status(404), status(422), json({ sha: "other-upload" }), status(422), status(200)
  ]
  const fetch = context.mock.method(globalThis, "fetch", async () => responses.shift())
  const stages = []
  const result = await createGitHub(config).saveRecipe({ recipe, imageUrl }, step => stages.push(step))

  assert.deepEqual(result, { withoutPhoto: true })
  assert.match(render({ type: "saved", appUrl: "https://example.com/#/r/r42", ...result }), />Zapisano bez zdjęcia<\//)
  assert.deepEqual(stages, ["recipe"])
  assert.equal(fetch.mock.callCount(), 7)
  const [create, retry] = [3, 5].map(index => JSON.parse(fetch.mock.calls[index].arguments[1].body))
  assert.equal(create.message, "Dodaj przepis: Żurek")
  assert.equal(Object.hasOwn(create, "sha"), false)
  assert.equal(retry.sha, "other-upload")
  const recipeWrite = JSON.parse(fetch.mock.calls[6].arguments[1].body)
  assert.equal(recipeWrite.message, "Dodaj przepis: Żurek")
  assert.equal(Object.hasOwn(recipeWrite, "sha"), false)
  assert.deepEqual(JSON.parse(Buffer.from(recipeWrite.content, "base64").toString("utf8")), { ...recipe, image: null })
})

test("a photo download failure still saves the recipe without an image", async context => {
  const responses = [json({ sha: "recipe-sha" }), status(500), status(200)]
  const fetch = context.mock.method(globalThis, "fetch", async () => responses.shift())
  const result = await createGitHub(config).saveRecipe({ recipe, imageUrl }, () => {})

  assert.deepEqual(result, { withoutPhoto: true })
  assert.equal(fetch.mock.callCount(), 3)
  const recipeWrite = JSON.parse(fetch.mock.calls[2].arguments[1].body)
  assert.equal(recipeWrite.sha, "recipe-sha")
  assert.equal(recipeWrite.message, "Zaktualizuj przepis: Żurek")
  assert.deepEqual(JSON.parse(Buffer.from(recipeWrite.content, "base64").toString("utf8")), { ...recipe, image: null })
})

test("connection check distinguishes an invalid token from an inaccessible repo", async context => {
  const responses = [status(401), status(404), status(200)]
  const fetch = context.mock.method(globalThis, "fetch", async () => responses.shift())
  const client = createGitHub(config)
  await assert.rejects(client.checkConnection(), { status: 401 })
  await assert.rejects(client.checkConnection(), { status: 404 })
  await client.checkConnection()
  assert.equal(fetch.mock.calls[0].arguments[0], "https://api.github.com/repos/owner/recipes")
})

const encodedFile = (sha, data) => json({
  sha, encoding: "base64", content: Buffer.from(JSON.stringify(data)).toString("base64").replace(/.{20}/g, "$&\n")
})

test("readJson decodes GitHub's wrapped base64 as UTF-8 and handles missing files", async () => {
  const data = { title: "Żurek – Łódź" }
  const responses = [encodedFile("sha", data), status(404), status(403)]
  const github = createGitHub(config, { fetch: async () => responses.shift() })
  assert.deepEqual(await github.readJson("fixture.json"), { sha: "sha", data })
  assert.equal(await github.readJson("absent.json"), null)
  await assert.rejects(github.readJson("forbidden.json"), { status: 403 })
})

test("saveCategories re-merges against the newest file on 409 and 422", async () => {
  for (const conflict of [409, 422]) {
    const found = new Map([["r9", []], ["r10", ["B", "A"]]])
    const responses = [status(404), status(conflict), encodedFile("new-sha", {
      schema: 1, recipes: { r2: ["concurrent"], r9: [] }
    }), status(200)]
    const writes = []
    const github = createGitHub(config, { fetch: async (url, init) => {
      assert.match(url, /\/contents\/categories\.json$/)
      if (init.method === "PUT") writes.push(JSON.parse(init.body))
      return responses.shift()
    } })
    assert.equal(await github.saveCategories(found), 1)
    assert.equal(responses.length, 0)
    assert.equal(writes[0].sha, undefined)
    assert.equal(writes[0].message, "Zaktualizuj kategorie (2)")
    assert.equal(writes[1].sha, "new-sha")
    assert.equal(writes[1].message, "Zaktualizuj kategorie (1)")
    assert.equal(Buffer.from(writes[1].content, "base64").toString("utf8"),
      JSON.stringify({ schema: 1, recipes: { r10: ["A", "B"], r2: ["concurrent"], r9: [] } }, null, 2) + "\n")
  }
})

test("saveCategories stops after one conflict retry or skips it if already up to date", async () => {
  const found = new Map([["r9", []]])
  const file = recipes => encodedFile("sha", { schema: 1, recipes })
  for (const concurrent of [false, true]) {
    const responses = [file({}), status(409), file(concurrent ? { r9: [] } : {})]
    if (!concurrent) responses.push(status(422))
    const github = createGitHub(config, { fetch: async () => {
      assert.ok(responses.length)
      return responses.shift()
    } })
    if (concurrent) assert.equal(await github.saveCategories(found), 0)
    else await assert.rejects(github.saveCategories(found), { status: 422 })
    assert.equal(responses.length, 0)
  }
})
