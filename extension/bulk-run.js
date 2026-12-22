import { CookidooSessionError } from "./bulk-search.js"
import { CookidooTabError } from "./cookidoo-tab.js"
import { hasSteps, noSteps } from "./github.js"

const batchLimit = 10
const batchAge = 60_000

export async function runCapture(hits, {
  origin, lang, overwrite = false, fetchRecipeHtml, parse, fetchPhoto, github, library, sleep, now = Date.now,
  random = Math.random, stopping = () => false, update = () => {},
  schedule = (callback, delay) => {
    const timer = setTimeout(callback, delay)
    return () => clearTimeout(timer)
  }
}) {
  const rows = hits.map(({ id, title }) => ({ id, title, status: "queued" }))
  let batch = []
  let flushAt = Infinity
  let cancelFlush
  let publishing
  let nextFetch = now()
  let missingSteps = 0
  let fatal = null
  const started = now()
  let current = null
  let processed = 0
  let writeError
  let saved = 0
  const send = (changed = []) => update({ rows, current, started, processed, saved, changed })
  send()

  async function publish(captures) {
    const changed = captures.map(capture => capture.row)
    let committed
    try {
      committed = await github.flushBatch(captures, { overwrite })
    } catch (error) {
      writeError = error
      for (const row of changed) {
        row.status = "failed"
        row.reason = error.message
      }
      send(changed)
      throw error
    }
    for (const { row, recipe } of captures) {
      library.ids.add(recipe.id)
      if (!committed.has(recipe.id)) {
        row.status = "skipped"
        continue
      }
      saved++
      row.status = committed.get(recipe.id) ? "saved" : "withoutPhoto"
    }
    send(changed)
  }

  function flush() {
    if (publishing) return publishing
    if (!batch.length) return Promise.resolve()
    const captures = batch
    batch = []
    flushAt = Infinity
    cancelFlush?.()
    publishing = Promise.resolve().then(() => publish(captures)).finally(() => { publishing = null })
    return publishing
  }

  async function finishPublishing() {
    if (publishing) await publishing
    if (writeError) throw writeError
  }

  async function waitUntil(until) {
    if (flushAt <= until) {
      await sleep(Math.max(0, flushAt - now()))
      await flush()
    }
    if (until > now()) await sleep(until - now())
    await finishPublishing()
  }

  async function getRecipe(url) {
    for (let attempt = 0; ; attempt++) {
      const response = await fetchRecipeHtml(url)
      const final = response.finalUrl ? URL.parse(response.finalUrl) : null
      if ([401, 403].includes(response.status) ||
          (response.finalUrl && (!final || final.origin + final.pathname.replace(/\/$/, "") !== url))) {
        throw new CookidooSessionError()
      }
      if (response.status >= 200 && response.status < 300) return response.html
      if (attempt === 3 || (response.status !== 429 && response.status < 500)) {
        throw new Error("Cookidoo zwróciło błąd (" + response.status + ").")
      }
      await waitUntil(now() + 30_000)
    }
  }

  try {
    for (const row of rows) {
      if (stopping()) break
      await waitUntil(nextFetch)
      if (stopping()) break
      current = row.title
      row.status = "fetching"
      send([row])
      const url = origin + "/recipes/recipe/" + lang + "/" + row.id
      try {
        const html = await getRecipe(url)
        const parsed = parse(html, url)
        if (!parsed?.recipe) throw new Error(parsed?.error ?? "Nie udało się odczytać przepisu Cookidoo.")
        if (!hasSteps(parsed.recipe)) {
          missingSteps++
          if (missingSteps === 3) throw new CookidooSessionError()
          throw new Error(noSteps)
        }
        missingSteps = 0
        if (!parsed.recipe.ingredientGroups.some(group => group.items.length)) throw new Error("Brak składników przepisu.")
        let photo = null
        if (parsed.imageUrl) {
          try { photo = await fetchPhoto(parsed.imageUrl) }
          catch (error) { row.reason = error.message }
        }
        await finishPublishing()
        if (!batch.length) {
          flushAt = now() + batchAge
          cancelFlush = schedule(() => { void flush().catch(() => {}) }, batchAge)
        }
        batch.push({ recipe: parsed.recipe, photo, row })
        row.status = "captured"
      } catch (error) {
        row.status = "failed"
        row.reason = error instanceof CookidooSessionError && missingSteps === 3 ? noSteps : error.message
        if (writeError) throw writeError
        if (error instanceof CookidooSessionError || error instanceof CookidooTabError) throw error
        if (row.reason !== noSteps) missingSteps = 0
      } finally {
        processed++
        current = null
        send([row])
      }
      nextFetch = now() + 1500 + Math.floor(random() * 1001)
      if (batch.length >= batchLimit || now() >= flushAt) await flush()
    }
  } catch (error) {
    fatal = error
  }

  current = null
  try { await flush() } catch (error) { fatal = error }
  const skipped = rows.filter(row => row.status === "queued")
  for (const row of skipped) row.status = "skipped"
  send(skipped)
  return { rows, fatal, stopped: stopping() }
}
