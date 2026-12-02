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

export function buildIndex(data) {
  INDEX = data;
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
      href: `#/g/${g.id}`,
    });
  }

  for (const t of data.teachers) {
    entries.push({
      type: 'teacher', id: t.id,
      title: t.name,
      sub: kafName.get(t.kafedraId) || '',
      extra: facShort.get(t.facultId) || '',
      text: compact(t.name),
      href: `#/t/${t.id}`,
    });
  }

  for (const r of data.rooms) {
    entries.push({
      type: 'room', id: r.id,
      title: r.name,
      sub: `корпус ${r.korpus} · ${r.storey} этаж`,
      extra: `${r.korpus} ${r.name}`,
      text: compact(r.name),
      href: `#/r/${r.id}`,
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
