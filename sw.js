// Plushie Ledger service worker: keeps the app itself on the phone so it opens fast, and opens at all,
// on bad or no WiFi. The ledger's data already lives on the device in Firestore's own offline cache;
// this covers the page, Firebase's code, the scanner, the QR codes, fonts and the tag designs.
//
// - The page: try the internet for up to 3 seconds, otherwise open the saved copy at once
//   (the newer copy still lands in the background, and the app's update check picks it up).
// - Libraries with a version in their address never change: saved copy first.
// - The app's other files (icons, tags, firebase-config.js): saved copy first, refreshed in the background.
// - Everything else (Firestore, sign-in, Square, photos' background remover) goes straight to the network.
const CACHE = "ledger-v1";
const PAGE = new URL("./", self.registration.scope).href;
const APP_FILES = ["./", "firebase-config.js", "manifest.webmanifest", "icon.svg", "icon-180.png", "icon-192.png", "icon-512.png",
  "tags/tag-front.svg", "tags/tag-back.svg"];
const LIBS = [
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js",
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js",
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js",
  "https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js",
  "https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js",
];
// Versioned addresses that are safe to keep forever (the background remover is left out: it's ~50MB)
const KEEP = [/^https:\/\/www\.gstatic\.com\/firebasejs\/\d/, /^https:\/\/cdn\.jsdelivr\.net\/npm\/(html5-qrcode|qrcode-generator)@/,
  /^https:\/\/fonts\.(googleapis|gstatic)\.com\//];

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    // One file that can't be fetched right now shouldn't stop the rest from being saved
    await Promise.all([...APP_FILES.map((f) => new URL(f, self.registration.scope).href), ...LIBS].map((u) =>
      fetch(u, { cache: "reload", mode: u.startsWith(self.location.origin) ? "same-origin" : "cors" })
        .then((r) => (r.ok ? c.put(u === PAGE ? PAGE : u, r) : null)).catch(() => {})));
    self.skipWaiting();
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

// Fonts and scripts loaded without CORS come back "opaque" (status 0); those are fine to keep too
const save = async (key, res) => { if (res && (res.ok || res.type === "opaque")) { const c = await caches.open(CACHE); await c.put(key, res.clone()); } return res; };

self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET") return;
  const same = url.origin === self.location.origin;

  // The page itself (including Square's return with ?data=…): internet first, saved copy after 3 seconds
  if (req.mode === "navigate" && same) {
    e.respondWith((async () => {
      const net = fetch(req).then((r) => (r.ok ? save(PAGE, r) : r));
      const saved = caches.match(PAGE);
      const late = new Promise((res) => setTimeout(res, 3000)).then(() => saved);
      e.waitUntil(net.catch(() => {}));
      try {
        const first = await Promise.race([net, late]);
        if (first) return first;
        return await net;
      } catch (err) {
        return (await saved) || Response.error();
      }
    })());
    return;
  }

  if (same) {
    // The app's update check asks for a fresh copy: always ask the internet, and keep what comes back
    if (req.cache === "reload" || req.cache === "no-store") {
      const isPage = url.pathname === new URL(PAGE).pathname || url.pathname.endsWith("/index.html");
      if (isPage) e.respondWith(fetch(req).then((r) => (r.ok ? save(PAGE, r) : r)));
      return;
    }
    if (!APP_FILES.some((f) => url.href === new URL(f, self.registration.scope).href)) return;
    // Saved copy now, refreshed in the background
    e.respondWith((async () => {
      const hit = await caches.match(req, { ignoreSearch: true });
      const net = fetch(req).then((r) => save(req, r)).catch(() => null);
      if (hit) { e.waitUntil(net); return hit; }
      return (await net) || Response.error();
    })());
    return;
  }

  if (KEEP.some((re) => re.test(req.url))) {
    e.respondWith((async () => (await caches.match(req)) || fetch(req).then((r) => save(req, r)))());
  }
});
