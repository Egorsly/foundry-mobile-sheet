/* Service worker: оболочка приложения кешируется, данные листов — всегда из сети
   (офлайн-копию листа приложение держит само в localStorage). */
const VERSION = "ms-1.0.0";
const SHELL = ["./", "./index.html", "./app.js", "./style.css", "../shared/crypto.js",
  "./manifest.webmanifest", "./icons/icon.svg", "./icons/icon-192.png", "./icons/icon-512.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.pathname.endsWith(".json")) return; // данные — мимо кеша
  const isShell = url.origin === location.origin && SHELL.some(p => url.pathname.endsWith(p.replace(/^\.{1,2}\//, "/")));
  if (!isShell) return;
  // stale-while-revalidate: быстро из кеша, в фоне обновляем
  e.respondWith(caches.open(VERSION).then(async cache => {
    const hit = await cache.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then(r => { if (r.ok) cache.put(e.request, r.clone()); return r; }).catch(() => hit);
    return hit ?? net;
  }));
});
