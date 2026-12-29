import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import vm from "node:vm"
import { parseHTML } from "linkedom"
import parser from "../parse.js"

const { parseCookidoo, parseSetting, recipeLocation, searchLocation } = parser
const fixture = name => readFileSync(new URL("../../fixtures/synthetic/" + name, import.meta.url), "utf8")
const html = fixture("r111569.html")
const expected = JSON.parse(fixture("r111569.expected.json"))
const url = expected.recipe.source.url
const fixtureDocument = () => parseHTML(html).document

test("the synthetic Cookidoo fixture matches the recipe contract exactly", () => {
  const actual = parseCookidoo(fixtureDocument(), url + "?tracking=1#ingredients-section")
  const timestamp = actual.recipe.source.capturedAt
  assert.equal(new Date(timestamp).toISOString(), timestamp)
  expected.recipe.source.capturedAt = timestamp
  assert.deepEqual(actual, expected)
})

test("keeps grouped and abbreviated review counts with their numeric suffix", () => {
  const doc = fixtureDocument()
  const label = doc.querySelector("recipe-card .core-rating__label")
  for (const [display, count] of [["2,8 K oceny", "2,8 K"], ["(12\u202f345)", "12 345"]]) {
    label.textContent = display
    assert.equal(parseCookidoo(doc, url).recipe.rating.count, count)
  }
})

test("the entire fractional yield is used as the base for scaling", () => {
  const doc = fixtureDocument()
  const label = doc.querySelector("#serving-size-section .recipe-content__subtitle")
  for (const [display, amount] of [["1 ½ l", 1.5], ["1¼ l", 1.25], ["1 1/2 l", 1.5], ["½ l", 0.5], ["1,5 l", 1.5]]) {
    label.textContent = display
    assert.deepEqual(parseCookidoo(doc, url).recipe.servings, { amount, unit: "l" }, display)
  }
  label.textContent = "1/0 l"
  assert.equal(parseCookidoo(doc, url).recipe.servings, null)
})

test("the yield distinguishes grouped thousands from decimal and mixed fractions", () => {
  const doc = fixtureDocument()
  const label = doc.querySelector("#serving-size-section .recipe-content__subtitle")
  for (const [lang, text, amount] of [
    ["pl", "1\u202f000 g", 1000], ["en-US", "1,200 g", 1200], ["de_DE", "1.200 g", 1200],
    ["pl", "1,125 l", 1.125], ["en", "1.125 l", 1.125], ["en", "1 1/2 l", 1.5]
  ]) {
    doc.documentElement.lang = lang
    label.textContent = text
    assert.deepEqual(parseCookidoo(doc, url).recipe.servings, { amount, unit: text.at(-1) }, text)
  }
})

test("a malformed page language falls back to the recipe locale when reading the yield", () => {
  const doc = fixtureDocument()
  doc.documentElement.lang = "not a locale"
  doc.querySelector("#serving-size-section .recipe-content__subtitle").textContent = "1,125 l"
  const { recipe } = parseCookidoo(doc, url)
  assert.equal(recipe.lang, "pl")
  assert.deepEqual(recipe.servings, { amount: 1.125, unit: "l" })
})

test("the classic script returns a capture on repeated injection in the same world", () => {
  const code = readFileSync(new URL("../parse.js", import.meta.url), "utf8")
  const context = vm.createContext({ document: fixtureDocument(), location: { href: url }, URL })
  const script = new vm.Script(code)
  assert.equal(script.runInContext(context).recipe.id, "r111569")
  assert.equal(script.runInContext(context).recipe.id, "r111569")
})

test("extension pages expose the parser without reading their document", () => {
  const code = readFileSync(new URL("../parse.js", import.meta.url), "utf8")
  const context = vm.createContext({ location: { protocol: "chrome-extension:" }, URL })
  assert.equal(new vm.Script(code).runInContext(context), undefined)
  assert.equal(typeof context.Cookidoo.parseCookidoo, "function")
})

