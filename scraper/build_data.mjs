#!/usr/bin/env node
/**
 * Сбор справочников ОГУ для PWA — версия на Node (без Python и без зависимостей).
 *
 * Собирает статические JSON-справочники (группы, преподаватели, аудитории,
 * корпуса, контакты деканатов, профили преподавателей) с сайта www.osu.ru.
 *
 * Кодировка страниц — KOI8-R. Декодируем через TextDecoder('koi8-r'),
 * кодируем форму поиска обратной таблицей, полученной из того же декодера.
 *
 * Запуск:  node scraper/build_data.mjs [--out web/data]
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BASE = 'http://www.osu.ru';
const SCHED = BASE + '/pages/schedule/';
const AJAX = BASE + '/pages/schedule/index.php';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122 Safari/537.36';
const SLEEP = 250;
const POTOKS = [2026, 2025, 2024, 2023, 2022, 2021];
const POTOK_LABEL = { 2026: '1 курс', 2025: '2 курс', 2024: '3 курс', 2023: '4 курс', 2022: '5 курс', 2021: '6 курс' };
const CACHE = join(HERE, '.cache');

/* ------------------------------------------------------------ KOI8-R */
const dec = new TextDecoder('koi8-r');
const KOI8R_ENC = (() => {
  const map = new Map();
  for (let b = 0x80; b <= 0xff; b++) {
    const ch = dec.decode(Uint8Array.of(b));
    if (ch && ch !== '\ufffd' && !map.has(ch)) map.set(ch, b);
  }
  return map;
})();

/** строка → percent-encoded байты KOI8-R (как отправляет браузер с KOI8-R страницы) */
function koi8rUrlEncode(str) {
  const out = [];
  for (const ch of str) {
    const code = ch.codePointAt(0);
    if (code < 0x80) {
      out.push(encodeURIComponent(ch));
    } else {
      const b = KOI8R_ENC.get(ch);
      out.push(b !== undefined ? '%' + b.toString(16).toUpperCase().padStart(2, '0')
        : encodeURIComponent(ch));
    }
  }
  return out.join('');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------ fetching */
async function request(url, { body, ajax = false } = {}) {
  const headers = { 'User-Agent': UA, 'Accept-Language': 'ru' };
  if (ajax) headers['X-Requested-With'] = 'XMLHttpRequest';
  if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  const res = await fetch(url, { method: body ? 'POST' : 'GET', headers, body });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  return dec.decode(buf);
}

async function get(url, opts, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await request(url, opts);
    } catch (e) {
      last = e;
      await sleep(1500 * (i + 1));
    }
  }
  throw new Error(`GET ${url} failed: ${last}`);
}

/** дисковый кэш сырых ответов: пересборка не дёргает сайт заново */
async function cached(key, producer) {
  mkdirSync(CACHE, { recursive: true });
  const file = join(CACHE, createHash('sha1').update(key).digest('hex') + '.html');
  if (existsSync(file)) return readFileSync(file, 'utf8');
  const text = await producer();
  writeFileSync(file, text);
  await sleep(SLEEP);
  return text;
}

async function ajax(who, requestName, params = {}) {
  const form = { who: String(who), what: '1', request: requestName };
  for (const [k, v] of Object.entries(params)) form[k] = String(v);
  const body = Object.entries(form).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  const key = `ajax_${who}_${requestName}_` + Object.keys(params).sort()
    .map((k) => `${k}-${params[k]}`).join('_');
  return cached(key, () => get(AJAX, { body, ajax: true }));
}

