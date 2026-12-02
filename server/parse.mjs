/* ============================================================
   parse.mjs — разбор страницы расписания ОГУ на сервере.
   Нужен для рассылки уведомлений: клиентский парсер живёт в браузере,
   а тут тот же разбор без DOM — только регулярками.

   Страница: KOI8-R, таблица «Дата × пары», ячейки с pare_id="N".
   ============================================================ */

const WEEKDAYS = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

const KIND = [
  [/^зач/i, 'зачёт'],
  [/^экз/i, 'экзамен'],
  [/консульт/i, 'консультация'],
  [/лекцион/i, 'лекция'],
  [/лаборатор/i, 'лабораторная'],
  [/практическ/i, 'практика'],
];

function kindOf(raw) {
  for (const [re, label] of KIND) if (re.test(raw)) return label;
  return raw || '';
}

/** @returns {{days: Map<string, Array<{pare:number,name:string,kind:string,room:string,teacher:string}>>, times: Map<number,string>}} */
export function parseScheduleHtml(html) {
  const days = new Map();
  const times = new Map();

  // время пар из заголовка таблицы
  for (const m of html.matchAll(/<th[^>]*class='timezao'>(\d) пара<br\/>(\d{2}:\d{2})-(\d{2}:\d{2})<\/th>/g)) {
    times.set(Number(m[1]), `${m[2]}–${m[3]}`);
  }

  // границы дней: ячейка с датой
  const marks = [...html.matchAll(/(\d{2})\.(\d{2})\.(\d{4})<br\/>\(([^)]+)\)<\/td>/g)];
  for (let i = 0; i < marks.length; i++) {
    const m = marks[i];
    const iso = `${m[3]}-${m[2]}-${m[1]}`;
    const start = m.index + m[0].length;
    const end = i + 1 < marks.length ? marks[i + 1].index : html.length;
    const block = html.slice(start, end);

    const items = [];
    for (const cell of block.matchAll(/<td[^>]*pare_id="(\d)"[^>]*>([\s\S]*?)<\/td>/g)) {
      const pare = Number(cell[1]);
      const body = cell[2];
      const dis = body.match(/<span class='dis' title='([^']*)'/);
      const aud = body.match(/<span class='aud'[^>]*>([^<]*)</);
      const prep = body.match(/<span class='p'[^>]*>([^<]*)</);
      if (!dis) continue;
      const full = dis[1];
      const kindRaw = (full.match(/\(([^)]+)\)\s*$/) || [])[1] || '';
      const name = full.replace(/\s*\([^)]*\)\s*$/, '').trim() || full;
      items.push({
        pare,
        name,
        kind: kindOf(kindRaw),
        room: aud ? aud[1].replace(/&#8470;/g, '№').trim() : '',
        teacher: prep ? prep[1].trim() : '',
      });
    }
    if (items.length) {
      items.sort((a, b) => a.pare - b.pare);
      days.set(iso, items);
    }
  }
  return { days, times };
}

/** ISO-дата «завтра» по часовому поясу подписки */
export function isoInTz(date, tz) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date).reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {});
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** «HH:MM» по часовому поясу */
export function hhmmInTz(date, tz) {
  const parts = new Intl.DateTimeFormat('ru-RU', {
    timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(date).reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {});
  return `${parts.hour}:${parts.minute}`;
}

export function addDaysIso(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}

export function humanDay(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return `${WEEKDAYS[dt.getUTCDay()]}, ${d} ${MONTHS[m - 1]}`;
}

/** Текст уведомления: заголовок + строки занятий */
export function buildMessage(iso, times, pairs, groupNames) {
  const head = `Завтра, ${humanDay(iso)}${groupNames.length ? ` · ${groupNames.join(', ')}` : ''}`;
  if (!pairs.length) {
    return { title: head, body: 'Занятий нет', empty: true };
  }
  const lines = pairs.slice(0, 8).map((p) => {
    const time = (times.get(p.pare) || '').split('–')[0];
    const bits = [time, p.name, p.kind].filter(Boolean).join(' · ');
    return `${p.room ? `${p.room} — ` : ''}${bits}`;
  });
  if (pairs.length > 8) lines.push(`и ещё ${pairs.length - 8}…`);
  return { title: head, body: lines.join('\n'), empty: false };
}
