// aoTRIP – Offline-Speicher und Aktualisierung.
//
// VERSION wird beim „Veröffentlichen“ automatisch gesetzt (aus den Programmdateien).
// Ändert sich das Programm, ändert sich diese Datei, der Browser lädt die neue Version
// im Hintergrund und die Seite bietet „Jetzt aktualisieren“ an.
// Inhalte (pub/data.enc, verschlüsselte Fotos und GPX) haben einen eigenen Speicher, der Updates überlebt.
const VERSION = 'c914c58a'; // @@VERSION@@
const SHELL_CACHE = 'ar-shell-' + VERSION;
const MEDIA_CACHE = 'ar-media';
const SHELL = [
  './', 'index.html', 'style.css', 'app.js', 'gpx.js', 'crypto.js',
  'leaflet/leaflet.js', 'leaflet/leaflet.css',
  'leaflet/images/marker-icon.png', 'leaflet/images/marker-icon-2x.png', 'leaflet/images/marker-shadow.png',
  'leaflet/images/layers.png', 'leaflet/images/layers-2x.png',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
  'fonts/atkinson-next-400.woff2', 'fonts/atkinson-next-500.woff2', 'fonts/atkinson-next-600.woff2', 'fonts/atkinson-next-700.woff2',
];

self.addEventListener('install', (e) => {
  // Kein skipWaiting: die neue Version wartet, bis die Seite sie freigibt.
  e.waitUntil(caches.open(SHELL_CACHE).then((c) => Promise.all(SHELL.map(async (u) => {
    // „reload“ umgeht den HTTP-Zwischenspeicher, damit nie halb alte Dateien landen
    const res = await fetch(new Request(u, { cache: 'reload' }));
    if (!res.ok) throw new Error('Fehlt: ' + u);
    await c.put(new Request(u), res);
  }))));
});

self.addEventListener('message', (e) => {
  if (e.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((k) => (k.startsWith('ar-shell-') && k !== SHELL_CACHE) || k === 'ar-static-v1')
        .map((k) => caches.delete(k))))
      .then(() => self.clients.claim()));
});

async function networkFirst(req) {
  try {
    const res = await fetch(req, { cache: 'no-store' });
    if (res.ok) { const copy = res.clone(); caches.open(MEDIA_CACHE).then((c) => c.put(req, copy)); }
    return res;
  } catch (err) {
    const hit = await caches.match(req);
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;          // Karten-Kacheln, Routing: immer direkt
  if (url.pathname.startsWith('/api/')) return;        // Planer-Server nie merken

  // Inhalte und Versionsnummer: erst Netz, sonst gemerkte Fassung
  if (url.pathname.endsWith('/pub/data.enc') || url.pathname.endsWith('/pub/meta.json') || url.pathname.endsWith('/version.json')) {
    e.respondWith(networkFirst(req));
    return;
  }
  // verschlüsselte Fotos und GPX: Dateinamen ändern sich nie (Inhalt bestimmt den Namen), gemerkte Fassung zuerst
  if (/\/pub\/f\//.test(url.pathname)) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(MEDIA_CACHE).then((c) => c.put(req, copy)); }
      return res;
    })));
    return;
  }
  // Programm: genau die Fassung dieser Version, nie vermischt
  e.respondWith(
    caches.open(SHELL_CACHE).then(async (c) => {
      const hit = await c.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') {
        const idx = await c.match('index.html');
        if (idx) return idx;
      }
      return fetch(req);
    }));
});
