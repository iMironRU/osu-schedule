/* ============================================================
   service worker: оболочка + данные + расписания
   Стратегии:
     оболочка (html/css/js/icons) — precache, stale-while-revalidate
     data/index.json            — network-first, фолбэк кэш
     расписания (osu.ru/api)    — network-first, фолбэк кэш (офлайн)
   ============================================================ */
const VERSION = 'v1.6.0';
const SHELL = `osu-shell-${VERSION}`;
const DATA = `osu-data-${VERSION}`;
const RUNTIME = `osu-runtime-${VERSION}`;

const SHELL_FILES = [
  './',
  'index.html',
  'css/app.css',
  'js/app.js',
  'js/config.js',
  'js/osu.js',
  'js/search.js',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'img/made-in-russia.svg',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await Promise.allSettled(SHELL_FILES.map((f) => cache.add(f)));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = [SHELL, DATA, RUNTIME];
    const names = await caches.keys();
    await Promise.all(names.filter((n) => !keep.includes(n)).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

const isSchedule = (url) =>
  url.pathname.includes('/api/schedule') || url.hostname === 'www.osu.ru';

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // переход по адресу приложения (/g/..., /settings) без сети — отдаём оболочку
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        return await fetch(request);
      } catch {
        const cache = await caches.open(SHELL);
        return (await cache.match('index.html')) || (await cache.match('./')) || Response.error();
      }
    })());
    return;
  }

  // расписания и справочник — сеть, при неудаче кэш
  if (isSchedule(url)) {
    event.respondWith((async () => {
      const cache = await caches.open(RUNTIME);
      try {
        const res = await fetch(request);
        if (res.ok) cache.put(request, res.clone());
        return res;
      } catch (e) {
        const hit = await cache.match(request);
        if (hit) return hit;
        throw e;
      }
    })());
    return;
  }

  if (url.pathname.endsWith('/build.json')) {
    // версия всегда проверяется по сети, без кэша
    event.respondWith(fetch(request).catch(() => new Response('{}', { headers: { 'Content-Type': 'application/json' } })));
    return;
  }

  if (url.pathname.endsWith('/data/index.json')) {
    event.respondWith((async () => {
      const cache = await caches.open(DATA);
      try {
        const res = await fetch(request);
        if (res.ok) cache.put(request, res.clone());
        return res;
      } catch (e) {
        const hit = await cache.match(request);
        if (hit) return hit;
        throw e;
      }
    })());
    return;
  }

  // оболочка: сеть в приоритете, кэш — когда сети нет
  if (url.origin === location.origin) {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL);
      try {
        const res = await fetch(request);
        if (res.ok) cache.put(request, res.clone());
        return res;
      } catch {
        return (await cache.match(request, { ignoreSearch: true }))
          || (await cache.match('index.html'))
          || Response.error();
      }
    })());
  }
});


/* ---------------------------------------------------------- уведомления */
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { title: 'Расписание', body: '' }; }
  const title = data.title || 'Расписание ОГУ';
  const body = data.body || '';
  event.waitUntil(self.registration.showNotification(title, {
    body,
    tag: data.tag || 'osu-schedule',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url: data.url || '/' },
    renotify: false,
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/';
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if ('focus' in c) {
        c.navigate(url).catch(() => {});
        return c.focus();
      }
    }
    return self.clients.openWindow(url);
  })());
});
