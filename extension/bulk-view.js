import { thumbnail } from "./bulk-search.js"

const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }
const esc = value => String(value).replace(/[&<>"']/g, character => entities[character])
const number = new Intl.NumberFormat("pl-PL", { useGrouping: "always" })
const rating = new Intl.NumberFormat("pl-PL", { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const plural = new Intl.PluralRules("pl-PL")
const amount = (n, forms) => number.format(n) + " " + (forms[plural.select(n)] ?? forms.other)
const recipes = n => amount(n, { one: "przepis", few: "przepisy", other: "przepisów" })
const results = n => amount(n, { one: "wynik", few: "wyniki", other: "wyników" })
const button = (action, label, { secondary = false, disabled = false } = {}) =>
  `<button type="button" class="button${secondary ? " secondary" : ""}" data-action="${action}"${disabled ? " disabled" : ""}>${label}</button>`
const intro = (title, copy) => `<div class="intro"><h1>${title}</h1><p>${copy}</p></div>`
const actions = (...controls) => `<div class="bulk-actions">${controls.join("")}</div>`
const card = content => `<section class="bulk-card">${content}</section>`
const library = url => `<a class="button" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Otwórz bibliotekę <span aria-hidden="true">↗</span></a>`

const labels = {
  queued: "Czeka", fetching: "Pobieram", captured: "Do wysłania", saved: "Zapisany",
  withoutPhoto: "Bez zdjęcia", skipped: "Pominięty", failed: "Błąd"
}
export const isSaved = row => ["saved", "withoutPhoto"].includes(row.status)

export function categoryStatus({ missing, busy, message }) {
  if (busy) return "Uzupełnianie kategorii…"
  if (message) return message
  if (missing === null) return "Nie udało się sprawdzić kategorii w bibliotece."
  if (missing === 0) return "Kategorie w bibliotece są aktualne."
  return "Kategorie do sprawdzenia w " + number.format(missing) + (missing === 1 ? " przepisie." : " przepisach.")
}

function categoryControls(categories) {
  return `<div class="category-controls"><p class="muted" data-category-status role="status">${esc(categoryStatus(categories))}</p>
    <button type="button" class="button secondary" data-action="categories"${categories.busy ? " disabled" : ""}${categories.missing === 0 ? " hidden" : ""}>Uzupełnij kategorie</button></div>`
}

function previewRows(hits) {
  return `<ul class="rows preview-rows">${hits.slice(0, 8).map(hit => {
    const src = thumbnail(hit.image)
    return `<li><div class="thumb" aria-hidden="true">${esc([...hit.title][0]?.toUpperCase() ?? "•")}${
      src ? `<img src="${esc(src)}" alt="" referrerpolicy="no-referrer">` : ""}</div>
      <div><div class="row-title">${esc(hit.title)}</div><div class="row-detail"><span class="star" aria-hidden="true">★</span>
      ${rating.format(hit.rating)} · ${amount(hit.numberOfRatings, { one: "ocena", few: "oceny", other: "ocen" })}</div></div></li>`
  }).join("")}</ul>`
}

export function renderPreview(state) {
  const { hits, existing, pending, coverage } = state
  if (state.pendingPreview) return '<p class="muted" role="status">Sprawdzanie wyników…</p>'
  if (!hits) return '<p class="muted" role="status">Podaj ocenę od 0 do 5 i liczbę ocen od 0.</p>'
  return `<div class="preview-heading" role="status"><h2>Pasuje ${number.format(hits.length)}</h2>
    <p class="muted">${number.format(existing)} już w bibliotece <span aria-hidden="true">·</span> <strong>Do zapisania ${number.format(pending.length)}</strong></p>
    ${coverage ? `<p class="muted">Przeszukano pierwsze ${number.format(coverage.scanned)} z ${number.format(coverage.total)} wyników.</p>` : ""}
    </div>${hits.length ? previewRows(hits) : ""}${actions(button("save", pending.length ? "Zapisz " + recipes(pending.length) : "Zapisz przepisy", { disabled: !pending.length || state.categories?.busy }))}`
}

export function renderRunRow(row) {
  return `<div><div class="row-title">${esc(row.title)}</div>${row.reason ? `<p class="row-detail">${esc(row.reason)}</p>` : ""}</div>
    <span class="status" data-status="${row.status}">${labels[row.status]}</span>`
}

function rowList(rows) {
  return `<ul class="rows">${rows.map(row => `<li data-recipe="${esc(row.id)}">${renderRunRow(row)}</li>`).join("")}</ul>`
}

export function clock(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0")
}

export function renderRunningSummary(state) {
  const { rows, current, processed, started, rateUntil, time } = state
  const saved = state.saved ?? rows.filter(isSaved).length
  const left = rows.length - processed
  const remaining = left ? (processed ? Math.max(2000, (time - started) / processed) : 2500) * left : null
  return `<h2 role="status">Zapisano ${number.format(saved)} z ${number.format(rows.length)}</h2>
    <progress max="${rows.length || 1}" value="${saved}" aria-label="Przepisy zapisane w bibliotece"></progress>
    <p class="muted" role="status">${state.updatingCategories ? "Uzupełnianie kategorii…" :
      (current ? "Pobieram „" + esc(current) + "”" : "Zapisywanie wyników w bibliotece…") +
      (remaining === null ? "" : " · około " + clock(remaining) + " do końca")}</p>
    <p class="notice" role="status" data-rate-until="${rateUntil ?? ""}"${rateUntil ? "" : " hidden"}>${rateUntil ? "GitHub ogranicza tempo, wznowienie za " + clock(rateUntil - time) : ""}</p>`
}

export function render(state) {
  switch (state.type) {
    case "connecting":
      return intro("Łączenie z Cookidoo", "Odczytujemy wyszukiwanie z otwartej karty.") +
        card('<div class="run-summary" role="status"><h2>Czekamy na wyniki</h2><progress aria-label="Łączenie z Cookidoo"></progress></div>')
    case "needsReload":
      return intro("Odśwież wyszukiwanie", "Aby odczytać wyniki, rozszerzenie musi zobaczyć wyszukiwanie w Cookidoo. Mogło ono zakończyć się przed uruchomieniem rozszerzenia.") +
        actions(button("reload", "Odśwież kartę Cookidoo"))
    case "tabGone":
      return intro("Otwórz wyniki w Cookidoo", "Karta Cookidoo została zamknięta lub opuściła wyniki wyszukiwania. Otwórz wyniki i uruchom zapis z menu rozszerzenia.")
    case "filter":
      return intro("Zapisz przepisy z Cookidoo", `<strong>${esc(state.query || "Wszystkie przepisy")}</strong> · ${results(state.total)}`) +
        '<section class="bulk-card filters" aria-labelledby="filters-title"><h2 id="filters-title">Filtry zapisu</h2>' +
        `<div class="fields"><div class="field"><label for="rating">Minimalna ocena</label>
        <input id="rating" type="number" min="0" max="5" step="0.1" value="${esc(state.rating)}" required></div>
        <div class="field"><label for="reviews">Minimalna liczba ocen</label>
        <input id="reviews" type="number" min="0" step="1" value="${esc(state.reviews)}" required></div></div>
        <label class="check"><input id="overwrite" type="checkbox"${state.overwrite ? " checked" : ""}>Nadpisz przepisy, które już są w bibliotece</label>
        ${state.categories ? categoryControls(state.categories) : ""}</section>
        <section class="bulk-card" data-preview>${renderPreview(state)}</section>`
    case "running":
      return intro("Zapisywanie przepisów", "Nie zamykaj tej karty ani karty Cookidoo.") +
        card(`<div class="run-summary" data-run-summary>${renderRunningSummary(state)}</div>` +
          actions(button("stop", state.stopping ? "Zatrzymywanie…" : "Zatrzymaj", { secondary: true, disabled: state.stopping }))) +
        card(`<h2 id="queue-title">Kolejka zapisu</h2><div class="run-list" tabindex="0" role="region" aria-labelledby="queue-title">${rowList(state.rows)}</div>`)
    case "done":
    case "error": {
      const failed = state.rows?.filter(row => row.status === "failed") ?? []
      const categoryResult = state.categoryMessage ? `<p class="muted category-result" role="status">${esc(state.categoryMessage)}</p>` : ""
      const retryable = state.rows?.filter(row => ["failed", "skipped"].includes(row.status)) ?? []
      const errors = failed.length ? card('<h2>Przepisy z błędami</h2>' + rowList(failed)) : ""
      const totals = state.rows?.length ? card('<dl class="metrics">' + [
        ["Zapisano", state.rows.filter(isSaved).length],
        ["Bez zdjęcia", state.rows.filter(row => row.status === "withoutPhoto").length],
        ["Pominięto", state.rows.filter(row => row.status === "skipped").length],
        ["Błędy", failed.length]
      ].map(([label, count]) => `<div><dt>${label}</dt><dd class="metric">${number.format(count)}</dd></div>`).join("") + "</dl>") : ""
      if (state.type === "error") {
        const title = state.tabGone ? "Otwórz wyniki w Cookidoo" : "Nie udało się dokończyć"
        return intro(title, esc(state.message)) + totals + errors + categoryResult + actions(state.settings
          ? button("options", "Otwórz ustawienia")
          : state.tabGone ? "" : button(retryable.length ? "retry" : "connect", "Spróbuj ponownie"))
      }
      return intro(state.stopped ? "Zapis zatrzymany" : "Zapis zakończony", state.stopped
        ? "Zapisane przepisy są już w bibliotece. Aby wrócić do pozostałych wyników, uruchom zapis ponownie."
        : "Możesz przejść do swojej biblioteki.") + totals + errors + categoryResult +
        actions(library(state.appUrl), failed.length ? button("retry", "Spróbuj ponownie nieudane", { secondary: true }) : "")
    }
  }
}
