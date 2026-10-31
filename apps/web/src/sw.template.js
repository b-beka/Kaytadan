// Service worker, generated at build time (see vite.config.ts): the build fills in its version and file list.
// - the app shell and all main assets are cached on install, so the app opens without a network;
// - a new version waits until the user taps "Обновить" (message SKIP_WAITING), then old caches go;
// - /api/ is never cached; lazy parts (Excel, Anki readers) are cached the first time they are used.
const CACHE = "kaytadan-__VERSION__";
const PRECACHE = __PRECACHE__;

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)));
});

self.addEventListener("message", (e) => {
  if (e.data === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("kaytadan-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  const fonts = url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com";
  if (!sameOrigin && !fonts) return;
  if (sameOrigin && url.pathname.startsWith("/api/")) return;

  // pages (including /share and shortcuts): network first, the cached shell when offline
  if (req.mode === "navigate") {
    e.respondWith(fetch(req).catch(() => caches.match("/", { cacheName: CACHE })));
    return;
  }

  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(req);
      if (hit && !fonts) return hit; // hashed assets never change
      const fresh = fetch(req)
        .then((res) => {
          if (res.ok || res.type === "opaque") cache.put(req, res.clone());
          return res;
        })
        .catch(() => hit);
      return hit ?? fresh;
    }),
  );
});

// Daily reminder from the own server
self.addEventListener("push", (e) => {
  let msg = { title: "Kaytadan", body: "Пора повторить слова", url: "/?tab=study" };
  try {
    msg = { ...msg, ...e.data.json() };
  } catch {
    /* plain or empty payload */
  }
  e.waitUntil(self.registration.showNotification(msg.title, { body: msg.body, icon: "/icon-192.png", badge: "/icon-96.png", tag: "kaytadan-reminder", data: { url: msg.url } }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = e.notification.data?.url || "/";
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      const open = list.find((c) => new URL(c.url).origin === self.location.origin);
      if (open) return open.focus().then((c) => c.navigate(url));
      return self.clients.openWindow(url);
    }),
  );
});
