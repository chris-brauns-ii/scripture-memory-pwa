/* Service worker: precache the app shell; runtime-cache CDN (transformers.js / Whisper model files). */
const VERSION = 'sm-v26.1';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'grading.js', 'scheduler.js', 'seeds.js', 'library-verses.js', 'translation-notes.js', 'extra-verses.js', 'store.js', 'debuglog.js', 'sessionrec.js', 'speech.js', 'syncmerge.js', 'cloud.js', 'vendor/supabase-js-2.120.0.umd.js',
  'manifest.json', 'fonts/newsreader-roman.woff2', 'fonts/newsreader-italic.woff2', 'fonts/Vollkorn.ttf', 'fonts/HankenGrotesk.ttf', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION && k.startsWith('sm-')).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    // cache-first, refresh in background (stale-while-revalidate)
    e.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => {
      const net = fetch(req).then(r => { if (r.ok) caches.open(VERSION).then(c => c.put(req, r.clone())); return r; }).catch(() => hit);
      return hit || net;
    }));
  } else if (/cdn\.jsdelivr\.net$/.test(url.hostname)) {
    e.respondWith(caches.open(VERSION + '-cdn').then(c => c.match(req).then(hit =>
      hit || fetch(req).then(r => { if (r.ok) c.put(req, r.clone()); return r; }))));
  }
  // huggingface model files are cached by transformers.js itself in Cache Storage.
});
