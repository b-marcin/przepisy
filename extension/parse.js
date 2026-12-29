var Cookidoo = (() => {
  const units = {
    "sek.": 1, sek: 1, sekund: 1, sekunda: 1, sekundę: 1, sekundy: 1, sekunde: 1, sekunden: 1,
    sec: 1, secs: 1, second: 1, seconds: 1, s: 1,
    "min.": 60, min: 60, mins: 60, minut: 60, minuta: 60, minutę: 60, minuty: 60, minute: 60, minutes: 60, minuten: 60,
    "godz.": 3600, godz: 3600, godzin: 3600, godzina: 3600, godzinę: 3600, godziny: 3600,
    h: 3600, hr: 3600, hrs: 3600, hour: 3600, hours: 3600, "std.": 3600, std: 3600, stunde: 3600, stunden: 3600
  }
  const speedWords = ["obr.", "speed", "Stufe"]
  const glyphRegistry = { e001: { mode: "dough" } }
  const modeWords = { ciasto: "dough", teig: "dough", dough: "dough", turbo: "turbo" }
  const number = "\\d+(?:[.,]\\d+)?"
  const quantity = "(?:(?:\\d+\\s*)?[¼½¾⅐-⅞]|(?:\\d+\\s+)?\\d+\\s*[/⁄]\\s*\\d+|" + number + ")"
  const servingsPattern = new RegExp("^([1-9]\\d{0,2}(?: \\d{3})+|" + quantity + ")\\s+(.+)$", "u")
  const alternatives = words => words.map(word => word.replace(".", "\\.")).join("|")
  const modePattern = new RegExp("(?<![\\p{L}\\d])(?:" + alternatives(Object.keys(modeWords)) + ")(?![\\p{L}\\d])", "iu")
  const timeUnit = alternatives(Object.keys(units))
  const rangeSeparator = "(?:\\s*[-–—]\\s*|\\s+(?:do|to|bis)\\s+)"
  const rangeEnd = "(?:" + rangeSeparator + "(" + quantity + "))?"
  const betweenDurations = new RegExp("(?<=[\\p{L}.])" + rangeSeparator, "iu")
  // In 1h30–2h the minutes are implicit. In 1h20–30 min the range owns the unit.
  const compactHours = new RegExp("(\\d+)h([0-5]\\d)(?![\\p{L}\\d])(?!" + rangeEnd + "\\s*(?:min|sek|sec|s\\b))", "giu")
  const compactUnits = new RegExp("(" + timeUnit + ")(?=" + quantity + rangeEnd + "\\s*(?:" + timeUnit + ")(?!\\p{L}))", "giu")
  const durationPattern = new RegExp(
    "(?<![\\d.,])(" + quantity + ")" + rangeEnd + "\\s*(" +
    timeUnit + ")(?![\\p{L}\\d])", "giu"
  )
  // The slash in "speed 1/2 min" separates settings, but "speed 1/2" is half speed.
  const halfSpeed = "(?:\\d+\\s+)?1\\s*[/⁄]\\s*2(?=\\s*(?:[-–—]\\s*" + quantity + "\\s*)?(?:$|/))"
  const speedNumber = "(?:" + halfSpeed + "|(?:\\d+\\s*)?½|" + number + ")"
  const speedPattern = new RegExp(
    "\\b(?:" + alternatives(speedWords) + ")\\s*(" + speedNumber + ")(?:\\s*[-–—]\\s*(" + speedNumber + "))?", "iu"
  )
  const spoonPattern = new RegExp(
    "(?:^|/)\\s*(?:(?:" + alternatives(speedWords) + ")\\s*)?(?:spoon(?: speed)?|łyżka|Löffel)\\s*(?=/|$)", "iu"
  )
  const decimal = value => Number(value.replace(",", "."))
  const collapse = (value = "") => value.replace(/\s+/gu, " ")
  const clean = value => collapse(value).trim()
  const text = (root, selector) => clean(root?.querySelector(selector)?.textContent) || null
  const all = (root, selector) => Array.from(root?.querySelectorAll(selector) ?? [])
  const texts = (root, selector) => all(root, selector).map(node => clean(node.textContent)).filter(Boolean)

  function cookidooUrl(input) {
    const url = URL.parse(input)
    if (url?.protocol !== "https:" || !/^(?:www\.)?cookidoo\.(?:[a-z]{2,}|(?:co|com|net|org)\.[a-z]{2})$/i.test(url.hostname)) {
      return null
    }
    return url
  }

  function recipeLocation(input) {
    const url = cookidooUrl(input)
    const match = url?.pathname.match(/^\/recipes\/recipe\/([a-z]+(?:[-_][a-z]+)*)\/(r\d+)\/?$/i)
    return match ? { lang: match[1], id: match[2].toLowerCase(), canonical: url.origin + match[0].replace(/\/$/, "") } : null
  }

  function searchLocation(input) {
    const url = cookidooUrl(input)
    if (!url || !/^(?:www\.)?cookidoo\.(?:pl|de|at|ch|co\.uk|com\.au|international|es|it|fr|nl|pt)$/.test(url.hostname)) return null
    const match = url.pathname.match(/^\/search\/([a-z]+(?:[-_][a-z]+)*)(?:\/|$)/i)
    return match ? { origin: url.origin, lang: match[1] } : null
  }

  function durationAmount(value) {
    value = value.replace(/[¼½¾⅐-⅞]/u, glyph => " " + glyph.normalize("NFKC")).trim()
    const fraction = /^(?:(\d+)\s+)?(\d+)\s*[/⁄]\s*(\d+)$/.exec(value)
    if (!fraction) return decimal(value)
    const [, whole = "0", numerator, denominator] = fraction
    return Number(whole) + Number(numerator) / Number(denominator)
  }

  function recipeLanguage(doc, fallback) {
    for (const locale of [doc.documentElement.lang, fallback]) {
      if (!locale) continue
      try { return Intl.getCanonicalLocales(locale.trim().replaceAll("_", "-"))[0] } catch {}
    }
    return "und"
  }

  function servingAmount(value, lang) {
    const grouped = /^[1-9]\d{0,2}([., ])\d{3}(?:\1\d{3})*$/.exec(value)
    if (grouped && grouped[1] !== (0.5).toLocaleString(lang).charAt(1)) {
      return Number(value.replaceAll(grouped[1], ""))
    }
    return durationAmount(value)
  }

  function durationSeconds(value) {
    const expanded = value.replace(compactHours, "$1h $2min").replace(compactUnits, "$1 ")
    const bounds = expanded.split(betweenDurations)
    const seconds = Math.max(...bounds.map(bound =>
      Array.from(bound.matchAll(durationPattern)).reduce((total, [, start, end, unit]) =>
        total + Math.max(durationAmount(start), durationAmount(end ?? start)) * units[unit.toLowerCase()], 0)))
    const milliseconds = Math.round(seconds * 1000)
    return Number.isFinite(milliseconds) && milliseconds > 0 ? milliseconds / 1000 : null
  }

  function parseSetting(value) {
    const glyphs = []
    const raw = clean(value.replace(/\p{Co}/gu, glyph => {
      glyphs.push(glyph.codePointAt(0).toString(16))
      return ""
    }))
    const temperature = raw.match(/(\d+\s*°\s*[CF])|\bVaroma\b/iu)?.[0].replace(/\s+/g, "") ?? null
    const speedMatch = raw.match(speedPattern)
    const speed = speedMatch?.slice(1).filter(Boolean).map(part =>
      /[½/⁄]/u.test(part) ? String(durationAmount(part)) : part.replace(",", ".")
    ).join("–") ?? (spoonPattern.test(raw) ? "spoon" : null)
    const reverse = /(?:^|\/)\s*(?:reverse|Linkslauf|obroty wsteczne)\s*(?=\/|$)/iu.test(raw)
    const modeWord = raw.match(modePattern)?.[0].toLowerCase()
    const setting = {
      raw, durationSec: durationSeconds(raw.replace(speedPattern, "")), temperature, speed, reverse,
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
      // Only a preceding heading can name this list (DOCUMENT_POSITION_FOLLOWING).
      let heading = all(wrapper, headingSelector).findLast(node => node.compareDocumentPosition(list) & 4)
      for (let node = list; !heading && node !== section; node = node.parentElement) {
        const sibling = node.previousElementSibling
        if (sibling?.matches(headingSelector) && !sibling.matches(".recipe-content__title")) heading = sibling
      }
      const groupKey = heading ?? wrapper ?? list
      const items = Array.from(list.children).filter(child => child.localName === "li").map(toItem).filter(Boolean)
      if (!items.length) continue
      if (!groups.has(groupKey)) groups.set(groupKey, { title: clean(heading?.textContent) || null, [key]: [] })
      groups.get(groupKey)[key].push(...items)
    }
    return Array.from(groups.values())
  }

  function ingredient(item, baseUrl) {
    const note = text(item, ".recipe-ingredient__description")
    const amount = text(item, ".recipe-ingredient__amount")
    const nameNode = item.querySelector(".recipe-ingredient__name")
    const copy = (nameNode ?? item).cloneNode(true)
    for (const node of all(copy, ".recipe-ingredient__description, .recipe-ingredient__amount")) node.remove()
    const name = clean(copy.textContent)
    const src = item.querySelector("img.recipe-ingredient__image")?.getAttribute("src")
    const address = src ? URL.parse(src, baseUrl) : null
    const icon = address?.origin === "https://assets.tmecosys.com" && !address.username && !address.password
      ? address.href : null
    return name ? { text: amount ? amount + " " + name : name, note, icon } : null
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
      else if (node.localName === "nobr" && clean(node.textContent)) {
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
    const content = segments.filter(segment => segment.kind === "tm" || segment.text)
    return content.length ? { segments: content } : null
  }

  function parseCookidoo(doc, url) {
    const location = recipeLocation(url)
    if (!location) return { error: "Adres nie prowadzi do przepisu Cookidoo." }
    const title = text(doc, ".recipe-card__name, recipe-details h1") ??
      clean(doc.querySelector('meta[property="og:title"]')?.getAttribute("content") ?? "")
    if (!title) return { error: "Brak tytułu przepisu." }
    const ingredientGroups = listGroups(doc.querySelector("#ingredients-section"), "ul",
      item => ingredient(item, location.canonical), "items")
    if (!ingredientGroups.length) return { error: "Brak składników przepisu. Sprawdź, czy jesteś zalogowany do Cookidoo." }

    const parameter = icon => text(doc, ".recipe-card__cook-param ." + icon + " + span")
    const minutes = value => {
      const seconds = durationSeconds(value ?? "")
      return seconds === null ? null : seconds / 60
    }
    const ratingValue = text(doc, "recipe-card .core-rating__counter")
    const ratingCount = text(doc, "recipe-card .core-rating__label")?.match(/^\(?(\d+(?:[.,\s]\d+)*(?:\s*[KM])?)(?=[\s)]|$)/iu)?.[1]
    const servings = (parameter("icon--servings") ?? text(doc, "#serving-size-section .recipe-content__subtitle"))
      ?.match(servingsPattern)
    const lang = recipeLanguage(doc, location.lang)
    const amount = servings && servingAmount(servings[1], lang)
    const nutrition = doc.querySelector("#nutrition-section")
    const images = [doc.querySelector('meta[property="og:image"]')?.getAttribute("content"),
      doc.querySelector(".recipe-card__image")?.getAttribute("src")]
      .filter(src => src?.trim()).map(src => URL.parse(src, location.canonical))
    const image = images.find(url => url?.origin === "https://assets.tmecosys.com" && !url.username && !url.password)
      ?? images.find(Boolean)
    const deviceNames = selector => texts(doc, "recipe-device" + selector + " .recipe-device__name")
    return {
      imageUrl: image?.href ?? null,
      recipe: {
        schema: 1,
        id: location.id,
        source: { site: "cookidoo", url: location.canonical, capturedAt: new Date().toISOString() },
        lang,
        title,
        image: null,
        rating: ratingValue && Number.isFinite(decimal(ratingValue)) && ratingCount
          ? { value: decimal(ratingValue), count: ratingCount } : null,
        times: { prepMin: minutes(parameter("icon--time-preparation")), totalMin: minutes(parameter("icon--time")) },
        servings: Number.isFinite(amount) ? { amount, unit: servings[2] } : null,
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

  return { parseCookidoo, parseSetting, recipeLocation, searchLocation }
})()

typeof module === "object"
  ? (module.exports = Cookidoo)
  : location.protocol === "chrome-extension:"
    ? undefined
    : Cookidoo.parseCookidoo(document, location.href)
