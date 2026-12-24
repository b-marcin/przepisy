import assert from "node:assert/strict"
import test from "node:test"
import { saveCategories } from "../categories.js"
import { createGitHub } from "../github.js"

const config = { token: "example-token", repo: "owner/recipes" }
const json = value => Response.json(value)
const status = code => new Response(null, { status: code })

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

test("category reads and writes honour throttling and keep consecutive writes a second apart", async () => {
  let time = 0
  const calls = []
  const limited = seconds => new Response(null, { status: 429, headers: { "Retry-After": String(seconds) } })
  const responses = [limited(2), encodedFile("current", {}), limited(3), status(200), status(200)]
  const github = createGitHub(config, {
    fetch: async (_url, init) => {
      calls.push([init.method ?? "GET", time])
      return responses.shift()
    },
    now: () => time, sleep: async delay => { time += delay }
  })
  assert.deepEqual(await github.readJson("categories.json"), { sha: "current", data: {} })
  await github.writeJson("categories.json", {}, "First", "current")
  await github.writeJson("categories.json", {}, "Second", "next")
  assert.deepEqual(calls, [["GET", 0], ["GET", 2000], ["PUT", 2000], ["PUT", 5000], ["PUT", 6000]])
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
    const responses = [status(conflict), encodedFile("new-sha", {
      schema: 1, recipes: { r2: ["concurrent"], r9: [] }
    }), status(200)]
    const writes = []
    const github = createGitHub(config, { fetch: async (url, init) => {
      assert.match(url, /\/contents\/categories\.json$/)
      if (init.method === "PUT") writes.push(JSON.parse(init.body))
      return responses.shift()
    } })
    assert.equal(await saveCategories(github, found, null), 1)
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
    const responses = [status(409), file(concurrent ? { r9: [] } : {})]
    if (!concurrent) responses.push(status(422))
    const github = createGitHub(config, { fetch: async () => {
      assert.ok(responses.length)
      return responses.shift()
    } })
    if (concurrent) assert.equal(await saveCategories(github, found, null), 0)
    else await assert.rejects(saveCategories(github, found, null), { status: 422 })
    assert.equal(responses.length, 0)
  }
})
