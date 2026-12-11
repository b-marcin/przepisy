import { mergeCategories } from "./categories.js"

export const noSteps = "Brak kroków. Czy jesteś zalogowany do Cookidoo?"
export const hasSteps = recipe => recipe.stepGroups?.some(group => group.steps.some(step => step.segments?.length))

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
    return file === null ? null : decodeJson(file)
  }

  function decodeJson(file) {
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

  async function saveRecipe({ recipe, imageUrl }, setStep, overwrite = false) {
    if (!hasSteps(recipe)) throw new Error(noSteps)
    const photo = imageUrl ? await fetchPhoto(imageUrl, AbortSignal.timeout(30_000)).catch(() => null) : null
    setStep("recipe")
    const saved = await flushBatch([{ recipe, photo }], { single: true, overwrite })
    if (!saved.size) throw new Error("Ten przepis jest już w bibliotece. Otwórz ponownie okno, aby go zaktualizować.")
    return { withoutPhoto: Boolean(imageUrl && !saved.get(recipe.id)) }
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

  async function listLibrary(revision = "HEAD") {
    const path = "/git/trees/" + encodeURIComponent(revision)
    const snapshot = await git(path + "?recursive=1")
    let entries = snapshot.tree
    if (snapshot.truncated) {
      const root = await git(path)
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

  async function flushBatch(captures, { overwrite = false, single = false } = {}) {
    if (!captures.length) return new Map()
    for (const { recipe } of captures) {
      if (!hasSteps(recipe)) throw new Error(noSteps)
    }
    const uploaded = new Map()
    const blob = (path, fields) => ({ path, mode: "100644", type: "blob", ...fields })
    branch ??= (await git("")).default_branch
    const ref = "/heads/" + branch.split("/").map(encodeURIComponent).join("/")
    for (let attempt = 0; ; attempt++) {
      const { object: { sha: head } } = await git("/git/ref" + ref)
      const { tree: { sha: base_tree } } = await git("/git/commits/" + encodeURIComponent(head))
      const library = await listLibrary(base_tree)
      const pending = captures.filter(({ recipe }) => overwrite || !library.ids.has(recipe.id))
      const published = new Map()
      if (!pending.length) return published
      const tree = []
      for (const { recipe, photo } of pending) {
        const recipePath = "recipes/" + recipe.id + ".json"
        const images = library.images.get(recipe.id) ?? []
        let image = null
        if (photo) {
          const path = "images/" + recipe.id + "." + photo.extension
          if (!uploaded.has(path)) {
            const { sha } = await git("/git/blobs", "POST", { content: photo.content, encoding: "base64" })
            uploaded.set(path, sha)
          }
          tree.push(blob(path, { sha: uploaded.get(path) }))
          image = imageMetadata(path, photo.mime)
          for (const previous of images) {
            if (previous !== path) tree.push(blob(previous, { sha: null }))
          }
        } else if (library.ids.has(recipe.id) && images.length) {
          // Read the same revision as base_tree, including after a ref conflict.
          const file = await git(contents(recipePath) + "?ref=" + encodeURIComponent(head))
          const previous = decodeJson(file).data.image
          if (images.includes(previous?.path)) image = previous
        }
        tree.push(blob(recipePath, { content: recipeJson(recipe, image) }))
        published.set(recipe.id, image)
      }
      const next = await git("/git/trees", "POST", { base_tree, tree })
      const amount = pending.length
      const noun = { one: "przepis", few: "przepisy", many: "przepisów" }[new Intl.PluralRules("pl").select(amount)]
      const first = pending[0].recipe
      const message = single
        ? (library.ids.has(first.id) ? "Zaktualizuj przepis: " : "Dodaj przepis: ") + first.title
        : "Dodaj " + amount + " " + noun + " z Cookidoo"
      const commit = await git("/git/commits", "POST", { message, tree: next.sha, parents: [head] })
      try {
        await git("/git/refs" + ref, "PATCH", { sha: commit.sha, force: false })
        return published
      } catch (error) {
        if (![409, 422].includes(error.status) || attempt >= 5) throw error
      }
    }
  }

  return { checkConnection, getFile, readJson, saveRecipe, saveCategories, listLibrary, flushBatch }
}
