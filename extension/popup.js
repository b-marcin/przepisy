import { createGitHub, hasSteps, noSteps } from "./github.js"
import { syncCategories } from "./categories.js"
import { recipeCategoryLookup } from "./cookidoo-tab.js"
import { defaults, normalizeSettings, readSettings } from "./settings.js"

const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }
const escape = value => String(value).replace(/[&<>"']/g, character => entities[character])
const button = (action, label) => '<button class="button" type="button" data-action="' + action + '">' + label + '</button>'
const link = (url, label, variant = "") =>
  '<a class="button ' + variant + '" href="' + escape(url) + '" target="_blank" rel="noopener noreferrer">' +
  label + '<span class="arrow" aria-hidden="true">↗</span></a>'

function panel(title, message, action = "", icon = "") {
  return '<section class="state-panel">' + icon + '<h1>' + title + '</h1>' +
    (message ? '<p>' + message + '</p>' : "") + action + '</section>'
}

const polishNumber = new Intl.NumberFormat("pl-PL")
const polishPlural = new Intl.PluralRules("pl-PL")
function quantity(amount, forms) {
  return polishNumber.format(amount) + " " + (forms[polishPlural.select(amount)] ?? forms.other)
}

function formatTime(minutes) {
  if (minutes === null) return null
  const rounded = Math.round(minutes)
  const hours = Math.floor(rounded / 60)
  const remainder = rounded % 60
  return [hours ? hours + " godz." : "", remainder || !hours ? remainder + " min" : ""].filter(Boolean).join(" ")
}

function preview({ recipe, imageUrl }, exists) {
  const ingredients = recipe.ingredientGroups.reduce((count, group) => count + group.items.length, 0)
  const steps = recipe.stepGroups.reduce((count, group) => count + group.steps.length, 0)
  const countLabel = quantity(ingredients, { one: "składnik", few: "składniki", other: "składników" }) +
    " · " + quantity(steps, { one: "krok", few: "kroki", other: "kroków" })
  const servings = recipe.servings
  const time = formatTime(recipe.times.totalMin)
  const details = [
    time && '<span><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.5"/><path d="M10 5.5V10l3 2"/></svg>' + escape(time) + '</span>',
    servings && '<span><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8" cy="6" r="3"/><path d="M2.5 17v-1a5.5 5.5 0 0 1 11 0v1M13 3.5a3 3 0 0 1 0 5.5m2 2.5a5 5 0 0 1 2.5 4.5v1"/></svg>' +
      escape(polishNumber.format(servings.amount) + " " + servings.unit) + '</span>'
  ].filter(Boolean).join("")
  const image = imageUrl ? '<img class="recipe-photo" src="' + escape(imageUrl) + '" alt="" referrerpolicy="no-referrer">' : ""

  return '<article class="recipe-card">' + image + '<div class="recipe-copy"><h1 class="recipe-title" lang="' + escape(recipe.lang) +
    '">' + escape(recipe.title) + '</h1>' +
    (details ? '<div class="recipe-facts">' + details + '</div>' : '') +
    '<p class="recipe-counts">' + countLabel + '</p></div></article>' +
    '<div class="ready-actions"><p class="library-status' + (exists ? ' in-library' : '') + '">' +
    (exists ? "Już w bibliotece" : "Jeszcze poza biblioteką") + '</p>' +
    button("save", exists ? "Zaktualizuj" : "Zapisz w przepisach") + '</div>'
}

export function render(state) {
  switch (state.type) {
    case "checking":
      return '<div class="skeleton" aria-hidden="true"><div></div><div></div><div></div></div>' +
        '<p class="progress-label" role="status">Sprawdzanie strony…</p>'
    case "notRecipe":
      return panel("Otwórz przepis w Cookidoo", "Przejdź do strony przepisu, który chcesz zapisać.",
        link(state.appUrl, "Otwórz bibliotekę", "secondary"))
    case "needsSetup":
      return panel("Połącz bibliotekę", "Dodaj token GitHub w ustawieniach, aby zapisywać przepisy.",
        button("options", "Otwórz ustawienia"))
    case "search":
      return panel("Wyniki wyszukiwania Cookidoo", "Ustaw minimalną ocenę i liczbę ocen, aby zapisać pasujące przepisy w bibliotece.",
        button("bulk", "Zapisz przepisy z wyników"))
    case "ready":
      return preview(state.parsed, state.exists)
    case "saving": {
      const [stage, message] = {
        image: [1, "Przesyłanie zdjęcia…"],
        recipe: [2, "Zapisywanie przepisu w bibliotece…"],
        categories: [null, "Uzupełnianie kategorii…"]
      }[state.step]
      const value = stage === null ? "" : ' value="' + stage + '"'
      return panel("Zapisywanie przepisu", message,
        '<progress max="3"' + value + ' aria-label="Etap zapisu"></progress>')
    }
    case "saved":
      return panel("Przepis zapisany", [
        state.withoutPhoto && "Zapisano bez zdjęcia",
        state.categoriesPending && "Kategorie uzupełnimy przy następnym zapisie."
      ].filter(Boolean).join("<br>"),
        link(state.appUrl, "Otwórz w aplikacji"),
        '<span class="state-icon" aria-hidden="true">✓</span>')
    case "error":
      return panel("Nie udało się " + (state.duringSave ? "zapisać przepisu" : "otworzyć przepisu"),
        escape(state.message), state.retryable ? button("retry", "Spróbuj ponownie") : button("options", "Otwórz ustawienia"))
  }
}

export function runPopup(root) {
  let state

  async function transition(event) {
    const show = next => {
      state = next
      root.innerHTML = render(state)
    }
    if (event === "options") {
      await chrome.runtime.openOptionsPage()
      return
    }
    if (event === "bulk" && state?.type !== "search") return
    if (event === "retry" && (state?.type !== "error" || !state.retryable)) return
    const capture = event === "save" && state?.type === "ready" ? state :
      event === "retry" && state?.type === "error" ? state.capture : null
    if (!capture && !["start", "retry", "bulk"].includes(event)) return
    try {
      if (event === "bulk") {
        const { tab } = state
        await chrome.tabs.create({
          windowId: tab.windowId, index: tab.index + 1, url: chrome.runtime.getURL("bulk.html?tab=" + tab.id)
        })
        window.close()
        return
      }
      if (capture) {
        const { parsed, appUrl, client, tabId, route } = capture
        const setStep = step => show({ type: "saving", step })
        setStep(parsed.imageUrl ? "image" : "recipe")
        const { withoutPhoto } = await client.saveRecipe(parsed, setStep, capture.exists)
        setStep("categories")
        let categoriesPending = false
        try {
          const { ids } = await client.listLibrary()
          await syncCategories({
            github: client, lookup: recipeCategoryLookup(tabId, route), libraryIds: ids, refresh: [parsed.recipe.id]
          })
        } catch {
          categoriesPending = true
        }
        const recipeUrl = new URL(appUrl)
        recipeUrl.hash = "/r/" + parsed.recipe.id
        show({ type: "saved", appUrl: recipeUrl.href, withoutPhoto, categoriesPending })
        return
      }

      show({ type: "checking" })
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
      const settings = await readSettings()
      const search = globalThis.Cookidoo.searchLocation(tab?.url)
      const route = globalThis.Cookidoo.recipeLocation(tab?.url)
      if (!search && !route) {
        const appUrl = URL.parse(settings.appUrl)?.href ?? defaults.appUrl
        show({ type: "notRecipe", appUrl: /^https?:\/\//.test(appUrl) ? appUrl : defaults.appUrl })
        return
      }
      if (!settings.token?.trim()) {
        show({ type: "needsSetup" })
        return
      }
      if (search) {
        show({ type: "search", tab })
        return
      }
      const config = normalizeSettings(settings)
      const [{ result: parsed } = {}] = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, files: ["parse.js"]
      })
      if (!parsed?.recipe) throw new Error(parsed?.error ?? "Odśwież stronę Cookidoo i spróbuj ponownie.")
      if (!hasSteps(parsed.recipe)) throw new Error(noSteps)
      const client = createGitHub(config)
      const exists = Boolean(await client.getFile("recipes/" + parsed.recipe.id + ".json"))
      show({ type: "ready", parsed, exists, appUrl: config.appUrl, client, tabId: tab.id, route })
    } catch (error) {
      const message = error instanceof TypeError
        ? "Sprawdź połączenie z internetem i spróbuj ponownie."
        : error.message || "Wystąpił nieoczekiwany błąd."
      show({ type: "error", message, retryable: ![401, 403, 404].includes(error.status), duringSave: Boolean(capture), capture })
    }
  }

  root.addEventListener("click", event => {
    const action = event.target.closest("[data-action]")?.dataset.action
    if (action) void transition(action)
  })
  root.addEventListener("error", event => {
    if (event.target.matches("img.recipe-photo")) event.target.remove()
  }, true)
  void transition("start")
}

if (typeof document !== "undefined") runPopup(document.querySelector("#popup-state"))
