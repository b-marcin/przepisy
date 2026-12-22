/** A value saved on this device. Its shape is unknown until the caller checks it. */
export function readLocal(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') } catch { return null }
}

export function writeLocal(key: string, value: unknown) {
  localStorage.setItem(key, JSON.stringify(value))
}
