import { createGitHub } from "./github.js"
import { normalizeSettings, readSettings } from "./settings.js"

const form = document.querySelector("#settings")
const check = document.querySelector("#check")
const status = document.querySelector("#form-status")
const fields = ["token", "repo", "appUrl"].map(name => form.elements.namedItem(name))

function announce(message, tone = "") {
  status.textContent = message
  status.dataset.tone = tone
}

function setBusy(busy) {
  form.setAttribute("aria-busy", String(busy))
  for (const control of form.elements) control.disabled = busy
}

async function perform(action) {
  if (!form.reportValidity()) return
  const values = Object.fromEntries(new FormData(form))
  setBusy(true)
  try {
    const settings = normalizeSettings(values)
    if (action === "check") {
      if (!settings.token) throw new Error("Wklej token GitHub, aby sprawdzić połączenie.")
      announce("Sprawdzanie połączenia…")
      await createGitHub(settings).checkConnection()
      announce("Połączenie działa.", "ok")
    } else {
      await chrome.storage.local.set(settings)
      announce("Ustawienia zapisane.", "ok")
    }
  } catch (error) {
    announce(error instanceof TypeError ? "Sprawdź połączenie z internetem i spróbuj ponownie." : error.message, "error")
  } finally {
    setBusy(false)
  }
}

form.addEventListener("submit", event => {
  event.preventDefault()
  void perform("save")
})
form.addEventListener("input", () => announce(""))
check.addEventListener("click", () => void perform("check"))

setBusy(true)
try {
  const settings = await readSettings()
  for (const field of fields) field.value = settings[field.name]
} catch {
  announce("Nie udało się wczytać ustawień.", "error")
} finally {
  setBusy(false)
}
