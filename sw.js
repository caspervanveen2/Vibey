// Keeps a copy of the app itself, so it opens without internet. Calendar data is
// stored separately by google.js.
const SHELL = "vibey-shell";
const FILES = ["./", "style.css", "config.js", "demo.js", "google.js", "app.js", "manifest.webmanifest", "icon-32.png", "icon-180.png", "icon-192.png"];
self.addEventListener("install", e => { self.skipWaiting(); e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES))); });
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  // Newest version first; fall back to the copy when offline or slower than 3 seconds.
  e.respondWith((async () => {
    const cache = await caches.open(SHELL);
    const fresh = fetch(e.request.url, { cache: "no-cache" }).then(r => { if (r.ok) cache.put(e.request.url, r.clone()); return r; });
    fresh.catch(() => {});
    const saved = await cache.match(e.request.url);
    if (!saved) return fresh;
    return Promise.race([fresh, new Promise(r => setTimeout(r, 3000, saved))]).catch(() => saved);
  })());
});
