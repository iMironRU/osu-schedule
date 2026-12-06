/* ============================================================
   osu.js — загрузка и разбор расписания с www.osu.ru
   Сайт отдаёт страницы в KOI8-R (не UTF-8!), поэтому читаем
   ответ как ArrayBuffer и декодируем TextDecoder('koi8-r').
   ============================================================ */

const OSU_ORIGIN = 'http://www.osu.ru';
const CACHE_TTL_MS = 3 * 60 * 60 * 1000;      // 3 часа
const STORE_KEY = 'osu.schedules.v1';

const KIND_CLASS = [
  [/^зач/i, 'credit'], [/^экз/i, 'exam'], [/консульт/i, 'other'],
  [/лекцион/i, 'l'], [/лаборатор/i, 'lb'], [/практическ/i, 'pr'],
];

export const WHO_KIND = { 1: 'group', 2: 'teacher', 3: 'room' };
const KIND_WHO = { group: 1, teacher: 2, room: 3 };
const PARAM_BY_KIND = { group: 'group', teacher: 'prep', room: 'aud' };

/* ---------------- кэш ---------------- */
function readStore() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); }
  catch { return {}; }
}
function writeStore(store) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); }
  catch {
    // переполнили localStorage — чистим самое старое
    const entries = Object.entries(store).sort((a, b) => (a[1].t || 0) - (b[1].t || 0));
    const trimmed = {};
    for (const [k, v] of entries.slice(-Math.floor(entries.length / 2))) trimmed[k] = v;
    try { localStorage.setItem(STORE_KEY, JSON.stringify(trimmed)); } catch { /* ничего */ }
  }
}

/* ---------------- сеть ---------------- */
let proxyBase = null;   // '' — свой сервер рядом, null — ещё не знаем, false — прокси нет

const configuredProxy = (typeof window !== 'undefined' && window.OSU_CONFIG?.proxy) || '';

async function detectProxy() {
  if (proxyBase !== null) return proxyBase;
  const base = configuredProxy.replace(/\/$/, '');
  const health = base ? `${base}/api/health` : '/api/health';
  try {
    const r = await fetch(health, { cache: 'no-store' });
    proxyBase = r.ok ? base : false;
  } catch {
    proxyBase = false;
  }
  return proxyBase;
}

function scheduleUrl(kind, id) {
  const params = new URLSearchParams({
    who: String(KIND_WHO[kind]), what: '1', filial: '1', mode: 'full',
  });
  params.set(PARAM_BY_KIND[kind], String(id));
  return params.toString();
}

async function fetchRaw(kind, id) {
  const qs = scheduleUrl(kind, id);
  const viaProxy = await detectProxy();
  const url = viaProxy === false
    ? `${OSU_ORIGIN}/pages/schedule/?${qs}`
    : `${viaProxy}/api/schedule?${qs}`;
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  return new TextDecoder('koi8-r').decode(buf);
}

/* ---------------- разбор ---------------- */
function paramOf(href) {
  try {
    const u = new URL(href, OSU_ORIGIN + '/pages/schedule/');
    return {
      aud: u.searchParams.get('aud'),
      prep: u.searchParams.get('prep'),
      group: u.searchParams.get('group'),
    };
  } catch { return {}; }
}

function kindSlug(raw) {
  for (const [re, slug] of KIND_CLASS) if (re.test(raw)) return slug;
  return 'other';
}

function parseCell(cell) {
  const holders = [...cell.querySelectorAll('td')];
  const list = holders.length ? holders : [cell];
  const out = [];
  for (const h of list) {
    const dis = h.querySelector('span.dis');
    if (!dis) continue;
    const full = dis.getAttribute('title') || dis.textContent.trim();
    const name = full.replace(/\s*\([^)]*\)\s*$/, '').trim() || dis.textContent.trim();
    const m = full.match(/\(([^)]+)\)\s*$/);
    const kindRaw = m ? m[1].trim() : (h.querySelector('span.lestype')?.textContent.replace(/[()]/g, '').trim() || '');
    const item = { name, kindRaw, kind: kindSlug(kindRaw), room: null, teacher: null, groups: [] };

    // подгруппа: «(ю)», «(д)», «(с)», «(1)» и т.п. в коротком названии
    const shortTxt = dis.textContent.replace(/\d{2}\.\d{2}\.\d{4}/, '').trim();
    const sub = shortTxt.match(/\(([^)]{1,3})\)\s*$/);
    if (sub && !name.includes('(')) item.sub = sub[1];

    for (const a of h.querySelectorAll('a[href*="request=rasp"]')) {
      const p = paramOf(a.getAttribute('href'));
      const label = a.textContent.trim();
      if (p.aud) item.room = { id: p.aud, name: label };
      else if (p.prep) item.teacher = { id: p.prep, name: label };
      else if (p.group) item.groups.push({ id: p.group, name: label });
    }
    out.push(item);
  }
  return out;
}

