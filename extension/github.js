import { mergeCategories } from "./categories.js"

const imageExtensions = new Map([
  ["image/avif", "avif"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"]
])

class GitHubError extends Error {
  constructor(status) {
    const message = {
      401: "GitHub odrzucił token. Sprawdź go w ustawieniach.",
      403: "GitHub odmówił dostępu. Sprawdź uprawnienia Contents i limit zapytań.",
      404: "GitHub nie widzi repozytorium. Sprawdź nazwę i dostęp tokenu.",
      409: "Repozytorium zmieniło się podczas zapisu. Spróbuj ponownie.",
      422: "GitHub nie przyjął zapisu. Sprawdź repozytorium i spróbuj ponownie."
    }[status] ?? "GitHub zwrócił błąd (" + status + "). Spróbuj ponownie."
    super(message)
    this.status = status
  }
}

function toBase64(bytes) {
  let binary = ""
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  }
  return btoa(binary)
}

export async function fetchPhoto(url, signal) {
  const address = URL.parse(url)
  if (address?.origin !== "https://assets.tmecosys.com") {
    throw new Error("Adres zdjęcia jest poza serwisem Cookidoo.")
  }
  const response = await fetch(address, { credentials: "omit", redirect: "error", ...(signal && { signal }) })
  if (!response.ok) throw new Error("Nie udało się pobrać zdjęcia z Cookidoo.")
  const mime = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase()
  const extension = imageExtensions.get(mime)
  if (!extension) throw new Error("Cookidoo zwróciło nieobsługiwany format zdjęcia.")
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.length === 0) throw new Error("Cookidoo zwróciło puste zdjęcie.")
  return { mime, extension, content: toBase64(bytes) }
}

const recipeJson = (recipe, image) => JSON.stringify({ ...recipe, image }, null, 2) + "\n"
const imageMetadata = (path, mime) => ({ path, mime, width: null, height: null })

