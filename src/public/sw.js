/*
 * Abhi Racing offline worker.
 * Keeps a copy of the app on the phone, so it opens without internet and practice mode works offline.
 * Online racing still needs the server. The cache name includes the build version, which the
 * server fills in, so each new release replaces the old copy.
 */
const CACHE = "abhi-racing-__VERSION__";
const APP_SHELL = ["/", "/client.js", "/shared/game.js", "/manifest.webmanifest",
  "/icons/icon-192.png", "/icons/icon-512.png", "/icons/apple-touch-icon.png"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith("abhi-racing-") && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.pathname === "/ws" || url.pathname === "/healthz" || url.pathname === "/readyz") return;   // always live

  // Fonts: use the saved copy if we have one.
  if (url.hostname.endsWith("fonts.googleapis.com") || url.hostname.endsWith("fonts.gstatic.com")) {
    event.respondWith(caches.open(CACHE).then(async c => {
      const hit = await c.match(req);
      if (hit) return hit;
      try { const res = await fetch(req); if (res.ok || res.type === "opaque") c.put(req, res.clone()); return res; }
      catch (e) { return Response.error(); }
    }));
    return;
  }
  if (url.origin !== location.origin) return;

  // Our own files: try the network first (so updates arrive), fall back to the saved copy offline.
  event.respondWith((async () => {
    const c = await caches.open(CACHE);
    try {
      const res = await fetch(req);
      if (res.ok) c.put(url.pathname === "/" || url.pathname === "/index.html" ? "/" : req, res.clone());
      return res;
    } catch (e) {
      return (await c.match(req, { ignoreSearch: true })) || (req.mode === "navigate" ? c.match("/") : Response.error());
    }
  })());
});