test("detached HTML resolves image URLs and only accepts HTTPS ingredient icons on the CDN", () => {
  const doc = fixtureDocument()
  doc.querySelector('meta[property="og:image"]').setAttribute("content", "/photo.jpg")
  const sources = [
    "//assets.tmecosys.com/image/ingredient", "http://assets.tmecosys.com/image/ingredient",
    "https://assets.tmecosys.com.example/icon", "/local-icon", null
  ]
  const icons = [...doc.querySelectorAll("#ingredients-section img.recipe-ingredient__image")]
  for (const [index, src] of sources.entries()) {
    if (src === null) icons[index].removeAttribute("src")
    else icons[index].setAttribute("src", src)
  }
  const { imageUrl, recipe } = parseCookidoo(doc, url)
  assert.equal(imageUrl, new URL("/photo.jpg", url).href)
  assert.deepEqual(recipe.ingredientGroups.flatMap(group => group.items).slice(0, sources.length).map(item => item.icon),
    ["https://assets.tmecosys.com/image/ingredient", null, null, null, null])
})

test("blank social image metadata still uses the recipe photo", () => {
  const doc = fixtureDocument()
  doc.querySelector('meta[property="og:image"]').setAttribute("content", "  ")
  doc.querySelector(".recipe-card__image").setAttribute("src", "//assets.tmecosys.com/photo")
  assert.equal(parseCookidoo(doc, url).imageUrl, "https://assets.tmecosys.com/photo")
})

test("an unusable social image does not hide a downloadable recipe photo", () => {
  const doc = fixtureDocument()
  doc.querySelector(".recipe-card__image").setAttribute("src", "//assets.tmecosys.com/photo")
  for (const bad of ["https://[", "https://cookidoo.pl/placeholder.jpg", "http://assets.tmecosys.com/insecure"]) {
    doc.querySelector('meta[property="og:image"]').setAttribute("content", bad)
    assert.equal(parseCookidoo(doc, url).imageUrl, "https://assets.tmecosys.com/photo", bad)
  }
})

for (const { text, seconds } of JSON.parse(fixture("durations.json"))) {
  test("shared timer case: " + text, () => assert.equal(parseSetting(text).durationSec, seconds))
}

const settings = [
  ["PL", "6 min/70°C/obr. 1", 360, "70°C", "1"],
  ["PL hours and minutes", "1 godz. 5 min", 3900, null, null],
  ["PL seconds and fractions", "30 sek./obr. 5,5", 30, null, "5.5"],
  ["EN", "20 sec/Varoma/speed 5.5", 20, "Varoma", "5.5"],
  ["EN compact", "1 h 30 s/speed 10", 3630, null, "10"],
  ["spoon", "25 min/Varoma/spoon", 1500, "Varoma", "spoon"],
  ["half speed", "2 min/100°C/speed ½", 120, "100°C", "0.5"],
  ["mixed speed", "10 sek./obr. 1½–2", 10, null, "1.5–2"],
  ["fraction speed", "10 sec/speed 1/2", 10, null, "0.5"],
  ["mixed fraction speed", "20 Sek./Stufe 2 1⁄2–3", 20, null, "2.5–3"],
  ["speed followed by a timer", "speed 1/2 min", 120, null, "1"],
  ["speed followed by a time range", "speed 1/2–3 min", 180, null, "1"],
  ["spoon as a quantity", "1 łyżka", null, null, null],
  ["DE", "45 Sek./120 °C/Stufe 2", 45, "120°C", "2"],
  ["DE hours and minutes", "1 Std. 2 Min.", 3720, null, null],
  ["range", "9-10 min", 600, null, null],
  ["range with spaces", "1,5 – 2 min", 120, null, null],
  ["dough glyph", " 3 min /\ue001 ", 180, null, null, ["e001"], "dough", "3 min /"],
  ["PL turbo word", "Turbo/1 sek./2 razy", 1, null, null, [], "turbo"],
  ["DE dough word", "Teig /2 Min.", 120, null, null, [], "dough"],
  ["PL dough word", "ciasto /3 min", 180, null, null, [], "dough"],
  ["EN dough word", "DOUGH/3 min", 180, null, null, [], "dough"],
  ["mode word boundary", "Sauerteig /2 Min.", 120, null, null],
  ["unknown glyphs", "5 s \ue002\u{F0001} /speed 1", 5, null, "1", ["e002", "f0001"], null, "5 s /speed 1"],
  ["no settings", "do smaku", null, null, null]
]

