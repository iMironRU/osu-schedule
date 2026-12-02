/**
 * Прокси расписания для статического хостинга (GitHub Pages и т.п.).
 *
 * Зачем: osu.ru отдаёт страницы только по http, а PWA на https не может
 * тянуть http-ресурсы. Воркер проксирует запрос и кэширует ответы на 10 минут.
 *
 * Деплой (бесплатный план достаточно):
 *   1. npm i -g wrangler && wrangler login
 *   2. wrangler deploy proxy/cloudflare-worker.mjs --name osu-proxy --compatibility-date 2024-11-01
 *   3. получившийся адрес прописать в web/js/config.js → window.OSU_CONFIG.proxy
 */

const OSU = 'http://www.osu.ru/pages/schedule/';
const TTL = 600; // секунд

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,OPTIONS',
  'Access-Control-Allow-Headers': '*',
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }

    if (url.pathname === '/api/health' || url.pathname === '/health') {
      return json({ ok: true });
    }

    if (url.pathname !== '/api/schedule' && url.pathname !== '/schedule') {
      return json({ error: 'not_found' }, 404);
    }

    const qs = url.searchParams.toString();
    if (!qs.includes('who=')) return json({ error: 'нужен параметр who' }, 400);

    const target = OSU + '?' + qs;
    const cache = caches.default;
    const cacheKey = new Request(target, { method: 'GET' });

    let upstream = await cache.match(cacheKey);
    if (!upstream) {
      const res = await fetch(target, {
        headers: { 'User-Agent': 'Mozilla/5.0 (osu-schedule-pwa)', 'Accept-Language': 'ru' },
      });
      if (!res.ok) return json({ error: `osu.ru ответил ${res.status}` }, 502);
      // отдаём байты как есть: страница в KOI8-R, клиент декодирует сам
      upstream = new Response(res.body, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=koi8-r',
          'Cache-Control': `public, max-age=${TTL}`,
          ...CORS,
        },
      });
      ctx.waitUntil(cache.put(cacheKey, upstream.clone()));
    }

    const out = new Response(upstream.body, upstream);
    for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v);
    return out;
  },
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS },
  });
}
