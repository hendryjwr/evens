// The deploy workflow replaces "dev" with the commit id, so each release gets its own cache.
const VERSION = 'dev';
const CACHE = `evens-${VERSION}`;
const FILES = ['./', 'index.html', 'styles.css', 'config.js', 'manifest.webmanifest',
  'js/app.js', 'js/money.js', 'js/store.js', 'js/motion.js', 'js/rates.js', 'js/venmo.js', 'js/photos.js', 'js/kinds.js', 'icons/icon.svg', 'fonts/lilita-one.woff2', 'themes/default/theme.css', 'themes/default/cover.svg', 'themes/city/theme.css', 'themes/city/cover.svg', 'themes/beach/theme.css', 'themes/beach/cover.svg', 'themes/ski/theme.css', 'themes/ski/cover.svg', 'themes/camping/theme.css', 'themes/camping/cover.svg', 'themes/road/theme.css', 'themes/road/cover.svg', 'themes/home/theme.css', 'themes/home/cover.svg', 'themes/party/theme.css', 'themes/party/cover.svg', 'themes/party/flags.svg', 'themes/mexico/theme.css', 'themes/mexico/cover.svg', 'themes/mexico/flags.svg', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  if (VERSION === 'dev') return;
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const old = (await caches.keys()).filter((k) => k.startsWith('evens-') && k !== CACHE);
    await Promise.all(old.map((k) => caches.delete(k)));
    await self.clients.claim();
    if (old.length) refresh(await self.clients.matchAll({ type: 'window' }));
  })());
});

// Pages open during an update still show the old version, so reload them, except where someone may be typing.
// Changing the query makes it a real reload: with only a #, the browser would stay on the same page.
function refresh(pages) {
  for (const page of pages) {
    const url = new URL(page.url);
    if (/^#\/(new|join|g\/[^/]+\/(add|pay|e|convert|settings))/.test(url.hash)) continue;
    url.search = `?v=${VERSION}`;
    page.navigate(url.href).catch(() => {});
  }
}

self.addEventListener('fetch', (e) => {
  if (VERSION === 'dev' || e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE)
    .then((c) => c.match(e.request, { ignoreSearch: true }))
    .then((hit) => hit || fetch(e.request)));
});
