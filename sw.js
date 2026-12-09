// duostranger service worker: network-first pages, cache-first icons. Never touches WebSockets.
const V = "ds-v2", SHELL = ["/", "/index.html", "/manifest.json"];
self.addEventListener("install", e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== V).map(x => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== location.origin) return;
  if (u.pathname.startsWith("/icons/")) {
    e.respondWith(caches.match(r).then(m => m || fetch(r).then(x => { const c = x.clone(); caches.open(V).then(ca => ca.put(r, c)); return x; })));
    return;
  }
  e.respondWith(fetch(r).then(x => { const c = x.clone(); caches.open(V).then(ca => ca.put(r, c)); return x; }).catch(() => caches.match(r).then(m => m || caches.match("/index.html"))));
});
