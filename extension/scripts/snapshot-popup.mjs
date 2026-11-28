import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { render } from "../popup.js"

const appUrl = "https://example.com/przepisy/"
const parsed = {
  imageUrl: null,
  recipe: {
    lang: "pl",
    title: "Krem z pieczonej dyni",
    times: { totalMin: 45 },
    servings: { amount: 4, unit: "porcje" },
    ingredientGroups: [{ items: Array.from({ length: 12 }) }],
    stepGroups: [{ steps: Array.from({ length: 4 }) }]
  }
}
const snapshots = {
  checking: { type: "checking" },
  notRecipe: { type: "notRecipe", appUrl },
  needsSetup: { type: "needsSetup" },
  search: { type: "search" },
  ready: { type: "ready", parsed, exists: false },
  "ready-existing": { type: "ready", parsed, exists: true },
  "saving-image": { type: "saving", step: "image" },
  "saving-recipe": { type: "saving", step: "recipe" },
  "saving-categories": { type: "saving", step: "categories" },
  saved: { type: "saved", appUrl: appUrl + "#/r/r42" },
  "saved-categories-pending": { type: "saved", appUrl: appUrl + "#/r/r42", categoriesPending: true },
  error: { type: "error", duringSave: true, message: "Nie udało się pobrać zdjęcia z Cookidoo.", retryable: true },
  "error-settings": { type: "error", message: "GitHub odrzucił token. Sprawdź go w ustawieniach.", retryable: false }
}

const shell = readFileSync(new URL("../popup.html", import.meta.url), "utf8")
  .replace("<head>", '<head>\n  <base href="../../extension/">')
  .replace(/^\s*<script\b[^>]*><\/script>/gm, "")
const directory = new URL("../../out/popup-states/", import.meta.url)
mkdirSync(directory, { recursive: true })
for (const [name, state] of Object.entries(snapshots)) {
  const html = shell.replace("</main>", () => render(state) + "</main>")
  writeFileSync(new URL(name + ".html", directory), html)
}
console.log("Generated " + Object.keys(snapshots).length + " popup snapshots.")