/* ------------------------------------------------------------ parsing */
const LIST_RE = /\{\s*'id'\s*:\s*'([^']*)'\s*,\s*'name'\s*:\s*'([^']*)'(?:\s*,\s*'title'\s*:\s*'([^']*)')?\s*,\s*'params'\s*:\s*'([^']*)'/g;
const LIST_RE2 = /\{\s*'id'\s*:\s*'([^']*)'\s*,\s*'title'\s*:\s*'([^']*)'\s*,\s*'name'\s*:\s*'([^']*)'/g;

function parseList(text) {
  const out = [];
  for (const m of text.matchAll(LIST_RE)) {
    out.push({ id: m[1], name: m[2], title: m[3] || m[2], params: m[4] });
  }
  if (!out.length) {
    for (const m of text.matchAll(LIST_RE2)) {
      out.push({ id: m[1], title: m[2], name: m[3], params: '' });
    }
  }
  return out;
}

const unescapeJs = (s) => s.replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\s+/g, ' ').trim();

function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&laquo;/g, '«').replace(/&raquo;/g, '»')
    .replace(/&ndash;/g, '–').replace(/&mdash;/g, '—')
    .replace(/&amp;/g, '&');
}

function textOf(html) {
  return decodeEntities(html)
    .replace(/<br\s*\/?>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function collectFaculties(html) {
  const start = html.indexOf('id="facult"');
  const block = html.slice(start, html.indexOf('</select>', start));
  const out = [];
  const re = /<option[^>]*value='(\d+)'[^>]*title='([^']*)'[^>]*>([^<]*)<\/option>/g;
  for (const m of block.matchAll(re)) {
    out.push({ id: m[1], name: unescapeJs(m[2]), short: unescapeJs(m[3]) });
  }
  return out;
}

async function collectGroups(faculties) {
  const groups = new Map();
  for (const f of faculties) {
    for (const potok of POTOKS) {
      const text = await ajax(1, 'group', { filial: 1, facult: f.id, potok });
      for (const item of parseList(text)) {
        const name = unescapeJs(item.name);
        if (!/\d/.test(name) || groups.has(item.id)) continue;
        groups.set(item.id, {
          id: item.id, name, facultId: f.id, potok, course: POTOK_LABEL[potok] || '',
        });
      }
    }
  }
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return [...groups.values()].sort((a, b) => cmp(a.facultId, b.facultId) || cmp(a.name, b.name));
}

async function collectTeachers(faculties) {
  const kafedras = new Map();
  const teachers = new Map();
  for (const f of faculties) {
    const text = await ajax(2, 'kafedra', { filial: 1, facult: f.id });
    const klist = parseList(text);
    for (const k of klist) {
      if (!kafedras.has(k.id)) {
        kafedras.set(k.id, { id: k.id, name: unescapeJs(k.name), title: unescapeJs(k.title), facultId: f.id });
      }
    }
    for (const k of klist) {
      const ttext = await ajax(2, 'prep', { filial: 1, facult: f.id, kafedra: k.id });
      for (const t of parseList(ttext)) {
        if (teachers.has(t.id)) continue;
        teachers.set(t.id, { id: t.id, name: unescapeJs(t.name), kafedraId: k.id, facultId: f.id });
      }
    }
  }
  return [[...kafedras.values()], [...teachers.values()]];
}

async function collectRooms() {
  const who3 = await cached('who3', () => get(SCHED + '?who=3'));
  const start = who3.indexOf('id="korpus"');
  let block = who3.slice(start);
  const end = block.indexOf('</select>');
  if (end > 0) block = block.slice(0, end);
  const korpuses = [...block.matchAll(/<option[^>]*value='(\d+)'[^>]*title='([^']*)'/g)]
    .map((m) => [m[1], m[2]]);

  const rooms = new Map();
  for (const [kno] of korpuses) {
    const stext = await ajax(3, 'storey', { filial: 1, korpus: kno });
    for (const st of parseList(stext)) {
      const atext = await ajax(3, 'aud', { filial: 1, korpus: kno, storey: st.id });
      for (const a of parseList(atext)) {
        if (!a.id || rooms.has(a.id)) continue;
        rooms.set(a.id, {
          id: a.id, name: unescapeJs(a.name),
          korpus: Number(kno), storey: /^\d+$/.test(st.id) ? Number(st.id) : 0,
        });
      }
    }
  }
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return [...rooms.values()].sort((a, b) => (a.korpus - b.korpus) || cmp(a.name, b.name));
}

