import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { chromium } from "../../web/node_modules/playwright/index.mjs"
import { render } from "../bulk.js"

const fixture = JSON.parse(readFileSync(new URL("../../fixtures/synthetic/algolia-search.json", import.meta.url), "utf8"))
const hits = fixture.responseFirstResult.hits
const time = 12_000
const appUrl = "https://example.com/przepisy/"
const rows = hits.map((hit, index) => ({ ...hit,
  status: ["saved", "withoutPhoto", "failed", "fetching", "captured", "queued", "queued", "queued"][index],
  reason: index === 2 ? "Brak kroków. Czy jesteś zalogowany do Cookidoo?" : null
}))
const running = {
  type: "running", rows, time, started: 0, processed: 3,
  current: rows[3].title, rateUntil: time + 45_000
}
const filter = {
  type: "filter", total: 18_670, rating: 4.6, reviews: 1000, hits: hits.slice(0, 3),
  existing: 1, pending: hits.slice(0, 2), coverage: { scanned: 1000, total: 18_670 }
}
const snapshots = {
  connecting: { type: "connecting" },
  needsReload: { type: "needsReload" },
  tabGone: { type: "tabGone" },
  filter: { ...filter, categories: { missing: 247 } },
  "filter-categories-working": { ...filter, categories: { missing: 247, busy: true } },
  "filter-categories-done": { ...filter, categories: { missing: 0, message: "Sprawdzono kategorie dla 247 przepisów." } },
  running,
  "running-capture": { ...running, rateUntil: null },
  done: { type: "done", rows: rows.map((row, i) => i >= 3 ? { ...row, status: "saved" } : row), appUrl },
  error: { type: "error", message: "Zaloguj się do Cookidoo w tej karcie i spróbuj ponownie.",
    rows: rows.map((row, i) => i >= 3 ? { ...row, status: "skipped" } : row) }
}

const shell = readFileSync(new URL("../bulk.html", import.meta.url), "utf8")
  .replace("<head>", '<head>\n  <base href="../../extension/">')
  .replace(/^\s*<script\b[^>]*><\/script>/gm, "")
const directory = new URL("../../out/bulk-states/", import.meta.url)
const screens = new URL("../../out/screens/", import.meta.url)
mkdirSync(directory, { recursive: true })
mkdirSync(screens, { recursive: true })
for (const [name, state] of Object.entries(snapshots)) {
  writeFileSync(new URL(name + ".html", directory), shell.replace("</main>", () => render(state) + "</main>"))
}
execFileSync(process.execPath, [fileURLToPath(new URL("snapshot-popup.mjs", import.meta.url))], { stdio: "inherit" })

const browser = await chromium.launch()
try {
  const sources = [
    ...Object.keys(snapshots).map(name => ["bulk-" + name, new URL(name + ".html", directory)]),
    ...["search", "saving-categories", "saved-categories-pending"].map(name =>
      ["popup-" + name, new URL("../../out/popup-states/" + name + ".html", import.meta.url)])
  ]
  for (const colorScheme of ["light", "dark"]) {
    const page = await browser.newPage({ colorScheme, viewport: { width: 720, height: 900 }, reducedMotion: "reduce" })
    await page.route(/^https?:/, route => route.abort())
    for (const [name, url] of sources) {
      await page.goto(url.href)
      await page.locator(".thumb img").evaluateAll(images => {
        for (const image of images) if (!image.naturalWidth) image.remove()
      })
      const path = fileURLToPath(new URL(name + "-" + colorScheme + ".png", screens))
      if (name.startsWith("popup-")) await page.locator("body").screenshot({ path })
      else await page.screenshot({ fullPage: true, path })
    }
    await page.close()
  }
  console.log("Generated " + Object.keys(snapshots).length + " bulk snapshots and " + sources.length * 2 + " screenshots.")
} finally {
  await browser.close()
}