export function createGitHub({ token, repo }, {
  fetch: send = globalThis.fetch, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now = Date.now, onWait = () => {}
} = {}) {
  const base = "https://api.github.com/repos/" + repo.split("/").map(encodeURIComponent).join("/")
  const contents = path => "/contents/" + path.split("/").map(encodeURIComponent).join("/")
  const headers = { Accept: "application/vnd.github+json", Authorization: "Bearer " + token }

  function request(path, init) {
    return send(base + path, { ...init, headers: { ...headers, ...init?.headers }, cache: "no-store" })
  }

  async function checkConnection() {
    const response = await request("")
    if (!response.ok) throw new GitHubError(response.status)
  }

  async function readFile(path) {
    const response = await request(contents(path))
    if (response.status === 404) return null
    if (!response.ok) throw new GitHubError(response.status)
    return response.json()
  }

  async function getFile(path) {
    const file = await readFile(path)
    return file ? { sha: file.sha } : null
  }

  async function readJson(path) {
    const file = await readFile(path)
    if (file === null) return null
    const { sha, encoding, content } = file
    if (typeof sha !== "string" || !sha || encoding !== "base64" || typeof content !== "string") {
      throw new Error("GitHub zwrócił nieprawidłową zawartość pliku.")
    }
    const bytes = Uint8Array.from(atob(content), character => character.charCodeAt(0))
    return { sha, data: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) }
  }

  function uploadFile(path, base64, message, sha) {
    return request(contents(path), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, content: base64, ...(sha ? { sha } : {}) })
    })
  }

  async function putFile(path, base64, message, sha) {
    let response = await uploadFile(path, base64, message, sha)
    if ([409, 422].includes(response.status)) response = await uploadFile(path, base64, message, (await getFile(path))?.sha)
    if (!response.ok) throw new GitHubError(response.status)
  }

  async function saveCategories(found, current) {
    const path = "categories.json"
    if (current === undefined) current = await readJson(path)
    for (let attempt = 0; ; attempt++) {
      const { data, changed } = mergeCategories(current ? current.data : null, found)
      if (!changed) return 0
      const content = toBase64(new TextEncoder().encode(JSON.stringify(data, null, 2) + "\n"))
      const response = await uploadFile(path, content, "Zaktualizuj kategorie (" + changed + ")", current?.sha)
      if (response.ok) return changed
      if (attempt || ![409, 422].includes(response.status)) throw new GitHubError(response.status)
      current = await readJson(path)
    }
  }

  async function saveRecipe({ recipe, imageUrl }, setStep) {
    const recipePath = "recipes/" + recipe.id + ".json"
    const current = await getFile(recipePath)
    const message = (current ? "Zaktualizuj przepis: " : "Dodaj przepis: ") + recipe.title
    let image = null
    let withoutPhoto = false
    if (imageUrl) {
      try {
        const { mime, extension, content } = await fetchPhoto(imageUrl)
        const path = "images/" + recipe.id + "." + extension
        await putFile(path, content, message, (await getFile(path))?.sha)
        image = imageMetadata(path, mime)
      } catch {
        withoutPhoto = true
      }
    }
    setStep("recipe")
    const json = recipeJson(recipe, image)
    await putFile(recipePath, toBase64(new TextEncoder().encode(json)), message, current?.sha)
    return { withoutPhoto }
  }

  let branch
  let lastWrite = -Infinity
  async function git(path, method = "GET", data) {
    for (;;) {
      if (method !== "GET") {
        const delay = lastWrite + 1000 - now()
        if (delay > 0) await sleep(delay)
        lastWrite = now()
      }
      const response = await request(path, {
        method, ...(data && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) })
      })
      if (response.ok) return response.json()
      const retryAfter = response.headers.get("retry-after")
      const remaining = response.headers.get("x-ratelimit-remaining")
      const reset = response.headers.get("x-ratelimit-reset")
      if (response.status === 429 || (response.status === 403 &&
          (retryAfter !== null || remaining === "0" || /rate[ _]limit/i.test(await response.text())))) {
        const delay = retryAfter !== null && Number.isFinite(Number(retryAfter)) ? Number(retryAfter) * 1000 :
          reset && Number.isFinite(Number(reset)) ? Number(reset) * 1000 - now() : 60_000
        const wait = Math.max(1000, delay)
        onWait(now() + wait)
        try { await sleep(wait) } finally { onWait(null) }
        continue
      }
      throw new GitHubError(response.status)
    }
  }

  async function listLibrary() {
    const snapshot = await git("/git/trees/HEAD?recursive=1")
    let entries = snapshot.tree
    if (snapshot.truncated) {
      const root = await git("/git/trees/HEAD")
      const folders = root.tree.filter(entry => entry.type === "tree" && ["recipes", "images"].includes(entry.path))
      entries = []
      for (const folder of folders) {
        const subtree = await git("/git/trees/" + encodeURIComponent(folder.sha))
        if (subtree.truncated) throw new Error("Biblioteka jest za duża, aby odczytać wszystkie przepisy.")
        entries.push(...subtree.tree.map(entry => ({ ...entry, path: folder.path + "/" + entry.path })))
      }
    }
    const ids = new Set()
    const images = new Map()
    for (const { path, type } of entries) {
      if (type !== "blob") continue
      const recipe = path.match(/^recipes\/(r\d+)\.json$/i)
      if (recipe) ids.add(recipe[1])
      const image = path.match(/^images\/(r\d+)\.[^/]+$/i)
      if (image) {
        if (!images.has(image[1])) images.set(image[1], [])
        images.get(image[1]).push(path)
      }
    }
    return { ids, images }
  }

  async function flushBatch(captures, oldImages) {
    if (!captures.length) return
    const tree = []
    const blob = (path, fields) => ({ path, mode: "100644", type: "blob", ...fields })
    for (const { recipe, photo } of captures) {
      let image = null
      if (photo) {
        const path = "images/" + recipe.id + "." + photo.extension
        const { sha } = await git("/git/blobs", "POST", { content: photo.content, encoding: "base64" })
        tree.push(blob(path, { sha }))
        image = imageMetadata(path, photo.mime)
      }
      for (const path of oldImages.get(recipe.id) ?? []) {
        if (path !== image?.path) tree.push(blob(path, { sha: null }))
      }
      tree.push(blob("recipes/" + recipe.id + ".json", { content: recipeJson(recipe, image) }))
    }

    branch ??= (await git("")).default_branch
    const ref = "/heads/" + branch.split("/").map(encodeURIComponent).join("/")
    for (let attempt = 0; ; attempt++) {
      const { object: { sha: head } } = await git("/git/ref" + ref)
      const { tree: { sha: base_tree } } = await git("/git/commits/" + encodeURIComponent(head))
      const next = await git("/git/trees", "POST", { base_tree, tree })
      const amount = captures.length
      const noun = { one: "przepis", few: "przepisy", many: "przepisów" }[new Intl.PluralRules("pl").select(amount)]
      const commit = await git("/git/commits", "POST", {
        message: "Dodaj " + amount + " " + noun + " z Cookidoo", tree: next.sha, parents: [head]
      })
      try {
        await git("/git/refs" + ref, "PATCH", { sha: commit.sha, force: false })
        return
      } catch (error) {
        if (![409, 422].includes(error.status) || attempt >= 5) throw error
      }
    }
  }

  return { checkConnection, getFile, readJson, putFile, saveRecipe, saveCategories, listLibrary, flushBatch }
}