for (const [label, input, durationSec, temperature, speed, glyphs = [], mode = null, raw = input] of settings) {
  test("Thermomix setting: " + label, () => {
    assert.deepEqual(parseSetting(input), { raw, durationSec, temperature, speed, reverse: false, mode, glyphs })
  })
}

test("explicit reverse instructions survive alongside the other setting parts", () => {
  for (const raw of ["3 min/reverse/speed 2", "3 min/Linkslauf/Stufe 2", "3 min/obroty wsteczne/obr. 2"]) {
    assert.deepEqual(parseSetting(raw), {
      raw, durationSec: 180, temperature: null, speed: "2", reverse: true, mode: null, glyphs: []
    })
  }
})

test("a trimmed fixture keeps required data and fills absent optional sections", () => {
  const doc = fixtureDocument()
  for (const selector of [
    'meta[property="og:image"]', ".recipe-card__image", "core-rating", ".recipe-card__cook-params",
    "#serving-size-section", "#difficulty-section", "#devices-and-accessories-section", "#useful-items-section",
    "#preparation-steps-section", "#tips-section", "#nutrition-section", "#find-similar-dishes-section", "#country-section"
  ]) doc.querySelector(selector).remove()
  const { recipe, imageUrl } = parseCookidoo(doc, url)
  assert.equal(imageUrl, null)
  assert.equal(recipe.title, expected.recipe.title)
  assert.deepEqual(recipe.ingredientGroups, expected.recipe.ingredientGroups)
  assert.deepEqual(recipe.times, { prepMin: null, totalMin: null })
  for (const field of ["image", "rating", "servings", "difficulty", "nutrition", "country"]) assert.equal(recipe[field], null)
  for (const field of ["devices", "appliances", "utensils", "stepGroups", "tips", "tags"]) assert.deepEqual(recipe[field], [])
})

test("headings group lists and inline markup preserves spaces at Thermomix chips", () => {
  const doc = fixtureDocument()
  doc.querySelector("#ingredients-section").innerHTML = '<h4 class="recipe-content__title">Składniki</h4>' +
    '<div class="recipe-content__inner-section"><h5> Ciasto </h5><ul><li>1 jajko</li></ul></div>' +
    '<h5> Polewa </h5><ul><li>20 g cukru <span class="recipe-ingredient__description">pudru</span></li></ul>'
  doc.querySelector("#preparation-steps-section").innerHTML = '<h5> Ciasto </h5>' +
    '<ol><li> <em>Wymieszaj </em><span><nobr>8 sec/speed 2</nobr></span>  dokładnie. </li></ol>'
  const { recipe } = parseCookidoo(doc, url)
  assert.deepEqual(recipe.ingredientGroups, [
    { title: "Ciasto", items: [{ text: "1 jajko", note: null, icon: null }] },
    { title: "Polewa", items: [{ text: "20 g cukru", note: "pudru", icon: null }] }
  ])
  assert.deepEqual(recipe.stepGroups, [{
    title: "Ciasto", steps: [{ segments: [
      { kind: "text", text: "Wymieszaj " }, { kind: "tm", setting: parseSetting("8 sec/speed 2") },
      { kind: "text", text: " dokładnie." }
    ] }]
  }])
})

test("retains each subheading when several lists share a section", () => {
  const doc = fixtureDocument()
  doc.querySelector("#ingredients-section").innerHTML = '<div class="recipe-content__inner-section">' +
    '<h5>Ciasto</h5><ul><li>1 jajko</li></ul><h5>Polewa</h5><ul><li>cukier</li></ul></div>'
  doc.querySelector("#preparation-steps-section").innerHTML = '<div class="recipe-content__inner-section">' +
    '<h5>Ciasto</h5><ol><li>Wymieszaj.</li></ol><h5>Polewa</h5><ol><li>Rozpuść.</li></ol></div>'
  const { recipe } = parseCookidoo(doc, url)
  assert.deepEqual(recipe.ingredientGroups.map(group => [group.title, group.items[0].text]), [["Ciasto", "1 jajko"], ["Polewa", "cukier"]])
  assert.deepEqual(recipe.stepGroups.map(group => [group.title, group.steps.length]), [["Ciasto", 1], ["Polewa", 1]])
})

