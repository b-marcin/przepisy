var Cookidoo = (() => {
  const units = { "sek.": 1, sec: 1, s: 1, "min.": 60, min: 60, "godz.": 3600, h: 3600, "std.": 3600 }
  const speedWords = ["obr.", "speed", "Stufe"]
  const glyphRegistry = { e001: { mode: "dough" } }
  const modeWords = { ciasto: "dough", teig: "dough", dough: "dough", turbo: "turbo" }
  const number = "\\d+(?:[.,]\\d+)?"
  const alternatives = words => words.map(word => word.replace(".", "\\.")).join("|")
  const modePattern = new RegExp("(?<![\\p{L}\\d])(?:" + alternatives(Object.keys(modeWords)) + ")(?![\\p{L}\\d])", "iu")
  const durationPattern = new RegExp(
    "(?<![\\d.,])(" + number + ")(?:\\s*[-–—]\\s*(" + number + "))?\\s*(" +
    alternatives(Object.keys(units)) + ")(?![\\p{L}\\d])", "giu"
  )
  const speedPattern = new RegExp(
    "\\b(?:" + alternatives(speedWords) + ")\\s*(" + number + ")(?:\\s*[-–—]\\s*(" + number + "))?", "iu"
  )
  const decimal = value => Number(value.replace(",", "."))
  const collapse = (value = "") => value.replace(/\s+/gu, " ")
  const clean = value => collapse(value).trim()
  const text = (root, selector) => clean(root?.querySelector(selector)?.textContent) || null
  const all = (root, selector) => Array.from(root?.querySelectorAll(selector) ?? [])
  const texts = (root, selector) => all(root, selector).map(node => clean(node.textContent)).filter(Boolean)

  function recipeLocation(input) {
    const url = URL.parse(input)
    if (url?.protocol !== "https:" || !/^(?:www\.)?cookidoo\.(?:[a-z]{2,}|(?:co|com|net|org)\.[a-z]{2})$/i.test(url.hostname)) {
      return null
    }
    const match = url.pathname.match(/^\/recipes\/recipe\/([a-z]+(?:[-_][a-z]+)*)\/(r\d+)\/?$/i)
    return match ? { lang: match[1], id: match[2], canonical: url.origin + match[0].replace(/\/$/, "") } : null
  }

  function durationSeconds(value) {
    const matches = Array.from(value.matchAll(durationPattern))
    return matches.length ? matches.reduce((total, [, start, end, unit]) =>
      total + Math.max(decimal(start), decimal(end ?? start)) * units[unit.toLowerCase()], 0) : null
  }

  function parseSetting(value) {
    const glyphs = []
    const raw = clean(value.replace(/\p{Co}/gu, glyph => {
      glyphs.push(glyph.codePointAt(0).toString(16))
      return ""
    }))
    const temperature = raw.match(/(\d+\s*°\s*[CF])|\bVaroma\b/iu)?.[0].replace(/\s+/g, "") ?? null
    const speedMatch = raw.match(speedPattern)
    const speed = speedMatch?.slice(1).filter(Boolean).map(part => part.replace(",", ".")).join("–") ?? null
    const modeWord = raw.match(modePattern)?.[0].toLowerCase()
    const setting = {
      raw, durationSec: durationSeconds(raw), temperature, speed, reverse: false,
      mode: modeWords[modeWord] ?? null, glyphs
    }
    for (const code of glyphs) Object.assign(setting, glyphRegistry[code])
    return setting
  }

  function listGroups(section, tag, toItem, key) {
    const groups = new Map()
    const headingSelector = "h2, h3, h4, h5, h6, .recipe-content__inner-title"
    for (const list of all(section, tag)) {
      if (list.parentElement.closest("li")) continue
      const wrapper = list.closest(".recipe-content__inner-section")
      let heading = wrapper?.querySelector(headingSelector)
      for (let node = list; !heading && node !== section; node = node.parentElement) {
        const sibling = node.previousElementSibling
        if (sibling?.matches(headingSelector) && !sibling.matches(".recipe-content__title")) heading = sibling
      }
      const groupKey = wrapper ?? list
      const items = Array.from(list.children).filter(child => child.localName === "li").map(toItem).filter(Boolean)
      if (!items.length) continue
      if (!groups.has(groupKey)) groups.set(groupKey, { title: clean(heading?.textContent) || null, [key]: [] })
      groups.get(groupKey)[key].push(...items)
    }
    return Array.from(groups.values())
  }

  function ingredient(item) {
    const note = text(item, ".recipe-ingredient__description")
    const nameNode = item.querySelector(".recipe-ingredient__name")
    const copy = nameNode ?? item.cloneNode(true)
    if (!nameNode) copy.querySelector(".recipe-ingredient__description")?.remove()
    const name = clean(copy.textContent)
    return name ? { text: name, note } : null
  }

  function step(item) {
    const segments = []
    let buffer = ""
    function flush() {
      if (buffer) segments.push({ kind: "text", text: collapse(buffer) })
      buffer = ""
    }
    function visit(node) {
      if (node.nodeType === 3) buffer += node.textContent
      else if (node.localName === "nobr") {
        flush()
        segments.push({ kind: "tm", setting: parseSetting(node.textContent) })
      } else if (node.localName === "br") buffer += " "
      else for (const child of node.childNodes) visit(child)
    }
    visit(item)
    flush()
    if (segments[0]?.kind === "text") segments[0].text = segments[0].text.trimStart()
    const last = segments.at(-1)
    if (last?.kind === "text") last.text = last.text.trimEnd()
    return { segments: segments.filter(segment => segment.kind === "tm" || segment.text) }
  }

  function parseCookidoo(doc, url) {
    const location = recipeLocation(url)
    if (!location) return { error: "Adres nie prowadzi do przepisu Cookidoo." }
    const title = text(doc, ".recipe-card__name, recipe-details h1") ??
      clean(doc.querySelector('meta[property="og:title"]')?.getAttribute("content") ?? "")
    if (!title) return { error: "Brak tytułu przepisu." }
    const ingredientGroups = listGroups(doc.querySelector("#ingredients-section"), "ul", ingredient, "items")
    if (!ingredientGroups.length) return { error: "Brak składników przepisu. Sprawdź, czy jesteś zalogowany do Cookidoo." }

    const parameter = icon => text(doc, ".recipe-card__cook-param ." + icon + " + span")
    const minutes = value => {
      const seconds = durationSeconds(value ?? "")
      return seconds === null ? null : seconds / 60
    }
    const ratingValue = text(doc, "recipe-card .core-rating__counter")
    const ratingCount = text(doc, "recipe-card .core-rating__label")?.match(/^\(?([^\s)]+)/u)?.[1]
    const servings = (parameter("icon--servings") ?? text(doc, "#serving-size-section .recipe-content__subtitle"))
      ?.match(/^(\d+(?:[.,]\d+)?)\s+(.+)$/u)
    const nutrition = doc.querySelector("#nutrition-section")
    const image = doc.querySelector('meta[property="og:image"]')?.getAttribute("content") ??
      doc.querySelector(".recipe-card__image")?.getAttribute("src")
    const imageUrl = image ? URL.parse(image, location.canonical)?.href ?? null : null
    const deviceNames = selector => texts(doc, "recipe-device" + selector + " .recipe-device__name")
    return {
      imageUrl,
      recipe: {
        schema: 1,
        id: location.id,
        source: { site: "cookidoo", url: location.canonical, capturedAt: new Date().toISOString() },
        lang: doc.documentElement.lang || location.lang,
        title,
        image: null,
        rating: ratingValue && Number.isFinite(decimal(ratingValue)) && ratingCount
          ? { value: decimal(ratingValue), count: ratingCount } : null,
        times: { prepMin: minutes(parameter("icon--time-preparation")), totalMin: minutes(parameter("icon--time")) },
        servings: servings ? { amount: decimal(servings[1]), unit: servings[2] } : null,
        difficulty: text(doc, "#difficulty-section rdp-difficulty p"),
        devices: deviceNames('[type="ThermomixVersion"]'),
        appliances: deviceNames(':not([type="ThermomixVersion"])'),
        utensils: texts(doc, "#useful-items-section li"),
        ingredientGroups,
        stepGroups: listGroups(doc.querySelector("#preparation-steps-section"), "ol", step, "steps"),
        tips: texts(doc, "#tips-section .recipe-content__unordered-list > li"),
        nutrition: nutrition ? {
          per: text(nutrition, ".recipe-content__subtitle"),
          items: all(nutrition, ".rdp-nutritious__item").map(item => ({
            name: text(item, ".rdp-nutritious__name"),
            value: text(item, ".rdp-nutritious__value")
          })).filter(item => item.name && item.value)
        } : null,
        tags: texts(doc, "#find-similar-dishes-section .core-tags-wrapper__tags-container a"),
        country: text(doc, "#country-section .rdp-country__country")
      }
    }
  }

  return { parseCookidoo, parseSetting, recipeLocation }
})()

typeof module === "object"
  ? (module.exports = Cookidoo)
  : Cookidoo.parseCookidoo(document, location.href)