/**
 * @returns {{semester:string, days:Array<{date:string, weekday:string, pairs:Array}>}}
 */
export function parseSchedule(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const semester = doc.querySelector('#semestr')?.textContent.trim() || '';

  let table = null;
  for (const t of doc.querySelectorAll('table')) {
    const firstRow = t.querySelector('tr');
    if (firstRow && /Дата/.test(firstRow.textContent.slice(0, 12))) { table = t; break; }
  }
  const days = [];
  if (!table) return { semester, days };

  const times = {};
  for (const th of table.querySelectorAll('th')) {
    const m = th.textContent.match(/(\d{1,2})\D+(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})/);
    if (m) times[+m[1]] = `${m[2]}–${m[3]}`;
  }
  const fallback = ['08:00–09:30', '09:40–11:10', '11:20–12:50', '13:20–14:50', '15:00–16:30', '16:40–18:10'];
  fallback.forEach((t, i) => { if (!times[i + 1]) times[i + 1] = t; });

  for (const tr of table.querySelectorAll('tr')) {
    const cells = [...tr.children].filter((el) => el.tagName === 'TD');
    if (!cells.length) continue;
    const m = cells[0].textContent.match(/(\d{2})\.(\d{2})\.(\d{4})/);
    if (!m) continue;
    const date = `${m[3]}-${m[2]}-${m[1]}`;
    const wd = cells[0].textContent.match(/\(([^)]+)\)/);
    const pairs = [];
    cells.slice(1).forEach((cell, i) => {
      const items = parseCell(cell);
      if (items.length) pairs.push({ n: i + 1, time: times[i + 1] || '', items });
    });
    days.push({ date, weekday: wd ? wd[1] : '', pairs });
  }
  days.sort((a, b) => a.date.localeCompare(b.date));
  return { semester, days };
}

/* ---------------- публичный API ---------------- */
/** Расписание сущности: kind = group | teacher | room */
export async function getSchedule(kind, id, { force = false } = {}) {
  const key = `${kind}:${id}`;
  const store = readStore();
  const hit = store[key];
  const fresh = hit && Date.now() - hit.t < CACHE_TTL_MS;

  if (hit && fresh && !force) return { ...hit.d, cached: true, fetchedAt: hit.t };

  try {
    const html = await fetchRaw(kind, id);
    const data = parseSchedule(html);
    if (!data.days.length) throw new Error('empty');
    store[key] = { t: Date.now(), d: data };
    writeStore(store);
    return { ...data, cached: false, fetchedAt: Date.now() };
  } catch (e) {
    if (hit) return { ...hit.d, cached: true, stale: true, fetchedAt: hit.t, error: String(e) };
    throw e;
  }
}

const INDEX_KEY = 'osu.index.v1';
const INDEX_TTL = 6 * 3600 * 1000;   // справочники пересобираются раз в сутки, 6 ч — безопасно

function readIndexCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(INDEX_KEY) || 'null');
    if (!raw) return null;
    // новый формат: {data, savedAt}
    if (raw.data && Array.isArray(raw.data.groups)) return raw;
    // старый формат: сам индекс без обёртки — время берём из generated
    if (Array.isArray(raw.groups) && raw.groups.length) {
      return { data: raw, savedAt: Date.parse(raw.generated) || 0 };
    }
  } catch { /* битый кэш — считаем, что кэша нет */ }
  return null;
}

function writeIndexCache(data, savedAt) {
  try { localStorage.setItem(INDEX_KEY, JSON.stringify({ data, savedAt })); } catch { /* нет места */ }
}

async function fetchIndex() {
  // no-cache, а не force-cache: иначе браузер отдаёт вчерашний ответ из HTTP-кэша
  const res = await fetch('/data/index.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error(`index HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data.groups) || !data.groups.length) throw new Error('пустые справочники');
  writeIndexCache(data, Date.now());
  return data;
}

export async function getIndex() {
  const hit = readIndexCache();
  const age = hit ? Date.now() - (hit.savedAt || 0) : Infinity;

  if (hit && age < INDEX_TTL) {
    // свежий кэш — отдаём сразу, а свежесть проверяем в фоне (новый день наступил раньше TTL)
    fetchIndex().catch(() => {});
    return hit.data;
  }

  try {
    return await fetchIndex();
  } catch (e) {
    if (hit) return hit.data;   // сети нет — работаем на старом справочнике
    throw e;
  }
}

export function clearCache() {
  localStorage.removeItem(STORE_KEY);
  localStorage.removeItem('osu.index.v1');
}
