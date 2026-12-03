const { cacheName, files } = self.__APP_BUILD__
const cachePrefix = 'indo-telur-app-'
const scope = new URL(self.registration.scope)
const shell = new URL('index.html', scope).href
const cachedUrls = files.map((file) => new URL(file, scope).href)
const appRoutes = ['', 'index.html', 'produk', 'nota-baru']

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) =>
    cache.addAll(cachedUrls.map((url) => new Request(url, { cache: 'reload' }))),
  ))
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys.filter((key) => key.startsWith(cachePrefix) && key !== cacheName).map((key) => caches.delete(key)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (!url.href.startsWith(scope.href)) return
  const route = url.pathname.slice(scope.pathname.length).replace(/\/$/, '')
  if (request.mode === 'navigate' && appRoutes.includes(route)) {
    event.respondWith((async () => {
      try {
        const response = await fetch(request, { signal: AbortSignal.timeout(5000) })
        if (response.status < 500) return response
      } catch {
        // The installed app can open from its cached shell without a network.
      }
      return (await caches.open(cacheName)).match(shell)
    })())
  } else if (cachedUrls.includes(url.href)) {
    event.respondWith((async () => (await (await caches.open(cacheName)).match(request)) ?? fetch(request))())
  }
})
