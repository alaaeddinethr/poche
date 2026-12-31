// Garde l'appli et les pochettes sur le téléphone pour qu'elle s'ouvre sans connexion.
// Changer SHELL à chaque mise à jour des fichiers.
const SHELL = 'poche-12';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'id3.js', 'lyrics.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL)
    .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('poche-') && k !== SHELL).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const own = new URL(e.request.url).origin === location.origin;
  if (e.request.method !== 'GET' || (!own && e.request.destination !== 'image')) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: own, ignoreVary: true }).then(hit => hit || fetch(e.request)));
});