async function collectBuildings() {
  const html = await cached('campus', () => get('http://abiturient.osu.ru/campus'));
  const clean = (s) => decodeEntities(s)
    .replace(/<br\s*\/?>/g, ', ')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '');

  const out = [];
  for (const m of html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
    const row = m[1];
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1]);
    if (cells.length < 3) continue;
    const no = textOf(cells[0]);
    if (!/^\d+$/.test(no)) continue;
    const facs = [...cells[1].matchAll(/<a[^>]*>([\s\S]*?)<\/a>/g)]
      .map((a) => textOf(a[1])).filter(Boolean);
    out.push({
      no: Number(no), faculties: facs,
      address: clean(cells[2]) || 'пр. Победы, 13',
      transport: cells[3] ? clean(cells[3]) : '',
    });
  }
  return out;
}

async function collectFacultyInfo(faculties) {
  const info = {};
  for (const f of faculties) {
    let html;
    try {
      html = await cached(`facult_${f.id}`, () => get(`${BASE}/doc/636/facult/${f.id}`));
    } catch { continue; }

    const titles = [...html.matchAll(/<div class="block_title"><h3>([^<]{1,60})<\/h3><\/div>/g)]
      .map((m) => ({ start: m.index, end: m.index + m[0].length, label: m[1].trim() }));
    const blocks = {};
    titles.forEach((t, i) => {
      const end = i + 1 < titles.length ? titles[i + 1].start : Math.min(html.length, t.end + 3000);
      const bodySeg = html.slice(t.end, end);
      if (!(t.label in blocks) || bodySeg.length > blocks[t.label].length) blocks[t.label] = bodySeg;
    });

    let headRole = '';
    let head = '';
    for (const role of ['Директор', 'Декан', 'Руководитель']) {
      if (!(role in blocks)) continue;
      headRole = role;
      for (const p of blocks[role].matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)) {
        const cand = textOf(p[1]);
        if (/^[А-ЯЁ][а-яё-]+(\s+[А-ЯЁ][а-яё-]+){2,3}$/.test(cand)) head = cand;
      }
      break;
    }
    const paras = (label) => [...(blocks[label] || '').matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)]
      .map((p) => textOf(p[1])).filter(Boolean);

    let phones = paras('Телефоны');
    if (!phones.length && blocks['Телефоны']) phones = [textOf(blocks['Телефоны'])];
    const emailBlock = blocks['E-mail'] || '';
    let email = '';
    const joined = [...emailBlock.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1]).join('');
    const em = (joined.match(/[\w.+-]+@[\w.-]+\.[a-zа-я]{2,}/i) || emailBlock.match(/mailto:([^"'?>]+)/) || [])[0];
    if (em) email = em.replace(/^mailto:/, '');

    info[f.id] = {
      head, headRole, rooms: paras('Аудитории').join('; '),
      phones: phones.join(', '), email,
      url: `${BASE}/doc/636/facult/${f.id}`,
    };
  }
  return info;
}

/* -------------------------------------------------- профили преподавателей */
const SITE_PREP_RE = /<a class="s" href="\/doc\/1041\/kaf\/(\d+)\/prep\/(\d+)">([^<]+)<\/a>\s*,\s*([\s\S]*?)<a class="s" href="\/doc\/635\/kafedra\/\d+">\s*(?:кафедры\s*)?([^<]*)<\/a>/g;

const normName = (s) => (s || '').toLowerCase().replace(/ё/g, 'е')
  .replace(/[^0-9a-zа-я\s-]+/g, ' ').replace(/\s+/g, ' ').trim();

async function siteSearch(family) {
  const body = `doc=1034&v_ps=prepod&family=${koi8rUrlEncode(family)}&name=&otch=`;
  const key = 'sitesearch_' + family.toLowerCase().replace(/[^0-9a-zа-я]/g, '');
  return cached(key, () => get(BASE + '/doc/1034', { body }));
}

async function collectTeacherPages(teachers, kafedras) {
  const kafTitle = new Map(kafedras.map((k) => [k.id, normName(k.title)]));
  const byFamily = new Map();
  for (const t of teachers) {
    const family = t.name.split(' ')[0];
    if (!family) continue;
    if (!byFamily.has(family)) byFamily.set(family, []);
    byFamily.get(family).push(t);
  }

  const result = {};
  for (const [family, group] of byFamily) {
    let html;
    try {
      html = await siteSearch(family);
    } catch { continue; }
    const rows = [...html.matchAll(SITE_PREP_RE)].map((m) => ({
      siteId: m[2],
      full: textOf(m[3]),
      position: textOf(m[4]).replace(/^[\s,]+|[\s,]+$/g, ''),
      kafedra: textOf(m[5]).trim(),
      url: `${BASE}/doc/1041/kaf/${m[1]}/prep/${m[2]}`,
    }));
    if (!rows.length) continue;

    const famNorm = normName(family);
    for (const t of group) {
      const initials = t.name.replace(/\./g, '').split(/\s+/).slice(1, 3).map((p) => p[0].toLowerCase());
      let best = null;
      let bestScore = -1;
      for (const r of rows) {
        const rf = r.full.split(/\s+/);
        if (!rf.length || normName(rf[0]) !== famNorm) continue;
        const haveInit = rf.slice(1, 3).map((p) => p[0].toLowerCase());
        let score = 0;
        if (initials.length && haveInit.slice(0, initials.length).join('') === initials.join('')) score += 3;
        else if (initials.length && haveInit[0] === initials[0]) score += 1;
        else continue;
        const kt = kafTitle.get(t.kafedraId) || '';
        const rk = normName(r.kafedra);
        if (kt && rk && kt.includes(rk)) score += 2;
        else if (kt && rk && kt.split(' ').pop() && rk.includes(kt.split(' ').pop())) score += 1;
        if (score > bestScore) { best = r; bestScore = score; }
      }
      if (best && bestScore >= 3) {
        result[t.id] = { url: best.url, fullName: best.full, position: best.position };
      }
    }
  }
  return result;
}

/* ------------------------------------------------------------ main */
function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function main() {
  const outDir = arg('--out', 'web/data');
  const log = (s) => console.log(s);

  log('→ факультеты');
  const indexHtml = await cached('index', () => get(SCHED));
  const faculties = collectFaculties(indexHtml);
  log(`  ${faculties.length} факультетов`);

  log('→ группы');
  const groups = await collectGroups(faculties);
  log(`  ${groups.length} групп`);

  log('→ кафедры и преподаватели');
  const [kafedras, teachers] = await collectTeachers(faculties);
  log(`  ${kafedras.length} кафедр, ${teachers.length} преподавателей`);

  log('→ аудитории');
  const rooms = await collectRooms();
  log(`  ${rooms.length} аудиторий`);

  log('→ корпуса');
  const buildings = await collectBuildings();
  log(`  ${buildings.length} корпусов`);

  log('→ контакты деканатов');
  const facultyInfo = await collectFacultyInfo(faculties);
  log(`  ${Object.keys(facultyInfo).length} заполнено`);

  log('→ страницы преподавателей на osu.ru');
  const pages = await collectTeacherPages(teachers, kafedras);
  for (const t of teachers) {
    const p = pages[t.id];
    if (p) { t.siteUrl = p.url; t.fullName = p.fullName; t.position = p.position; }
  }
  log(`  ${Object.keys(pages).length} из ${teachers.length} сопоставлено`);

  const data = {
    generated: new Date().toISOString(),
    faculties, kafedras, groups, teachers, rooms, buildings, facultyInfo,
  };
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, 'index.json');
  const json = JSON.stringify(data);
  writeFileSync(file, json);
  log(`✔ ${file} — ${(Buffer.byteLength(json) / 1024).toFixed(0)} КБ`);
}

main().catch((e) => {
  console.error('Сборка не удалась:', e.message);
  process.exit(1);
});