test("an amount shown after the ingredient name leads its text", () => {
  const doc = fixtureDocument()
  const row = (name, rest) => '<li><recipe-ingredient><div class="recipe-ingredient__wrapper">' +
    '<div class="recipe-ingredient__content">' + name + '</div>' + rest + '</div></recipe-ingredient></li>'
  const named = (name, note = "") => '<span class="recipe-ingredient__name"> ' + name + ' </span>' +
    (note && '<span class="recipe-ingredient__description">' + note + '</span>')
  const amount = value => '<span class="recipe-ingredient__amount"> ' + value + ' </span>'
  const cases = [
    [row(named("green beans"), amount("320 \n  g")), "320 g green beans", null],
    [row(named("fresh mild chilli"), amount("½ - 1")), "½ - 1 fresh mild chilli", null],
    [row(named("parsnips", "cut in batons"), amount("2")), "2 parsnips", "cut in batons"],
    [row(named("sea salt"), amount("")), "sea salt", null],
    [row(named("milk " + amount("250 ml")), ""), "250 ml milk", null],
    [row(named('onion <span class="recipe-ingredient__description">diced</span>'), amount("1")), "1 onion", "diced"],
    [row(named("150 g miodu", "gryczanego"), ""), "150 g miodu", "gryczanego"],
    [row("plain yoghurt", amount("75 g")), "75 g plain yoghurt", null],
    [row('oat milk <span class="recipe-ingredient__description">chilled</span>', amount("90 ml")), "90 ml oat milk", "chilled"]
  ]
  doc.querySelector("#ingredients-section").innerHTML = "<ul>" + cases.map(([html]) => html).join("") + "</ul>"
  assert.deepEqual(parseCookidoo(doc, url).recipe.ingredientGroups[0].items.map(({ text, note }) => [text, note]),
    cases.map(([, text, note]) => [text, note]))
})

test("blank preparation rows and empty setting placeholders do not count as steps", () => {
  const doc = fixtureDocument()
  const section = doc.querySelector("#preparation-steps-section")
  section.innerHTML = "<ol><li>  </li><li><nobr> &nbsp; </nobr></li></ol>"
  assert.deepEqual(parseCookidoo(doc, url).recipe.stepGroups, [])
  section.innerHTML = "<ol><li> </li><li>Dodaj<nobr> </nobr>mleko.</li></ol>"
  assert.deepEqual(parseCookidoo(doc, url).recipe.stepGroups, [{
    title: null, steps: [{ segments: [{ kind: "text", text: "Dodaj mleko." }] }]
  }])
})

test("Cookidoo search routes accept localized markets and reject other tabs", () => {
  assert.deepEqual(searchLocation("https://www.cookidoo.com.au/search/en-AU?page=9"), {
    origin: "https://www.cookidoo.com.au", lang: "en-AU"
  })
  for (const input of ["http://cookidoo.pl/search/pl", "https://cookidoo.pl.example/search/pl",
    "https://cookidoo.pl/search/", "https://cookidoo.pl/recipes/recipe/pl/r42", undefined]) {
    assert.equal(searchLocation(input), null)
  }
})

test("missing title and missing ingredients return specific failures", () => {
  const doc = fixtureDocument()
  doc.querySelector("#ingredients-section").remove()
  assert.match(parseCookidoo(doc, url).error, /składników/)
  doc.querySelector(".recipe-card__name").remove()
  doc.querySelector('meta[property="og:title"]').remove()
  assert.match(parseCookidoo(doc, url).error, /tytułu/)
})

test("Cookidoo recipe routes accept regional domains and reject other tabs", () => {
  assert.equal(recipeLocation("https://cookidoo.com.au/recipes/recipe/en-AU/r42/").id, "r42")
  assert.equal(recipeLocation("https://cookidoo.de/recipes/recipe/de/R42").id, "r42")
  assert.equal(recipeLocation("https://cookidoo.de/search/de"), null)
  assert.equal(recipeLocation("https://other.example/recipes/recipe/pl/r42"), null)
  assert.equal(recipeLocation("https://cookidoo.pl.example/recipes/recipe/pl/r42"), null)
})
