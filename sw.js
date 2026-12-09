// Offline support + updates.
// - Every version has its own cache ("night-report-<version>"), filled when the
//   new version installs, so the app opens with weak or no internet.
// - When js/version.js changes on the server, the browser installs the new
//   version in the background; the page shows "تحديث متاح" and only switches
//   when he taps "تحديث" (no mixing of old and new files).
// Only this site's own files are cached; nothing is sent anywhere.
importScripts("js/version.js");
const CACHE = "night-report-" + APP_VERSION + "-b" + APP_BUILD;
const FILES = [
  "./", "index.html", "styles.css", "manifest.webmanifest",
  "js/version.js", "js/icons.js", "js/store.js", "js/photos.js", "js/pdf.js", "js/report.js", "js/demo.js", "js/app.js",
  "assets/logo-eden.png", "assets/logo-authority.png", "assets/icon-192.png", "assets/icon-512.png",
  "fonts/cairo-arabic-400-normal.woff2", "fonts/cairo-arabic-700-normal.woff2",
  "fonts/cairo-latin-400-normal.woff2", "fonts/cairo-latin-700-normal.woff2",
];

self.addEventListener("install", (e) => {
  // cache: "reload" skips the browser's HTTP cache, so we get the new files.
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))));
  // No skipWaiting here: the page asks for it when he taps "تحديث".
});

self.addEventListener("message", (e) => {
  if (e.data && e.data.type === "SKIP_WAITING") self.skipWaiting();
  if (e.data && e.data.type === "GET_VERSION" && e.source) e.source.postMessage({ type: "VERSION", version: APP_VERSION });
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("night-report") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // the app page itself always comes from this version's cache
    const key = e.request.mode === "navigate" ? "index.html" : e.request;
    const hit = await cache.match(key, { ignoreSearch: true });
    if (hit) return hit;
    return fetch(e.request);
  })());
});
