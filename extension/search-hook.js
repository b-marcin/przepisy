(() => {
  const key = "__przepisySearch"
  const requests = new WeakMap()
  const { open, send } = XMLHttpRequest.prototype
  const fetch = window.fetch
  let sequence = 0
  let latest = 0

  function address(method, input) {
    if (typeof method !== "string" || method.toUpperCase() !== "POST") return null
    const url = new URL(input, location.href)
    if (url.protocol !== "https:" || url.port || url.username || url.password ||
        !/^[a-z0-9-]+\.algolia\.net$/i.test(url.hostname) || url.pathname !== "/1/indexes/*/queries") return null
    return url
  }

  function inspect(url, body, order, at) {
    if (!url || typeof body !== "string" || order < latest) return
    const request = JSON.parse(body)?.requests?.find(entry =>
      typeof entry?.indexName === "string" && entry.indexName.startsWith("recipes-") &&
      (entry.type === undefined || entry.type === "default") &&
      entry.hitsPerPage !== 0 && entry.hitsPerPage !== "0")
    if (!request) return
    Object.defineProperty(window, key, {
      configurable: true, value: { url: url.href, request, at }
    })
    latest = order
  }

  XMLHttpRequest.prototype.open = function (method, url) {
    const result = Reflect.apply(open, this, arguments)
    try { requests.set(this, { method, url }) } catch {}
    return result
  }

  XMLHttpRequest.prototype.send = function (body) {
    try {
      const request = requests.get(this)
      if (request) inspect(address(request.method, request.url), body, ++sequence, Date.now())
    } catch {}
    return Reflect.apply(send, this, arguments)
  }

  window.fetch = function (input, init) {
    try {
      const url = address(init?.method ?? input?.method, input?.url ?? input)
      const order = ++sequence
      const at = Date.now()
      if (url && init?.body == null && typeof Request === "function" && input instanceof Request) {
        void input.clone().text().then(body => inspect(url, body, order, at)).catch(() => {})
      } else inspect(url, init?.body, order, at)
    } catch {}
    return Reflect.apply(fetch, this, arguments)
  }
})()
