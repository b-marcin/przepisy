export const defaults = {
  token: "",
  repo: "b-marcin/przepisy-data",
  appUrl: "https://b-marcin.github.io/przepisy/"
}

export function readSettings() {
  return chrome.storage.local.get(defaults)
}

export function normalizeSettings({ token, repo, appUrl }) {
  repo = repo.trim()
  if (!/^[a-z\d-]+\/[a-z\d_.-]+$/i.test(repo) || /\/\.{1,2}$/.test(repo)) {
    throw new Error("Wpisz repozytorium w formacie właściciel/nazwa.")
  }
  const url = URL.parse(appUrl.trim())
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Wpisz pełny adres aplikacji zaczynający się od https:// lub http://.")
  }
  url.hash = ""
  return { token: token.trim(), repo, appUrl: url.href }
}
