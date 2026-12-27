import assert from "node:assert/strict"
import test from "node:test"
import { parseHTML } from "linkedom"
import { render } from "../popup.js"

function preview({ imageUrl = null, exists = false, ...fields } = {}) {
  const recipe = {
    lang: "pl",
    title: "Chleb orkiszowy",
    ingredientGroups: [{ items: ["woda", "mąka"] }, { items: ["sól"] }],
    stepGroups: [{ steps: ["Połącz składniki"] }],
    times: { totalMin: 75 },
    servings: { amount: 4, unit: "porcje" },
    ...fields,
  }
  const html = render({ type: "ready", exists, parsed: { recipe, imageUrl } })
  return parseHTML("<html><body>" + html + "</body></html>").document
}

test("recipes without photos keep their title and save action without an empty image", () => {
  const doc = preview({ title: "Sos <ostry> & łagodny", times: { totalMin: null }, servings: null })
  assert.equal(doc.querySelector(".recipe-card").firstElementChild.className, "recipe-copy")
  assert.equal(doc.querySelector(".recipe-facts"), null)
  assert.equal(doc.querySelector("h1").textContent, "Sos <ostry> & łagodny")
  assert.equal(doc.querySelector(".recipe-counts").textContent, "3 składniki · 1 krok")
  assert.equal(doc.querySelector("[data-action=save]").textContent, "Zapisz w przepisach")
})

test("the recipe preview keeps seconds instead of rounding a short recipe down to zero", () => {
  for (const [seconds, label] of [[15, "15 s"], [3605, "1 godz. 5 s"]]) {
    const doc = preview({ times: { totalMin: seconds / 60 } })
    assert.equal(doc.querySelector(".recipe-facts span").textContent, label)
  }
})

test("existing recipes keep the update action, readable units and a decorative photo", () => {
  const doc = preview({ imageUrl: "https://example.org/a.jpg?x=2&y=3", exists: true })
  const image = doc.querySelector(".recipe-photo")
  assert.equal(image.getAttribute("alt"), "")
  assert.equal(image.getAttribute("referrerpolicy"), "no-referrer")
  assert.equal(image.getAttribute("src"), "https://example.org/a.jpg?x=2&y=3")
  const facts = [...doc.querySelectorAll(".recipe-facts span")]
  assert.deepEqual(facts.map(span => span.textContent), ["1 godz. 15 min", "4 porcje"])
  for (const fact of facts) assert.equal(fact.querySelector("svg").getAttribute("aria-hidden"), "true")
  assert.equal(doc.querySelector(".library-status").textContent, "Już w bibliotece")
  assert.equal(doc.querySelector("[data-action=save]").textContent, "Zaktualizuj")
})
