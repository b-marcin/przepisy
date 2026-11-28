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

async function fetchPhoto(url) {
  const address = URL.parse(url)
  if (address?.origin !== "https://assets.tmecosys.com") {
    throw new Error("Adres zdjęcia jest poza serwisem Cookidoo.")
  }
  const response = await fetch(address, { credentials: "omit", redirect: "error" })
  if (!response.ok) throw new Error("Nie udało się pobrać zdjęcia z Cookidoo.")
  const mime = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase()
  const extension = imageExtensions.get(mime)
  if (!extension) throw new Error("Cookidoo zwróciło nieobsługiwany format zdjęcia.")
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.length === 0) throw new Error("Cookidoo zwróciło puste zdjęcie.")
  return { mime, extension, content: toBase64(bytes) }
}

export function createGitHub({ token, repo }) {
  const base = "https://api.github.com/repos/" + repo.split("/").map(encodeURIComponent).join("/")
  const contents = path => "/contents/" + path.split("/").map(encodeURIComponent).join("/")
  const headers = { Accept: "application/vnd.github+json", Authorization: "Bearer " + token }

  function request(path, init) {
    return fetch(base + path, { ...init, headers: { ...headers, ...init?.headers }, cache: "no-store" })
  }

  async function checkConnection() {
    const response = await request("")
    if (!response.ok) throw new GitHubError(response.status)
  }

  async function getFile(path) {
    const response = await request(contents(path))
    if (response.status === 404) return null
    if (!response.ok) throw new GitHubError(response.status)
    const { sha } = await response.json()
    return { sha }
  }

  async function putFile(path, base64, message, sha) {
    const upload = currentSha => request(contents(path), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, content: base64, ...(currentSha ? { sha: currentSha } : {}) })
    })
    let response = await upload(sha)
    if ([409, 422].includes(response.status)) response = await upload((await getFile(path))?.sha)
    if (!response.ok) throw new GitHubError(response.status)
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
        image = { path, mime, width: null, height: null }
      } catch {
        withoutPhoto = true
      }
    }
    setStep("recipe")
    const json = JSON.stringify({ ...recipe, image }, null, 2) + "\n"
    await putFile(recipePath, toBase64(new TextEncoder().encode(json)), message, current?.sha)
    return { withoutPhoto }
  }

  return { checkConnection, getFile, putFile, saveRecipe }
}
