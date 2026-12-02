#!/usr/bin/env node
/**
 * Мини-сервер: статика из web/ + прокси к расписанию osu.ru.
 *
 * Зачем прокси: osu.ru отдаёт страницы только по http, а PWA на https
 * (или на localhost) не может тянуть http-ресурсы напрямую. Прокси
 * прокидывает байты как есть (KOI8-R) и кэширует ответы на диск.
 *
 * Запуск:  node server.mjs [--port 5173]
 */
import http from 'node:http';
import { createReadStream, existsSync, statSync, mkdirSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createPush } from './server/push.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const WEB = join(ROOT, 'web');
const CACHE_DIR = join(ROOT, '.cache');
const OSU = 'http://www.osu.ru/pages/schedule/';
const TTL_MS = 10 * 60 * 1000;

const PORT = Number((process.argv.find((a) => a.startsWith('--port=')) || '').split('=')[1])
  || Number(process.argv[process.argv.indexOf('--port') + 1])
  || Number(process.env.PORT)
  || 5173;

mkdirSync(CACHE_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
};

function cacheFile(url) {
  return join(CACHE_DIR, createHash('sha1').update(url).digest('hex') + '.html');
}

/** Проксирование страницы расписания с дисковым кэшем. */
async function proxySchedule(qs, res) {
  const target = OSU + '?' + qs;
  const file = cacheFile(target);
  if (existsSync(file)) {
    const age = Date.now() - statSync(file).mtimeMs;
    if (age < TTL_MS) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=koi8-r', 'X-Cache': 'HIT' });
      return res.end(readFileSync(file));
    }
  }
  try {
    const upstream = await fetch(target, {
      headers: { 'User-Agent': 'Mozilla/5.0 (osu-schedule-pwa)', 'Accept-Language': 'ru' },
    });
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (upstream.ok) writeFileSync(file, buf);
    res.writeHead(upstream.status, {
      'Content-Type': upstream.headers.get('content-type') || 'text/html; charset=koi8-r',
      'X-Cache': 'MISS',
    });
    res.end(buf);
  } catch (e) {
    if (existsSync(file)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=koi8-r', 'X-Cache': 'STALE' });
      return res.end(readFileSync(file));
    }
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('osu.ru недоступен: ' + e.message);
  }
}

function json(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(data));
}

const push = createPush({ stateDir: join(ROOT, 'state'), port: PORT });

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end('{"ok":true}');
  }

  // ---- уведомления (Web Push) ----
  if (url.pathname.startsWith('/api/push/')) {
    const readJson = () => new Promise((resolve) => {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 1e6) req.destroy(); });
      req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } });
    });

    try {
      if (url.pathname === '/api/push/vapid' && req.method === 'GET') {
        return json(res, { key: push.publicKey(), subject: process.env.VAPID_SUBJECT || 'mailto:post@mail.osu.ru' });
      }
      if (url.pathname === '/api/push/subscribe' && req.method === 'POST') {
        return json(res, push.subscribe(await readJson()));
      }
      if (url.pathname === '/api/push/unsubscribe' && req.method === 'POST') {
        const body = await readJson();
        return json(res, push.unsubscribe(body.endpoint));
      }
      if (url.pathname === '/api/push/status' && req.method === 'GET') {
        return json(res, push.status(url.searchParams.get('endpoint') || ''));
      }
      if (url.pathname === '/api/push/test' && req.method === 'POST') {
        const body = await readJson();
        return json(res, await push.sendTest(body.endpoint));
      }
      if (url.pathname === '/api/push/homework' && req.method === 'POST') {
        const body = await readJson();
        return json(res, push.setHomework(body.endpoint, body.homework));
      }
      if (url.pathname === '/api/push/preview' && req.method === 'POST') {
        const body = await readJson();
        return json(res, await push.preview(body));
      }
      return json(res, { error: 'not_found' }, 404);
    } catch (e) {
      return json(res, { error: String(e.message || e) }, 400);
    }
  }

  // ---- приём OAuth-токена Яндекса (страница /yandex.html) ----
  // Токен появляется в адресе после согласия и «исчезает» на странице Яндекса,
  // поэтому забираем его на своей странице и сохраняем сразу.
  if (url.pathname === '/api/yandex/token' && req.method === 'POST') {
    const readBody = () => new Promise((resolve) => {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 1e5) req.destroy(); });
      req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } });
    });
    const body = await readBody();
    const token = String(body.token || '').trim();
    const origin = String(req.headers.origin || '');
    const allowed = !origin || /^https?:\/\/(osu\.schedule\.imiron\.ru|localhost:5173)$/.test(origin);

    if (!allowed) return json(res, { ok: false, error: 'чужой origin' }, 403);
    if (!/^[\w.\-]{20,300}$/.test(token)) return json(res, { ok: false, error: 'токен не похож на токен' }, 400);

    try {
      const r = await fetch('https://api-metrika.yandex.net/management/v1/counters', {
        headers: { Authorization: `OAuth ${token}`, 'Content-Type': 'application/x-yametrika+json' },
      });
      if (!r.ok) {
        return json(res, { ok: false, error: `Метрика ответила HTTP ${r.status} — проверьте права metrika:read` }, 400);
      }
      const data = await r.json();
      const counters = Array.isArray(data.counters) ? data.counters : [];
      const stateDir = join(ROOT, 'state');
      mkdirSync(stateDir, { recursive: true });
      const tokenPath = join(stateDir, 'yandex-token.json');
      writeFileSync(tokenPath,
        JSON.stringify({ token, saved: new Date().toISOString(), counters: counters.map((c) => c.id) }, null, 2),
        { mode: 0o600 });
      try { chmodSync(tokenPath, 0o600); } catch { /* не критично */ }
      console.log(`yandex: токен сохранён (счётчиков видно: ${counters.length})`);
      return json(res, {
        ok: true,
        counters: counters.length,
        list: counters.slice(0, 12).map((c) => ({ id: c.id, site: c.site || '', name: c.name || '' })),
      });
    } catch (e) {
      return json(res, { ok: false, error: String(e.message || e) }, 502);
    }
  }

  if (url.pathname === '/api/schedule') {
    const qs = url.searchParams.toString();
    if (!qs.includes('who=')) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end('{"error":"нет параметра who"}');
    }
    return proxySchedule(qs, res);
  }

  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  let file = normalize(join(WEB, rel));

  // Адреса приложения без решётки (/g/26pi-b-rksicr, /settings, /r/3-306):
  // файла нет — отдаём оболочку, маршрут разберёт клиент.
  const isRoute = !extname(file);   // адреса приложения: /g/..., /settings, /r/3-306
  if ((!file.startsWith(WEB) || !existsSync(file) || statSync(file).isDirectory()) && isRoute) {
    file = join(WEB, 'index.html');
  }
  if (!file.startsWith(WEB) || !existsSync(file) || statSync(file).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('404');
  }
  const ext = extname(file);
  const noCache = ['.html', '.js', '.css', '.json', '.webmanifest'].includes(ext);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': noCache ? 'no-cache' : 'public, max-age=86400',
  });
  createReadStream(file).pipe(res);
});

server.listen(PORT, () => {
  console.log(`▸ Расписание ОГУ: http://localhost:${PORT}`);
  push.start();
});
