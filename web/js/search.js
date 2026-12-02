/* ============================================================
   search.js — поиск по группам, преподавателям, аудиториям
   Живой индекс строится из data/index.json: ~450 групп,
   ~1500 преподавателей, ~500 аудиторий. Работает офлайн.
   ============================================================ */

const norm = (s) => (s || '')
  .toLowerCase()
  .replace(/ё/g, 'е')
  .replace(/[^a-zа-я0-9]+/gi, ' ')
  .trim();

const compact = (s) => norm(s).replace(/\s+/g, '');

let INDEX = null;
let ENTRIES = [];
const SLUGS = { group: new Map(), teacher: new Map(), room: new Map(), faculty: new Map() };
const ALIASES = { group: new Map(), teacher: new Map(), room: new Map(), faculty: new Map() };
const ID2SLUG = { group: new Map(), teacher: new Map(), room: new Map(), faculty: new Map() };

/* Латиница для URL: адрес остаётся читаемым и не превращается в %D0%9F… */
const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i',
  й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
  у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '',
  э: 'e', ю: 'yu', я: 'ya',
};

/** «26ПИ(б)РКСиЦР» → «26pi-b-rksicr» — часть адреса, которую видно и можно продиктовать */
export function slugify(s) {
  return (s || '')
    .toLowerCase()
    .split('')
    .map((ch) => (ch in TRANSLIT ? TRANSLIT[ch] : ch))
    .join('')
    .replace(/[^0-9a-z]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function slugifyCyr(s) {
  return (s || '')
    .toLowerCase()
    .replace(/[^0-9a-zа-яё]+/gi, '-')
    .replace(/^-+|-+$/g, '');
}

function assignSlugs(kind, items, nameOf) {
  const counts = new Map();
  const base = items.map((it) => {
    const b = slugify(nameOf(it)) || String(it.id);
    counts.set(b, (counts.get(b) || 0) + 1);
    return b;
  });
  items.forEach((it, i) => {
    const b = base[i];
    const s = counts.get(b) > 1 ? `${b}-${it.id}` : b;
    SLUGS[kind].set(s, String(it.id));
    ID2SLUG[kind].set(String(it.id), s);
    // кириллический вариант («гришина-л-с») — чтобы ссылку можно было набрать руками
    const cyr = slugifyCyr(nameOf(it));
    if (cyr && !ALIASES[kind].has(cyr)) ALIASES[kind].set(cyr, String(it.id));
  });
}

/** id из URL: числовой id либо читаемый слаг */
export function resolveSegment(kind, segment) {
  const seg = decodeURIComponent(String(segment || '')).trim();
  const byId = (id) => {
    if (!INDEX) return null;
    const pool = kind === 'group' ? INDEX.groups
      : kind === 'teacher' ? INDEX.teachers
      : kind === 'room' ? INDEX.rooms
      : INDEX.faculties;
    return pool.some((x) => String(x.id) === String(id)) ? String(id) : null;
  };
  if (/^\d+$/.test(seg)) {
    const hit = byId(seg);
    if (hit) return hit;
  }
  const lower = seg.toLowerCase();
  if (SLUGS[kind].has(lower)) return SLUGS[kind].get(lower);
  if (ALIASES[kind].has(lower)) return ALIASES[kind].get(lower);
  const normalized = slugify(seg);
  if (SLUGS[kind].has(normalized)) return SLUGS[kind].get(normalized);
  const cyr = slugifyCyr(seg);
  if (ALIASES[kind].has(cyr)) return ALIASES[kind].get(cyr);
  return null;
}

/** Канонический слаг для id (для подмены URL). */
export function slugFor(kind, id) {
  return ID2SLUG[kind].get(String(id)) || String(id);
}

export function buildIndex(data) {
  INDEX = data;
  assignSlugs('group', data.groups, (g) => g.name);
  assignSlugs('teacher', data.teachers, (t) => t.name);
  assignSlugs('room', data.rooms, (r) => r.name);
  assignSlugs('faculty', data.faculties, (f) => f.short || f.name);
  const facName = new Map(data.faculties.map((f) => [f.id, f.name]));
  const facShort = new Map(data.faculties.map((f) => [f.id, f.short]));
  const kafName = new Map(data.kafedras.map((k) => [k.id, k.title]));

  const entries = [];

  for (const g of data.groups) {
    entries.push({
      type: 'group', id: g.id,
      title: g.name,
      sub: [facShort.get(g.facultId), g.course].filter(Boolean).join(' · '),
      extra: `${facName.get(g.facultId) || ''} ${g.course || ''}`,
      text: compact(g.name),
      href: `#/g/${ID2SLUG.group.get(String(g.id))}`,
    });
  }

  for (const t of data.teachers) {
    entries.push({
      type: 'teacher', id: t.id,
      title: t.name,
      sub: kafName.get(t.kafedraId) || '',
      extra: facShort.get(t.facultId) || '',
      text: compact(t.name),
      href: `#/t/${ID2SLUG.teacher.get(String(t.id))}`,
    });
  }

  for (const r of data.rooms) {
    entries.push({
      type: 'room', id: r.id,
      title: r.name,
      sub: `корпус ${r.korpus} · ${r.storey} этаж`,
      extra: `${r.korpus} ${r.name}`,
      text: compact(r.name),
      href: `#/r/${ID2SLUG.room.get(String(r.id))}`,
    });
  }

  ENTRIES = entries;
  return entries;
}

export function getIndexData() { return INDEX; }

function score(entry, tokens, q) {
  const t = entry.text;
  let s = 0;
  for (const tok of tokens) {
    if (!t.includes(tok)) {
      // допускаем «разрыв»: ищем как подпоследовательность
      let i = 0;
      for (const ch of t) if (ch === tok[i]) i++;
      if (i < tok.length) return -1;
      s += 8;
    } else if (t.startsWith(tok)) s += 34;
    else s += 18;
  }
  if (t === q) s += 60;
  else if (t.startsWith(q)) s += 28;
  // короче название — релевантнее (группа «26ПИ» важнее длинного ФИО)
  s += Math.max(0, 22 - Math.abs(t.length - q.length) * 0.6);
  if (entry.type === 'group') s += 6;
  return s;
}

/**
 * @param {string} query
 * @param {{limit?:number, types?:string[]}} opts
 */
export function search(query, { limit = 10, types } = {}) {
  const tokens = norm(query).split(' ').filter(Boolean);
  if (!tokens.length || !ENTRIES.length) return [];
  const q = compact(query);
  const pool = types ? ENTRIES.filter((e) => types.includes(e.type)) : ENTRIES;

  const scored = [];
  for (const e of pool) {
    const s = score(e, tokens, q);
    if (s > 0) scored.push([s, e]);
  }
  scored.sort((a, b) => b[0] - a[0]);
  return scored.slice(0, limit).map(([, e]) => e);
}

/** Подсказка «корпус → адрес» по номеру аудитории или корпуса. */
export function resolveRoom(index, roomId) {
  const room = index.rooms.find((r) => r.id === String(roomId));
  if (!room) return null;
  const building = index.buildings.find((b) => b.no === room.korpus) || null;
  return { room, building };
}

export function roomNameToId(index, name) {
  const n = compact(name);
  const hit = index.rooms.find((r) => compact(r.name) === n);
  return hit ? hit.id : null;
}
