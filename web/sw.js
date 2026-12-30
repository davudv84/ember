// Offline support. Network first, so a running server always wins; when it cannot be reached, the last copy seen.
// The page shell and the first location are saved on install; other locations are saved when first opened.
const CACHE = "ember-v2";
const SHELL = ["./", "styles.css", "app.js", "core.js", "flow.js", "favicon.svg", "data/manifest.json", "data/places.jpg", "data/thumbs.jpg"];

self.addEventListener("install", (e) => e.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  const manifest = await (await fetch("data/manifest.json")).json();
  await cache.addAll([...SHELL, "data/" + manifest.featured[0].file]);
  self.skipWaiting();
})()));

self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || Response.error()));
});
