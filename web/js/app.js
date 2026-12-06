/* ============================================================
   app.js — маршрутизация и экраны
   Маршруты: #/  #/g/:id  #/t/:id  #/r/:id  #/f/:id  #/b/:no
   ============================================================ */
import { getSchedule, getIndex, clearCache } from './osu.js';
import { buildIndex, search, resolveSegment, slugFor } from './search.js';

const $ = (s) => document.querySelector(s);
const view = $('#view');
const tabbar = $('#tabbar');
const toastEl = $('#toast');

const WEEKDAYS = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const WEEKDAYS_SHORT = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const MONTHS_NOM = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь',
  'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const KIND_LABEL = {
  l: 'лекция', pr: 'практика', lb: 'лабораторная',
  exam: 'экзамен', credit: 'зачёт', other: '',
};

let BUILD = null;        // { commit, branch, date } из /build.json
let mirSvg = '';         // кэш инлайн-знака «Сделано в России»

/* ------------------------------------------------------------ уведомления */
const PUSH_TIMES = ['18:00', '19:00', '20:00', '21:00'];
const pushInfo = {
  supported: typeof Notification !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window,
  sub: null,
  time: localStorage.getItem('osu.pushTime') || '19:00',
  busy: false,
  error: '',
};

function urlBase64ToUint8Array(base64) {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

async function loadPushInfo() {
  if (!pushInfo.supported) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    pushInfo.sub = sub || null;
    if (sub) {
      const r = await fetch(`/api/push/status?endpoint=${encodeURIComponent(sub.endpoint)}`);
      const j = await r.json();
      if (j.subscribed) {
        pushInfo.time = j.time || pushInfo.time;
        localStorage.setItem('osu.pushTime', pushInfo.time);
      }
    }
  } catch (e) {
    pushInfo.error = String(e.message || e);
  }
}

async function enablePush(time) {
  if (!pushInfo.supported) throw new Error('Браузер не поддерживает push');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Разрешение на уведомления не выдано');
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const { key } = await (await fetch('/api/push/vapid')).json();
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(key),
    });
  }
  const r = await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      subscription: sub.toJSON(),
      groups: favList().map((f) => String(f.id)),
      time,
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Yekaterinburg',
      notifyEmpty: false,
      homework: hwList(),
    }),
  });
  const j = await r.json();
  if (!r.ok || !j.ok) throw new Error(j.error || 'сервер не принял подписку');
  pushInfo.sub = sub;
  pushInfo.time = time;
  localStorage.setItem('osu.pushTime', time);
}

async function disablePush() {
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  if (sub) {
    await fetch('/api/push/unsubscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
  pushInfo.sub = null;
}
let buildChecked = null; // результат проверки обновления

const state = {
  index: null,
  route: { name: 'search' },
  tab: 'today',
  weekOffset: 0,
  dayOffset: 0,         // сдвиг дня в режиме «Сегодня» (можно уходить в прошлое и будущее)
  termPast: false,      // показывать в семестре прошедшие дни
  cleanup: null,        // снятие обработчиков предыдущего экрана
  data: null,          // расписание текущей сущности
  loading: false,
};

/* ---------------------------------------------------------------- утилиты */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const PREFIX = { group: 'g', teacher: 't', room: 'r', faculty: 'f' };
/** Человекочитаемая ссылка: #/g/26пи-б-рксицр, #/t/гришина-л-с, #/r/3-306 */
const link = (kind, id) => `/${PREFIX[kind]}/${encodeURI(slugFor(kind, id))}`;

function ymd(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function parseYmd(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function today() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}
function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}
function fmtDay(dateStr, { withWeekday = true } = {}) {
  const d = parseYmd(dateStr);
  const base = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return withWeekday ? `${WEEKDAYS[d.getDay()]}, ${base}` : base;
}
function relLabel(dateStr) {
  const t = ymd(today());
  if (dateStr === t) return 'сегодня';
  if (dateStr === ymd(addDays(today(), 1))) return 'завтра';
  if (dateStr === ymd(addDays(today(), -1))) return 'вчера';
  return '';
}
function mondayOf(d) {
  const x = new Date(d);
  const wd = (x.getDay() + 6) % 7;          // пн=0
  x.setDate(x.getDate() - wd);
  return x;
}

/* ---------------------------------------------------------------- избранное
   Список групп (сколько угодно). Первая в списке — «основная»:
   её открывает кнопка в нижнем меню. */
const FAV_KEY = 'osu.favorites';

function favList() {
  try {
    const raw = JSON.parse(localStorage.getItem(FAV_KEY) || '[]');
    if (Array.isArray(raw)) return raw.filter((f) => f && f.id);
  } catch { /* битые данные — начинаем с пустого */ }
  return [];
}

function favSave(list) {
  localStorage.setItem(FAV_KEY, JSON.stringify(list));
  if (list.length) localStorage.setItem('osu.pinnedGroup', String(list[0].id));
  else localStorage.removeItem('osu.pinnedGroup');
}

function favHas(id) {
  return favList().some((f) => String(f.id) === String(id));
}

function favToggle(id, name) {
  const list = favList();
  const i = list.findIndex((f) => String(f.id) === String(id));
  if (i >= 0) list.splice(i, 1);
  else list.push({ id: String(id), name: name || '' });
  favSave(list);
  return i < 0;
}

/** старый формат хранил одну группу — переносим её в избранное */
function favMigrate() {
  if (localStorage.getItem(FAV_KEY)) return;
  const legacy = localStorage.getItem('osu.pinnedGroup');
  if (legacy) favSave([{ id: legacy, name: '' }]);
}

let toastTimer;
function toast(text) {
  toastEl.textContent = text;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2200);
}

const ICON = {
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  group: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5"/><circle cx="17" cy="9" r="2.4"/><path d="M15.5 15.2c2.8.3 4.8 2.2 4.8 4.8"/></svg>',
  teacher: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 5h16"/><rect x="5" y="5" width="14" height="11" rx="2"/><path d="M9 20h6m-3-4v4"/></svg>',
  room: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 20V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v14"/><path d="M16 10h3a1 1 0 0 1 1 1v9"/><path d="M3 20h18"/><circle cx="12.5" cy="12" r=".9" fill="currentColor"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 21s7-5.6 7-11a7 7 0 1 0-14 0c0 5.4 7 11 7 11Z"/><circle cx="12" cy="10" r="2.6"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 4h3l2 5-2.5 1.5a12 12 0 0 0 6 6L15 14l5 2v3a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 3 6.2 2 2 0 0 1 5 4Z"/></svg>',
  mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/></svg>',
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 11 12 4l8 7v8a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19v-8Z"/><path d="M9.5 20v-6h5v6"/></svg>',
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="8" r="3.4"/><path d="M5 20c0-3.6 3.1-6 7-6s7 2.4 7 6"/></svg>',
  bus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="4" y="4" width="16" height="13" rx="3"/><path d="M4 11h16M8 17v2m8-2v2"/><circle cx="8.5" cy="14" r=".8" fill="currentColor"/><circle cx="15.5" cy="14" r=".8" fill="currentColor"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8.2v.4"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 16V4m0 0L8 8m4-4 4 4"/><path d="M5 14v4.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V14"/></svg>',
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 3v2m0 14v2M5.6 5.6 7 7m10 10 1.4 1.4M3 12h2m14 0h2M5.6 18.4 7 17m10-10 1.4-1.4"/></svg>',
  external: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M14 5h5v5"/><path d="M19 5l-7.5 7.5"/><path d="M18 14v4.5A1.5 1.5 0 0 1 16.5 20h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="m5 12.5 4.5 4.5L19 7"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/></svg>',
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M5 5.5A2.5 2.5 0 0 1 7.5 3H19v15H7.5A2.5 2.5 0 0 0 5 20.5V5.5Z"/><path d="M5 20.5A2.5 2.5 0 0 1 7.5 18H19v3H7.5A2.5 2.5 0 0 1 5 20.5Z"/></svg>',
  calendarEmpty: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M8 3v4m8-4v4M3 11h18M9 16h6"/></svg>',
};

/* ---------------------------------------------------------------- навигация
   Адреса без решётки: /g/26pi-b-rksicr, /t/grishina-l-s, /r/3-306, /settings.
   Переходы внутри приложения — pushState + наш роутер, без перезагрузки. */
function navigate(path, { replace = false } = {}) {
  // старые ссылки вида «#/g/слаг»: pushState с хешем оставил бы pathname = «/»
  // и экран не менялся бы — ровно так ломался выбор группы из подсказок
  if (path.startsWith('#')) path = path.slice(1) || '/';
  if (path === location.pathname + location.search) { route(); return; }
  if (replace) history.replaceState({}, '', path);
  else history.pushState({}, '', path);
  route();
}

document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
  const a = e.target.closest('a[data-link]');
  if (!a) return;
  const url = new URL(a.getAttribute('href'), location.origin);
  if (url.origin !== location.origin) return;
  e.preventDefault();
  navigate(url.pathname + url.hash);
});

/* ---------------------------------------------------------------- версия сборки */
async function loadBuild() {
  try {
    const r = await fetch('/build.json', { cache: 'no-store' });
    if (r.ok) BUILD = await r.json();
  } catch { /* без номера версии тоже работает */ }
}

function fmtBuildDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return fmtDateTime(d);
}

/* ---------------------------------------------------------------- тема */
const THEME_PREF = 'osu.theme';   // 'system' | 'light' | 'dark'

function themePref() {
  const v = localStorage.getItem(THEME_PREF);
  return v === 'light' || v === 'dark' ? v : 'system';
}

function applyTheme(pref = themePref()) {
  const dark = pref === 'dark'
    || (pref !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#080b14' : '#f5f6fa');
}

function setTheme(pref) {
  localStorage.setItem(THEME_PREF, pref);
  applyTheme(pref);
}

function initTheme() {
  applyTheme();
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (themePref() === 'system') applyTheme();
  });
  $('#themeBtn').addEventListener('click', () => {
    const dark = document.documentElement.dataset.theme === 'dark';
    setTheme(dark ? 'light' : 'dark');
  });
}

/* ---------------------------------------------------------------- шапка/навигация */
function setTabbarVisible(visible) { tabbar.hidden = !visible; }

function markTab() {
  const r = state.route;
  const active = r.name === 'search' ? 'search'
    : r.name === 'homework' ? 'hw'
    : r.name === 'buildings' ? 'buildings'
    : r.name === 'settings' ? 'settings'
    : r.name === 'entity' && r.kind === 'group' ? 'my' : '';
  for (const a of document.querySelectorAll('[data-tab]')) {
    if (a.dataset.tab === active) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

/* ---------------------------------------------------------------- экран поиска */
function screenSearch() {
  setTitle('');
  setTabbarVisible(true);
  state.route = { name: 'search' };
  markTab();
  $('#refreshBtn').hidden = true;
  state.data = null;

  const favs = favList();

  view.innerHTML = `
    <section>
      <h1 class="h1">Расписание ОГУ</h1>
      <p class="sub">Группа, преподаватель или аудитория — с подсказками. Работает офлайн.</p>

      <div class="search" id="searchBox">
        <div class="search__field">
          ${ICON.search}
          <input id="q" type="search" inputmode="search" autocomplete="off" spellcheck="false"
                 placeholder="26ПИ, Гришина, 3-306…" aria-label="Поиск">
          <button class="search__clear" id="qClear" hidden aria-label="Очистить">✕</button>
        </div>
      </div>

      ${favs.length ? `
        <div class="section-title">Мои группы</div>
        ${favs.map((f, i) => {
          const g = state.index ? state.index.groups.find((x) => x.id === String(f.id)) : null;
          return `<div class="card fav-card">
            <a href="${link('group', f.id)}" data-link style="display:flex;align-items:center;gap:12px;flex:1;min-width:0">
              <div class="entity-head__badge">${i === 0 ? ICON.pin : ICON.group}</div>
              <div style="flex:1;min-width:0">
                <div style="font-weight:700">${esc(g?.name || f.name || 'Группа')}</div>
                <div class="sub" style="margin-top:2px" data-sum="${esc(f.id)}">считаем…</div>
              </div>
            </a>
            <button class="fav-remove" data-remove="${esc(f.id)}" aria-label="Убрать из избранного">✕</button>
          </div>`;
        }).join('')}` : ''}

      <div class="chips" style="margin-top:4px">
        ${state.index ? state.index.faculties.slice(0, 6).map((f) =>
          `<button class="chip" data-fac="${f.id}">${esc(f.short)}</button>`).join('') : ''}
      </div>

      <div class="hint" style="margin-top:16px">
        ${ICON.info}
        <div>Тапните по аудитории в расписании — увидите корпус и адрес. Тапните по преподавателю — откроется его расписание.</div>
      </div>
    </section>`;

  const input = $('#q');
  const clearBtn = $('#qClear');
  let active = -1;

  const closeSuggest = () => {
    document.querySelector('.suggest')?.remove();
    active = -1;
  };

  const renderSuggest = () => {
    const q = input.value.trim();
    clearBtn.hidden = !q;
    closeSuggest();
    if (q.length < 2) return;
    const results = search(q, { limit: 12 });
    const box = document.createElement('div');
    box.className = 'suggest';
    if (!results.length) {
      box.innerHTML = `<div class="suggest__empty">Ничего не нашлось. Попробуйте «26ПИ», «Гришина» или «3-306».</div>`;
    } else {
      let lastType = null;
      const names = { group: 'Группы', teacher: 'Преподаватели', room: 'Аудитории' };
      for (const r of results) {
        if (r.type !== lastType) {
          box.insertAdjacentHTML('beforeend', `<div class="suggest__group">${names[r.type]}</div>`);
          lastType = r.type;
        }
        box.insertAdjacentHTML('beforeend', `
          <div class="suggest__item" data-href="${r.href}" role="option">
            <span class="type-dot type-dot--${r.type}"></span>
            <b>${esc(r.title)}</b>
            <small>${esc(r.sub || '')}</small>
          </div>`);
      }
    }
    input.closest('.search').appendChild(box);
    box.addEventListener('click', (e) => {
      const item = e.target.closest('.suggest__item');
      if (item) navigate(item.dataset.href);
    });
  };

  input.addEventListener('input', renderSuggest);
  input.addEventListener('focus', renderSuggest);
  clearBtn.addEventListener('click', () => { input.value = ''; renderSuggest(); input.focus(); });
  input.addEventListener('keydown', (e) => {
    const items = [...document.querySelectorAll('.suggest__item')];
    if (!items.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items.forEach((el, i) => el.setAttribute('aria-selected', String(i === active)));
      items[active].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && active >= 0) {
      navigate(items[active].dataset.href);
    } else if (e.key === 'Escape') closeSuggest();
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#searchBox')) closeSuggest();
  }, { once: true });

  view.querySelectorAll('[data-fac]').forEach((b) => b.addEventListener('click', () => {
    const fac = state.index.faculties.find((x) => x.id === b.dataset.fac);
    navigate(link('faculty', fac ? fac.id : b.dataset.fac));
  }));

  // убрать группу из избранного
  view.querySelectorAll('[data-remove]').forEach((btn) => btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const id = btn.dataset.remove;
    const rec = favList().find((f) => String(f.id) === String(id));
    favToggle(id, rec?.name);
    toast('Группа убрана из избранного');
    screenSearch();
  }));

  // сводка «что сегодня» по каждой избранной группе
  if (favs.length) {
    (async () => {
      for (const f of favs) {
        const host = view.querySelector(`[data-sum="${f.id}"]`);
        if (!host) continue;
        try {
          const data = await getSchedule('group', f.id);
          const todayIso = ymd(today());
          const day = data.days.find((d) => d.date === todayIso);
          const pairs = day?.pairs || [];
          if (pairs.length) {
            host.textContent = `Сегодня ${pairs.length} ${plural(pairs.length, 'пара', 'пары', 'пар')} · с ${pairs[0].time.split('–')[0]}`;
          } else {
            const next = data.days.find((d) => d.date > todayIso && d.pairs.length);
            host.textContent = next
              ? `Сегодня занятий нет · ближайшие ${fmtDay(next.date, { withWeekday: false })}`
              : 'Сегодня занятий нет';
          }
        } catch {
          host.textContent = 'нет данных — откройте группу';
        }
      }
    })();
  }

  // автоподсказка при открытии, если пришли с «/» после ввода
  setTimeout(() => input.focus({ preventScroll: true }), 60);
}

/* ---------------------------------------------------------------- экран сущности */
function entityHeader(kind, ent) {
  const badge = kind === 'group' ? ICON.group : kind === 'teacher' ? ICON.teacher : ICON.room;
  const isPinned = kind === 'group' && favHas(ent.id);
  const meta = [];

  if (kind === 'group') {
    const fac = state.index.faculties.find((f) => f.id === ent.facultId);
    if (fac) meta.push(`<a class="chip" href="${link('faculty', fac.id)}" data-link>${esc(fac.short || fac.name)}</a>`);
    if (ent.course) meta.push(`<span class="chip chip--ghost">${esc(ent.course)}</span>`);
    // короткая подпись: длинная «В избранное» выталкивала чипы во вторую строку
    meta.push(`<button class="chip${isPinned ? ' chip--accent' : ''}" id="pinBtn" title="${isPinned ? 'Убрать из избранного' : 'Добавить в избранное'}" aria-pressed="${isPinned}">${ICON.pin}${isPinned ? 'В избранном' : 'Избранное'}</button>`);
  }
  if (kind === 'teacher') {
    const k = state.index.kafedras.find((x) => x.id === ent.kafedraId);
    const fac = state.index.faculties.find((f) => f.id === ent.facultId);
    if (k) meta.push(`<a class="chip chip--ellipsis" href="${link('faculty', k.facultId)}" data-link title="${esc(k.title)}">${esc(k.title)}</a>`);
    if (ent.siteUrl) meta.push(`<a class="chip chip--accent" href="${esc(ent.siteUrl)}" target="_blank" rel="noopener" title="Профиль преподавателя на osu.ru">${ICON.external}Профиль</a>`);
    if (fac) meta.push(`<a class="chip" href="${link('faculty', fac.id)}" data-link>${esc(fac.short || fac.name)}</a>`);
  }
  if (kind === 'room') {
    const b = state.index.buildings.find((x) => x.no === ent.korpus);
    meta.push(`<a class="chip" href="/b/${ent.korpus}" data-link>${ICON.home}Корпус ${ent.korpus}</a>`);
    meta.push(`<span class="chip chip--ghost">${ent.storey} этаж</span>`);
    if (b) meta.push(`<span class="chip chip--ghost chip--ellipsis" title="${esc(b.address)}">${esc(b.address)}</span>`);
  }

  return `
    <div class="entity-head">
      <div class="entity-head__badge">${badge}</div>
      <div style="flex:1;min-width:0">
        <h1>${esc(ent.title)}</h1>
        <p class="sub">${esc(ent.subtitle || '')}</p>
        <div class="meta-row">${meta.join('')}</div>
      </div>
      <button class="icon-btn" id="shareBtn" title="Поделиться">${ICON.share}</button>
    </div>`;
}

/** Подпись вкладки дня: «Сегодня» → «Завтра» → «пн» — чтобы было видно, куда ушёл. */
function dayTabLabel() {
  const off = state.dayOffset || 0;
  if (!off) return 'Сегодня';
  const iso = ymd(addDays(today(), off));
  const rel = relLabel(iso);
  if (rel) return rel[0].toUpperCase() + rel.slice(1);
  return String(WEEKDAYS_SHORT[parseYmd(iso).getDay()] || '').toLowerCase();
}

/** Подпись вкладки живёт отдельно от табов: экран не перерисовывается целиком. */
function syncDayTab() {
  const b = document.querySelector('[data-t="today"]');
  if (b) b.textContent = dayTabLabel();
}

function segControl() {
  return `
    <div class="segmented" role="tablist">
      <button role="tab" data-t="today" aria-selected="${state.tab === 'today'}">${dayTabLabel()}</button>
      <button role="tab" data-t="week" aria-selected="${state.tab === 'week'}">Неделя</button>
      <button role="tab" data-t="term" aria-selected="${state.tab === 'term'}">Семестр</button>
    </div>`;
}

// «следующая пара по этому предмету» — индекс по названию дисциплины,
// строится один раз на загруженное расписание
const nextIndex = new Map();

function buildNextIndex(days) {
  nextIndex.clear();
  for (const d of days) {
    for (const p of d.pairs) {
      for (const it of p.items) {
        const key = String(it.name || '').trim().toLowerCase();
        if (!key) continue;
        if (!nextIndex.has(key)) nextIndex.set(key, []);
        nextIndex.get(key).push({ date: d.date, n: p.n, time: p.time, room: it.room?.name || '', kind: it.kind });
      }
    }
  }
  for (const list of nextIndex.values()) {
    list.sort((a, b) => (a.date === b.date ? a.n - b.n : a.date < b.date ? -1 : 1));
  }
}

function nextFor(name, date, n) {
  const list = nextIndex.get(String(name || '').trim().toLowerCase());
  if (!list) return null;
  return list.find((x) => x.date > date || (x.date === date && x.n > n)) || null;
}

const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

function fmtNextOccurrence(x) {
  const d = parseYmd(x.date);
  const dow = String(WEEKDAYS_SHORT[d.getDay()] || '').toLowerCase();
  const rel = relLabel(x.date);
  const when = rel ? `${rel}, ${dow}` : `${dow}, ${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
  const time = (x.time || '').split('–')[0];
  return [when, time, x.room].filter(Boolean).join(' · ');
}

function lessonCard(kind, item, opts = {}) {
  const { showGroup = false, showTeacher = true, showRoom = true } = opts;
  const parts = [];
  if (showRoom && item.room) parts.push(`<a class="link-pill link-pill--room" href="${link('room', item.room.id)}" data-link>${ICON.home}${esc(item.room.name)}</a>`);
  if (showTeacher && item.teacher) parts.push(`<a class="link-pill link-pill--teacher" href="${link('teacher', item.teacher.id)}" data-link>${ICON.user}${esc(item.teacher.name)}</a>`);
  if (showGroup) {
    for (const g of item.groups.slice(0, 4)) {
      parts.push(`<a class="link-pill link-pill--group" href="${link('group', g.id)}" data-link>${ICON.group}${esc(g.name)}</a>`);
    }
    if (item.groups.length > 4) parts.push(`<span class="link-pill">+${item.groups.length - 4}</span>`);
  }
  return `
    <div class="lesson lesson--${item.kind}">
      <div class="lesson__title">${esc(item.name)}</div>
      ${KIND_LABEL[item.kind] ? `<div class="lesson__kind">${KIND_LABEL[item.kind]}</div>` : ''}
      ${item.sub ? `<div class="lesson__sub">подгруппа «${esc(item.sub)}»</div>` : ''}
      ${parts.length ? `<div class="lesson__links">${parts.join('')}</div>` : ''}
    </div>`;
}

function pairsHtml(day, { showNext = true } = {}) {
  const kind = state.route.kind;
  return `
    <div class="pairs">
      ${day.pairs.map((p) => {
        // «когда в следующий раз» — по одной строке на предмет, а не на каждую подгруппу
        const seen = new Set();
        const nameCount = new Map();
        for (const it of p.items) {
          const k = String(it.name || '').trim().toLowerCase();
          nameCount.set(k, (nameCount.get(k) || 0) + 1);
        }
        const hwSeen = new Set();
        const hwLines = p.items
          .map((it) => it.name)
          .filter((nm) => {
            const k = hwNorm(nm);
            if (!k || hwSeen.has(k)) return false;
            hwSeen.add(k);
            return true;
          });
        const nextLines = showNext ? p.items
          .filter((it) => {
            const k = String(it.name || '').trim().toLowerCase();
            if (!k || seen.has(k)) return false;
            seen.add(k);
            return true;
          })
          .map((it) => ({ name: it.name, next: nextFor(it.name, day.date, p.n) }))
          // у физкультуры подгруппы сидят в разных залах: аудиторию не показываем, чтобы не соврать
          .filter((x) => x.next)
          .map((x) => ({ ...x, next: nameCount.get(String(x.name).trim().toLowerCase()) > 1
            ? { ...x.next, room: '' } : x.next })) : [];
        return `
        <div class="pair">
          <div class="pair__time">
            <span class="pair__num">${p.n} пара</span>
            <b>${esc(p.time.split('–')[0] || '')}</b>
            <span>${esc(p.time.split('–')[1] || '')}</span>
          </div>
          <div>
            ${p.items.map((it) => lessonCard(kind, it, {
              showGroup: kind !== 'group',
              showTeacher: kind !== 'teacher',
              showRoom: kind !== 'room',
            })).join('')}
            ${nextLines.map((x) => `<div class="pair__next">${ICON.clock}<span>следующая${nextLines.length > 1 ? ` «${esc(x.name)}»` : ''}: ${esc(fmtNextOccurrence(x.next))}</span></div>`).join('')}
            ${hwLines.map((x) => hwBlockHtml(day.date, p.n, x)).join('')}
          </div>
        </div>`;
      }).join('')}
    </div>`;
}

function dayBlock(day, { compact = false } = {}) {
  const rel = relLabel(day.date);
  return `
    <div class="day-label" data-date="${day.date}">
      <h2>${esc(compact ? WEEKDAYS_SHORT[parseYmd(day.date).getDay()] : fmtDay(day.date))}</h2>
      <span>${rel || ''}${rel ? ' · ' : ''}${day.pairs.length} ${plural(day.pairs.length, 'пара', 'пары', 'пар')}</span>
    </div>
    ${pairsHtml(day)}`;
}

/** Стрелки «день назад / вперёд» + возврат к сегодняшнему дню. */
function dayNavHtml(iso) {
  const off = state.dayOffset || 0;
  const rel = relLabel(iso);
  const label = rel || `${WEEKDAYS_SHORT[parseYmd(iso).getDay()]}, ${fmtDay(iso, { withWeekday: false })}`;
  return `
    <div class="day-nav">
      <button class="chip chip--ghost" id="dayPrev" aria-label="Предыдущий день">←</button>
      <span class="day-nav__label">${esc(String(label).toLowerCase())}</span>
      <button class="chip chip--ghost" id="dayNext" aria-label="Следующий день">→</button>
      ${off ? '<button class="chip chip--ghost day-nav__today" id="dayToday">к сегодня</button>' : ''}
    </div>`;
}

function emptyState(nextDay) {
  return `
    <div class="card empty">
      <div class="empty__icon">${ICON.calendarEmpty}</div>
      <b>Занятий нет</b>
      <div>Можно выдохнуть — по расписанию на этот день пар не стоит.</div>
      ${nextDay ? `<div class="sub" style="margin-top:10px">Ближайшие занятия — ${esc(fmtDay(nextDay.date))}</div>` : ''}
    </div>`;
}

function renderTabContent() {
  const host = $('#tabContent');
  if (!host) return;
  syncDayTab();
  if (state.cleanup) { state.cleanup(); state.cleanup = null; }
  const data = state.data;
  const kind = state.route.kind;

  if (!data || !data.days) {
    host.innerHTML = `<div class="skeleton"><div class="sk"></div><div class="sk"></div><div class="sk sk--sm"></div></div>`;
    return;
  }

  const days = data.days;
  const withPairs = days.filter((d) => d.pairs.length);
  const t = ymd(today());

  if (state.tab === 'today') {
    const iso = ymd(addDays(today(), state.dayOffset || 0));
    const day = days.find((d) => d.date === iso);
    const firstDate = withPairs.length ? withPairs[0].date : '';
    const lastDate = withPairs.length ? withPairs[withPairs.length - 1].date : '';
    const next = withPairs.find((d) => d.date > iso);
    const prev = [...withPairs].reverse().find((d) => d.date < iso);
    const rel = relLabel(iso);

    let body;
    if (day && day.pairs.length) {
      body = dayBlock(day);
    } else if (!withPairs.length) {
      body = emptyState(null);
    } else {
      // день без пар: говорим прямо, почему пусто, и даём кнопку к ближайшему занятому дню
      let why = 'В этот день занятий по расписанию нет.';
      if (lastDate && iso > lastDate) {
        why = `На сайте ОГУ занятия опубликованы по ${fmtDay(lastDate, { withWeekday: false })} — на этот день расписания ещё нет.`;
      } else if (firstDate && iso < firstDate) {
        why = `Расписание этого семестра начинается с ${fmtDay(firstDate, { withWeekday: false })} — раньше данных нет.`;
      }
      const jump = next || prev;
      body = `
        <div class="card empty">
          <div class="empty__icon">${ICON.calendarEmpty}</div>
          <b>${esc(rel ? `${rel} занятий нет` : 'Занятий нет')}</b>
          <div>${esc(why)}</div>
          ${jump ? `<div style="margin-top:14px"><button class="chip" id="dayJump" data-date="${jump.date}">${prev && !next ? 'Последний учебный день' : 'Ближайший учебный день'}: ${esc(fmtDay(jump.date, { withWeekday: false }))}</button></div>` : ''}
        </div>`;
    }
    host.innerHTML = dayNavHtml(iso) + body;

    $('#dayPrev')?.addEventListener('click', () => { state.dayOffset = (state.dayOffset || 0) - 1; renderTabContent(); });
    $('#dayNext')?.addEventListener('click', () => { state.dayOffset = (state.dayOffset || 0) + 1; renderTabContent(); });
    $('#dayToday')?.addEventListener('click', () => { state.dayOffset = 0; renderTabContent(); });
    $('#dayJump')?.addEventListener('click', (e) => {
      const target = new Date(`${e.currentTarget.dataset.date}T00:00:00`);
      const now = new Date(`${ymd(today())}T00:00:00`);
      state.dayOffset = Math.round((target - now) / 86400000);
      renderTabContent();
    });
    return;
  }

  if (state.tab === 'week') {
    const base = mondayOf(addDays(today(), state.weekOffset * 7));
    const week = [];
    for (let i = 0; i < 6; i++) {
      const date = ymd(addDays(base, i));
      const day = days.find((d) => d.date === date) || { date, pairs: [] };
      week.push(day);
    }
    const lastDate = withPairs.length ? withPairs[withPairs.length - 1].date : '';
    const weekHasData = week.some((d) => d.pairs.length);
    const firstDate = withPairs.length ? withPairs[0].date : '';
    if (!weekHasData && firstDate && ymd(addDays(base, 5)) < firstDate) {
      host.innerHTML = `
        <div class="card end-note">
          <div class="empty__icon">${ICON.calendarEmpty}</div>
          <b>Раньше расписания нет</b>
          <div>Расписание этого семестра начинается с ${esc(fmtDay(firstDate, { withWeekday: false }))}.</div>
          <div class="sub" style="margin-top:10px"><button class="chip" id="weekToday">Вернуться к текущей неделе</button></div>
        </div>`;
      $('#weekToday')?.addEventListener('click', () => { state.weekOffset = 0; renderTabContent(); });
      return;
    }
    if (!weekHasData && lastDate && ymd(base) > lastDate) {
      host.innerHTML = `
        <div class="card end-note">
          <div class="empty__icon">${ICON.calendarEmpty}</div>
          <b>Дальше расписания пока нет</b>
          <div>На сайте ОГУ занятия опубликованы по ${esc(fmtDay(lastDate, { withWeekday: false }))} — эта неделя уже за пределами.</div>
        </div>`;
      return;
    }
    const isCurrentWeek = state.weekOffset === 0;
    const rangeEnd = addDays(base, 5);
    const sameMonth = base.getMonth() === rangeEnd.getMonth();
    const rangeLabel = sameMonth
      ? `${base.getDate()}–${rangeEnd.getDate()} ${MONTHS[rangeEnd.getMonth()]}`
      : `${base.getDate()} ${MONTHS[base.getMonth()].slice(0, 3)} — ${rangeEnd.getDate()} ${MONTHS[rangeEnd.getMonth()].slice(0, 3)}`;
    const nav = `
      <div class="day-label">
        <h2>${rangeLabel}</h2>
        <span>
          <button class="chip chip--ghost" id="weekPrev" aria-label="Предыдущая неделя">←</button>
          ${isCurrentWeek ? '' : '<button class="chip chip--ghost" id="weekToday">текущая</button>'}
          <button class="chip chip--ghost" id="weekNext" aria-label="Следующая неделя">→</button>
        </span>
      </div>`;
    const weekKinds = [...new Set(week.flatMap((d) => d.pairs.flatMap((p) => p.items.map((x) => x.kind))))];
    const legend = weekKinds.length > 1 ? `
      <div class="kind-legend">${weekKinds.map((k) => `<span><i class="kind-dot lesson--${k}"></i>${esc(KIND_LABEL[k] || k)}</span>`).join('')}</div>` : '';
    const narrow = window.matchMedia('(max-width: 640px)').matches;
    if (narrow) {
      host.innerHTML = nav + legend + week.map((d) => (d.pairs.length ? dayBlock(d) :
        `<div class="day-label"><h2>${WEEKDAYS_SHORT[parseYmd(d.date).getDay()]}</h2><span>нет пар</span></div>`)).join('');
    } else {
      const maxPair = Math.max(1, ...week.flatMap((d) => d.pairs.map((p) => p.n)));
      const timesMap = {};
      for (const d of week) for (const p of d.pairs) if (!timesMap[p.n]) timesMap[p.n] = p.time;
      const rows = [];
      const todayStr = ymd(today());
      for (let n = 1; n <= maxPair; n++) {
        const t = (timesMap[n] || '').split('–');
        rows.push(`<div class="week-grid__time"><b>${n}</b>${t[0] ? t[0] : ''}</div>`);
        for (const d of week) {
          const p = d.pairs.find((x) => x.n === n);
          if (!p) { rows.push('<div class="week-cell week-cell--empty"></div>'); continue; }
          const it = p.items[0];
          const uniq = [...new Set(p.items.map((x) => x.name))];
          const multi = p.items.length > 1;
          const title = uniq.length === 1 ? uniq[0] : uniq.join(' / ');
          const sub = [it.room?.name, kind === 'group' ? it.teacher?.name.split(' ')[0] : null]
            .filter(Boolean).join(' · ');
          const kinds = [...new Set(p.items.map((x) => x.kind))];
          const dots = kinds.length > 1
            ? `<span class="week-cell__kinds">${kinds.map((k) => `<i class="kind-dot lesson--${k}" title="${esc(KIND_LABEL[k] || '')}"></i>`).join('')}</span>`
            : `<i class="kind-dot lesson--${kinds[0]}" title="${esc(KIND_LABEL[kinds[0]] || '')}"></i>`;
          rows.push(`<div class="week-cell${d.date === todayStr ? ' week-cell--today' : ''}" data-date="${d.date}">
              <b>${dots}${esc(title)}</b>
              <span>${esc(sub)}${multi ? ' · по подгр.' : ''}</span>
            </div>`);
        }
      }
      host.innerHTML = nav + legend + `<div class="week-grid">
          <div></div>${week.map((d) => `<div class="week-grid__head${d.date === todayStr ? ' week-grid__head--today' : ''}">${WEEKDAYS_SHORT[parseYmd(d.date).getDay()]}<br><span style="font-weight:500">${parseYmd(d.date).getDate()}</span></div>`).join('')}
          ${rows.join('')}
        </div>`;
    }
    $('#weekPrev')?.addEventListener('click', () => { state.weekOffset--; renderTabContent(); });
    $('#weekNext')?.addEventListener('click', () => { state.weekOffset++; renderTabContent(); });
    $('#weekToday')?.addEventListener('click', () => { state.weekOffset = 0; renderTabContent(); });
    return;
  }

  // семестр: месяцы + навигация по ним, прошедшие дни по умолчанию скрыты
  if (!withPairs.length) { host.innerHTML = emptyState(null); return; }

  const todayIso = ymd(today());
  const upcoming = withPairs.filter((d) => d.date >= todayIso);
  const shown = state.termPast ? withPairs : (upcoming.length ? upcoming : withPairs);
  const hiddenCount = withPairs.length - shown.length;

  const months = [];
  for (const d of shown) {
    const key = d.date.slice(0, 7);
    if (!months.length || months[months.length - 1].key !== key) {
      const md = parseYmd(d.date);
      months.push({ key, label: `${MONTHS_NOM[md.getMonth()]} ${md.getFullYear()}`, days: [] });
    }
    months[months.length - 1].days.push(d);
  }

  if (!months.length) { host.innerHTML = emptyState(null); return; }

  const lastDay = withPairs[withPairs.length - 1];
  const endNote = `
    <div class="card end-note">
      <div class="empty__icon">${ICON.calendarEmpty}</div>
      <b>Дальше расписания пока нет</b>
      <div>На сайте ОГУ занятия опубликованы по ${esc(fmtDay(lastDay.date, { withWeekday: false }))}.</div>
      <div class="sub" style="margin-top:6px">Когда появится продолжение — подтянется само, обновлять ничего не нужно.</div>
    </div>`;

  const bar = months.length > 1 ? `
    <div class="monthbar" id="monthbar">
      ${months.map((m) => `<button class="month-chip" data-month="${m.key}">${esc(m.label.split(' ')[0])}</button>`).join('')}
      ${todayIso ? '<button class="month-chip month-chip--today" data-month="today">сегодня</button>' : ''}
    </div>` : '';

  const todaysIso = ymd(today());
  const dayRow = (d, i) => {
    const rel = relLabel(d.date);
    const names = [...new Set(d.pairs.flatMap((p) => p.items.map((x) => x.name)))];
    const dayKinds = [...new Set(d.pairs.flatMap((p) => p.items.map((x) => x.kind)))];
    const short = names.slice(0, 2).join(', ') + (names.length > 2 ? ` +${names.length - 2}` : '');
    const first = d.pairs[0]?.time.split('–')[0] || '';
    const last = d.pairs[d.pairs.length - 1]?.time.split('–')[1] || '';
    return `
      <details class="term-day${d.date === todaysIso ? ' term-day--today' : (d.date < todaysIso ? ' term-day--past' : '')}" data-di="${i}">
        <summary>
          <span class="term-day__date">${esc(WEEKDAYS_SHORT[parseYmd(d.date).getDay()])}, ${esc(fmtDay(d.date, { withWeekday: false }))}${rel ? ` <em>${esc(rel)}</em>` : ''}</span>
          <span class="term-day__meta">${d.pairs.length} ${plural(d.pairs.length, 'пара', 'пары', 'пар')} · ${first}–${last}</span>
          <span class="term-day__list"><span class="kind-dots">${dayKinds.map((k) => `<i class="kind-dot lesson--${k}" title="${esc(KIND_LABEL[k] || '')}"></i>`).join('')}</span>${esc(short)}</span>
        </summary>
        <div class="term-day__body"></div>
      </details>`;
  };

  let dayIndex = -1;
  const body = months.map((m) => `
    <div class="month-head" id="m-${m.key}" data-month="${m.key}">${esc(m.label)}</div>
    ${m.days.map((d) => { dayIndex++; return dayRow(d, dayIndex); }).join('')}`).join('');

  const toggle = `
    <div class="chips" style="margin:2px 0 12px">
      <button class="chip${state.termPast ? ' chip--accent' : ''}" id="pastToggle">
        ${state.termPast ? 'Скрыть прошедшие' : `Показать прошедшие${hiddenCount ? ` (${hiddenCount})` : ''}`}
      </button>
    </div>`;

  host.innerHTML = bar + toggle + body + endNote;

  // содержимое дня собирается при раскрытии — список остаётся лёгким
  for (const el of host.querySelectorAll('.term-day')) {
    el.addEventListener('toggle', () => {
      if (!el.open) return;
      const bodyEl = el.querySelector('.term-day__body');
      if (bodyEl.dataset.done) return;
      bodyEl.innerHTML = pairsHtml(shown[Number(el.dataset.di)]);
      bodyEl.dataset.done = '1';
    });
  }

  $('#pastToggle')?.addEventListener('click', () => {
    state.termPast = !state.termPast;
    renderTabContent();
  });

  if (!bar) return;

  const chips = [...host.querySelectorAll('.month-chip')];
  const heads = [...host.querySelectorAll('.month-head')];
  const barEl = $('#monthbar');
  const offset = () => (window.matchMedia('(min-width: 1024px)').matches ? 158 : 150);

  const setActive = (key) => {
    for (const c of chips) c.setAttribute('aria-current', String(c.dataset.month === key));
    const active = chips.find((c) => c.dataset.month === key);
    if (active && barEl) {
      const r = active.getBoundingClientRect();
      const br = barEl.getBoundingClientRect();
      if (r.left < br.left || r.right > br.right) {
        barEl.scrollLeft += r.left - br.left - 12;
      }
    }
  };

  const jump = (key) => {
    if (key === 'today') {
      const d = shown.find((x) => x.date >= todayIso) || shown[0];
      const el = host.querySelector(`.day-label[data-date="${d.date}"]`) || host.querySelector('.day-label');
      // плавность — через CSS scroll-behavior, здесь просто точная позиция
      if (el) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - offset() });
      setActive(d.date.slice(0, 7));
      return;
    }
    const head = host.querySelector(`#m-${key}`);
    if (head) {
      window.scrollTo({ top: head.getBoundingClientRect().top + window.scrollY - offset() });
      setActive(key);
    }
  };

  for (const c of chips) c.addEventListener('click', () => jump(c.dataset.month));

  let lastKey = null;
  const onScroll = () => {
    const y = window.scrollY + offset() + 8;
    let current = heads[0]?.dataset.month;
    for (const h of heads) {
      if (h.offsetTop <= y) current = h.dataset.month;
    }
    if (current && current !== lastKey) { lastKey = current; setActive(current); }
  };
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });
  state.cleanup = () => window.removeEventListener('scroll', onScroll);
}

function screenEntity(kind, id) {
  setTabbarVisible(true);
  state.route = { name: 'entity', kind, id: String(id) };
  state.weekOffset = 0;
  state.dayOffset = 0;
  applyDayParam();
  state.data = null;
  $('#refreshBtn').hidden = false;
  markTab();

  const idx = state.index;
  let ent = null;
  let subtitle = '';

  if (kind === 'group') {
    const g = idx.groups.find((x) => x.id === String(id));
    if (!g) return notFound('Группа не найдена');
    const fac = idx.faculties.find((f) => f.id === g.facultId);
    ent = { id: g.id, title: g.name, facultId: g.facultId, course: g.course };
    subtitle = [fac?.short || fac?.name, g.course].filter(Boolean).join(' · ');
  } else if (kind === 'teacher') {
    const t = idx.teachers.find((x) => x.id === String(id));
    if (!t) return notFound('Преподаватель не найден');
    const k = idx.kafedras.find((x) => x.id === t.kafedraId);
    ent = {
      id: t.id, title: t.fullName || t.name, kafedraId: t.kafedraId, facultId: t.facultId,
      siteUrl: t.siteUrl || '', position: t.position || '',
    };
    subtitle = t.position || '';
  } else {
    const r = idx.rooms.find((x) => x.id === String(id));
    if (!r) return notFound('Аудитория не найдена');
    const b = idx.buildings.find((x) => x.no === r.korpus);
    ent = { id: r.id, title: r.name, korpus: r.korpus, storey: r.storey };
    subtitle = b ? b.address : '';
  }
  ent.subtitle = subtitle;

  view.innerHTML = `
    <section>
      ${entityHeader(kind, ent)}
      ${segControl()}
      <div id="tabContent"></div>
      <div id="extraInfo"></div>
    </section>`;

  $('#shareBtn')?.addEventListener('click', async () => {
    const url = location.href;
    const text = `${ent.title} — расписание ОГУ`;
    if (navigator.share) { try { await navigator.share({ title: text, url }); } catch { /* отменили */ } }
    else { await navigator.clipboard.writeText(url); toast('Ссылка скопирована'); }
  });

  $('#pinBtn')?.addEventListener('click', () => {
    const added = favToggle(ent.id, ent.title);
    screenEntity('group', ent.id);
    toast(added ? 'Добавлено в избранное' : 'Убрано из избранного');
  });

  view.querySelectorAll('[data-t]').forEach((b) => b.addEventListener('click', () => {
    state.tab = b.dataset.t;
    view.querySelectorAll('[data-t]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    renderTabContent();
  }));

  renderTabContent();

  state.entityTitle = kind === 'group' ? ent.title : (state.entityTitle || '');
  setTitle(kind === 'room' ? `Аудитория ${ent.title}` : ent.title);
  getSchedule(kind, ent.id).then((data) => {
    state.data = data;
    buildNextIndex(data.days || []);
    renderTabContent();
    if (kind === 'room') renderRoomInfo(ent);
    if (data.stale) toast('Нет сети — показано сохранённое расписание');
  }).catch((e) => {
    $('#tabContent').innerHTML = `
      <div class="card empty">
        <div class="empty__icon">${ICON.info}</div>
        <b>Не удалось загрузить</b>
        <div>osu.ru не ответил (${esc(String(e.message || e))}). Проверьте интернет и попробуйте ещё раз.</div>
        <div style="margin-top:14px"><button class="btn btn--primary" id="retry">Повторить</button></div>
      </div>`;
    $('#retry')?.addEventListener('click', () => screenEntity(kind, ent.id));
  });
}

function renderRoomInfo(ent) {
  const b = state.index.buildings.find((x) => x.no === ent.korpus);
  const host = $('#extraInfo');
  if (!b) return;
  const q = encodeURIComponent(`Оренбург, ${b.address}`);
  host.innerHTML = `
    <div class="section-title">Как добраться</div>
    <div class="card card--pad0">
      <div class="info-list" style="padding:4px 16px">
        <div class="info-row">${ICON.home}<div><small>Адрес</small>${esc(b.address)}</div></div>
        ${b.transport ? `<div class="info-row">${ICON.bus}<div><small>Транспорт</small>${esc(b.transport)}</div></div>` : ''}
        <div class="info-row">${ICON.pin}<div><a href="https://yandex.ru/maps/?text=${q}" target="_blank" rel="noopener">Открыть на карте</a></div></div>
      </div>
    </div>`;
}

function notFound(msg) {
  view.innerHTML = `<div class="card empty"><div class="empty__icon">${ICON.info}</div><b>${esc(msg)}</b>
    <div>Попробуйте найти заново.</div>
    <div style="margin-top:14px"><a class="btn btn--primary" href="/" data-link>К поиску</a></div></div>`;
}

/* ---------------------------------------------------------------- факультет / корпус */
function screenFaculty(id) {
  setTabbarVisible(true);
  state.route = { name: 'faculty', id: String(id) };
  markTab();
  $('#refreshBtn').hidden = true;
  const fac = state.index.faculties.find((f) => f.id === String(id));
  if (!fac) return notFound('Подразделение не найдено');
  const info = state.index.facultyInfo[fac.id] || {};
  const groups = state.index.groups.filter((g) => g.facultId === fac.id);
  const building = state.index.buildings.find((b) => b.faculties.some((f) => f.includes(fac.name.split(' ')[1] || fac.name)));

  view.innerHTML = `
    <section>
      <div class="entity-head">
        <div class="entity-head__badge">${ICON.group}</div>
        <div><h1>${esc(fac.name)}</h1><p class="sub">${esc(fac.short)}</p></div>
      </div>

      <div class="section-title">Деканат</div>
      <div class="card card--pad0">
        <div class="info-list" style="padding:4px 16px">
          ${info.head ? `<div class="info-row">${ICON.user}<div><small>${esc(info.headRole || 'Руководитель')}</small>${esc(info.head)}</div></div>` : ''}
          ${info.phones ? `<div class="info-row">${ICON.phone}<div><small>Телефон</small>${esc(info.phones)}</div></div>` : ''}
          ${info.email ? `<div class="info-row">${ICON.mail}<div><small>E-mail</small><a href="mailto:${esc(info.email)}">${esc(info.email)}</a></div></div>` : ''}
          ${info.rooms ? `<div class="info-row">${ICON.home}<div><small>Кабинеты</small>${esc(info.rooms)}</div></div>` : ''}
          ${building ? `<div class="info-row">${ICON.pin}<div><small>Корпус</small>${esc(building.address)}</div></div>` : ''}
          <div class="info-row">${ICON.info}<div><a href="${esc(info.url || 'http://www.osu.ru/doc/46')}" target="_blank" rel="noopener">Страница подразделения на osu.ru</a></div></div>
        </div>
      </div>

      <div class="section-title">Группы (${groups.length})</div>
      ${chipList(groups, {
        href: (g) => link('group', g.id),
        label: (g) => g.name,
        placeholder: 'Найти группу',
      })}
    </section>`;

  bindChipList();
}

function screenBuilding(no) {
  setTabbarVisible(true);
  state.route = { name: 'building', no: String(no) };
  markTab();
  $('#refreshBtn').hidden = true;
  const b = state.index.buildings.find((x) => x.no === Number(no));
  if (!b) return notFound('Корпус не найден');
  const rooms = state.index.rooms.filter((r) => r.korpus === b.no);
  const q = encodeURIComponent(`Оренбург, ${b.address}`);
  view.innerHTML = `
    <section>
      <div class="entity-head">
        <div class="entity-head__badge">${ICON.home}</div>
        <div><h1>Корпус ${b.no}</h1><p class="sub">${esc(b.address)}</p></div>
      </div>
      <div class="card card--pad0">
        <div class="info-list" style="padding:4px 16px">
          ${b.transport ? `<div class="info-row">${ICON.bus}<div><small>Транспорт</small>${esc(b.transport)}</div></div>` : ''}
          <div class="info-row">${ICON.pin}<div><a href="https://yandex.ru/maps/?text=${q}" target="_blank" rel="noopener">Открыть на карте</a></div></div>
          ${b.faculties.length ? `<div class="info-row">${ICON.group}<div><small>Подразделения</small>${b.faculties.map(esc).join(', ')}</div></div>` : ''}
        </div>
      </div>
      <div class="section-title">Аудитории (${rooms.length})</div>
      ${chipList(rooms, {
        href: (r) => link('room', r.id),
        label: (r) => r.name,
        placeholder: 'Найти аудиторию',
      })}
    </section>`;

  bindChipList();
}

function screenBuildings() {
  setTitle('Корпуса');
  setTabbarVisible(true);
  state.route = { name: 'buildings' };
  markTab();
  $('#refreshBtn').hidden = true;
  const buildings = [...state.index.buildings].sort((a, b) => a.no - b.no);
  view.innerHTML = `
    <section>
      <h1 class="h1">Учебные корпуса</h1>
      <p class="sub">Адреса, транспорт и аудитории. Аудитория вида «3-306» — корпус 3, 3 этаж, 306.</p>
      <div style="margin-top:16px">
        ${buildings.map((b) => {
          const rooms = state.index.rooms.filter((r) => r.korpus === b.no).length;
          return `<a class="card" href="/b/${b.no}" data-link style="display:block">
            <div style="display:flex;align-items:center;gap:12px">
              <div class="entity-head__badge">${b.no}</div>
              <div style="flex:1;min-width:0">
                <div style="font-weight:700">${esc(b.address)}</div>
                <div class="sub" style="margin-top:2px">${b.faculties.length} подразделений · ${rooms} аудиторий</div>
              </div>
            </div>
          </a>`;
        }).join('')}
      </div>
    </section>`;
}


/* ---------------------------------------------------------------- списки плиток
   Длинные перечни (аудитории корпуса, группы подразделения) — сеткой равных
   плиток: ряды не разъезжаются, а если пунктов много, сверху появляется поиск. */
const CHIP_SEARCH_FROM = 20;

/* «3-111a» на сайте бывает с латинской «a», а «3-305а» — с кириллической.
   Приводим похожие буквы к кириллице, чтобы поиск не зависел от раскладки. */
const LOOKALIKE = { a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у' };
const normChip = (v) => (v || '')
  .toLowerCase()
  .replace(/ё/g, 'е')
  .split('')
  .map((ch) => LOOKALIKE[ch] || ch)
  .join('')
  .replace(/[^0-9a-zа-я]+/g, '');

function chipList(items, { href, label, placeholder = 'Поиск' }) {
  if (!items.length) return '<div class="sub">Пусто.</div>';
  const searchable = items.length >= CHIP_SEARCH_FROM;
  return `
    ${searchable ? `
      <div class="search search--inline">
        <div class="search__field">
          ${ICON.search}
          <input id="chipFilter" type="search" inputmode="search" autocomplete="off"
                 placeholder="${esc(placeholder)} · всего ${items.length}" aria-label="${esc(placeholder)}">
        </div>
      </div>` : ''}
    <div class="chip-grid" id="chipGrid">
      ${items.map((it) => `<a class="chip chip--grid" href="${href(it)}" data-link data-q="${esc(normChip(label(it)))}">${esc(label(it))}</a>`).join('')}
    </div>
    <div class="sub" id="chipEmpty" hidden>Ничего не найдено</div>`;
}

function bindChipList() {
  const input = $('#chipFilter');
  const grid = $('#chipGrid');
  if (!input || !grid) return;
  const empty = $('#chipEmpty');
  const items = [...grid.children];
  input.addEventListener('input', () => {
    const q = normChip(input.value);
    let shown = 0;
    for (const el of items) {
      const ok = !q || (el.dataset.q || '').includes(q);
      el.hidden = !ok;
      if (ok) shown++;
    }
    if (empty) empty.hidden = shown > 0;
  });
}

/* ---------------------------------------------------------------- настройки */
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
});

function fmtDateTime(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function screenSettings() {
  setTitle('Настройки');
  setTabbarVisible(true);
  state.route = { name: 'settings' };
  markTab();
  $('#refreshBtn').hidden = true;

  const pref = themePref();
  const favs = favList();
  // состояние подписки догружаем и перерисовываем, если оно изменилось
  if (pushInfo.supported && !pushInfo.checked) {
    pushInfo.checked = true;
    loadPushInfo().then(() => { if (state.route.name === 'settings') screenSettings(); });
  }
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const gen = state.index?.generated ? new Date(state.index.generated) : null;
  // когда эта копия справочника попала в браузер: объясняет «почему дата старая»
  let indexSavedAt = 0;
  try {
    const raw = JSON.parse(localStorage.getItem('osu.index.v1') || 'null');
    indexSavedAt = raw?.savedAt || (raw?.generated ? Date.parse(raw.generated) : 0);
  } catch { /* битый кэш */ }
  const groupName = (id) => state.index?.groups.find((g) => g.id === String(id))?.name || 'Группа';

  view.innerHTML = `
    <section>
      <h1 class="h1">Настройки</h1>

      <div class="section-title">Оформление</div>
      <div class="card">
        <div class="settings-row"><b>Тема</b><span class="sub">${pref === 'system' ? 'как в системе' : pref === 'dark' ? 'тёмная' : 'светлая'}</span></div>
        <div class="segmented segmented--static" role="group" aria-label="Тема">
          ${[['system', 'Системная'], ['light', 'Светлая'], ['dark', 'Тёмная']].map(([k, l]) =>
            `<button data-set-theme="${k}" aria-selected="${pref === k}">${l}</button>`).join('')}
        </div>
      </div>

      <div class="section-title">Мои группы</div>
      <div class="card card--pad0">
        ${favs.length ? favs.map((f, i) => `
          <div class="fav-row">
            <a class="fav-row__name" href="${link('group', f.id)}" data-link>${esc(groupName(f.id))}</a>
            <div class="fav-row__actions">
              <button data-move="up" data-id="${esc(f.id)}" ${i === 0 ? 'disabled' : ''} aria-label="Выше">↑</button>
              <button data-move="down" data-id="${esc(f.id)}" ${i === favs.length - 1 ? 'disabled' : ''} aria-label="Ниже">↓</button>
              <button data-remove="${esc(f.id)}" aria-label="Убрать">✕</button>
            </div>
          </div>`).join('')
        : `<div class="empty" style="padding:22px 16px"><div>Пока пусто. Откройте группу и нажмите «В избранное».</div></div>`}
      </div>
      <div class="chips" style="margin-top:10px">
        <a class="chip chip--accent" href="/" data-link>${ICON.search}Найти группу</a>
      </div>

      <div class="section-title">Приложение</div>
      <div class="card card--pad0">
        <div class="info-list" style="padding:4px 16px">
          <div class="info-row">${ICON.pin}<div><small>Режим</small>${standalone ? 'установлено на устройство' : 'открыто в браузере'}</div></div>
          <div class="info-row">${ICON.info}<div><small>Офлайн</small>открытые расписания и справочники доступны без сети</div></div>
        </div>
      </div>
      ${!standalone ? `
        <button class="btn btn--primary btn--wide" id="installBtn" style="margin-top:10px" ${installPrompt ? '' : 'hidden'}>
          Установить приложение
        </button>
        <div class="sub" id="installHint" style="margin-top:8px" ${installPrompt ? 'hidden' : ''}>
          На iPhone: «Поделиться» → «На экран Домой». В Chrome на Android — меню → «Установить приложение».
        </div>` : ''}

      <div class="section-title">Уведомления</div>
      <div class="card card--pad0">
        <div class="info-list" style="padding:4px 16px" id="pushInfoList">
          <div class="info-row">${ICON.info}<div><small>Вечером</small>${
            !pushInfo.supported ? 'браузер не поддерживает уведомления'
            : pushInfo.sub ? `включены на ${esc(pushInfo.time)}` : 'выключены'}</div></div>
          ${pushInfo.sub && !favs.length ? '<div class="info-row">' + ICON.pin + '<div><small>Группы</small>добавьте группы в избранное — по ним и придёт расписание</div></div>' : ''}
        </div>
      </div>
      ${pushInfo.supported ? `
        <div class="chips" style="margin-top:10px">
          ${pushInfo.sub
            ? '<button class="chip" id="pushOff">Выключить</button><button class="chip" id="pushTest">Проверить</button>'
            : '<button class="chip chip--accent" id="pushOn">Включить уведомления</button>'}
          <select class="chip" id="pushTime" aria-label="Время уведомления">
            ${PUSH_TIMES.map((t) => `<option value="${t}" ${t === pushInfo.time ? 'selected' : ''}>в ${t}</option>`).join('')}
          </select>
        </div>
        <div class="sub" id="pushMsg" style="margin-top:8px" hidden></div>` : ''}

      <div class="section-title">Домашка</div>
      <div class="card card--pad0">
        <div class="info-list" style="padding:4px 16px">
          <div class="info-row">${ICON.book}<div><small>Записей</small>${hwList().length
            ? `${hwList().length} ${plural(hwList().length, 'запись', 'записи', 'записей')}, не закрыто ${hwPending()}`
            : 'пока нет'}</div></div>
          <div class="info-row">${ICON.info}<div><small>Где хранится</small>в этом браузере — без сервера и без входа${
            pushInfo.sub ? ', а при включённых уведомлениях копия уходит на сервер приложения для напоминаний' : ''}</div></div>
        </div>
      </div>
      <div class="chips" style="margin-top:10px">
        <button class="chip" id="hwExport"${hwList().length ? '' : ' disabled'}>Скачать файл</button>
        <button class="chip" id="hwImport">Загрузить файл</button>
        <input type="file" id="hwImportInput" accept="application/json,.json" hidden>
      </div>
      <div class="sub" id="hwMsg" style="margin-top:8px" hidden></div>

      <div class="section-title">Приватность</div>
      <div class="card card--pad0">
        <div class="info-list" style="padding:4px 16px">
          <div class="info-row">${ICON.info}<div><small>Статистика посещений</small>${
            !Number(window.OSU_CONFIG?.metrika || 0)
              ? 'счётчик не настроен'
              : (analyticsOff() ? 'выключена — Яндекс.Метрика не загружается' : 'включена: Яндекс.Метрика, обезличенно, без рекламных целей')}</div></div>
        </div>
      </div>
      ${Number(window.OSU_CONFIG?.metrika || 0) ? `
        <div class="chips" style="margin-top:10px">
          <button class="chip" id="analyticsToggle">${analyticsOff() ? 'Включить статистику' : 'Выключить статистику'}</button>
        </div>` : ''}

      <div class="section-title">Данные</div>
      <div class="chips">
        <button class="chip" id="refreshData">Обновить справочники</button>
        <button class="chip" id="clearSchedules">Очистить кэш расписаний</button>
      </div>

      <div class="section-title">Версия</div>
      <div class="card card--pad0">
        <div class="info-list" style="padding:4px 16px">
          <div class="info-row">${ICON.info}<div><small>Код</small>${
            BUILD ? `<code>${esc(BUILD.commit)}</code> · собран ${esc(fmtBuildDate(BUILD.date))}`
                  : 'номер версии не передан сервером'}</div></div>
          <div class="info-row">${ICON.clock}<div><small>Справочники</small>${gen ? esc(fmtDateTime(gen)) : 'ещё не загружены'}${
            indexSavedAt && (Date.now() - indexSavedAt > 12 * 3600 * 1000)
              ? `<div class="sub">в этом браузере копия скачана ${esc(fmtDateTime(new Date(indexSavedAt).toISOString()))} — обновится при следующем открытии или кнопкой ниже</div>`
              : ''}</div></div>
        </div>
      </div>
      <div class="chips" style="margin-top:10px">
        <button class="chip" id="checkBuild">Проверить обновление</button>
      </div>
      <div class="sub" id="buildStatus" style="margin-top:8px" ${buildChecked ? '' : 'hidden'}>${
        buildChecked === 'new' ? 'Есть новая версия — обновите страницу'
        : buildChecked === 'same' ? 'Установлена последняя версия'
        : buildChecked === 'error' ? 'Не удалось проверить (нет сети)' : ''}</div>

      <div class="section-title">О приложении</div>
      <div class="card card--pad0">
        <div class="info-list" style="padding:4px 16px">
          <div class="info-row">${ICON.external}<div><a href="https://github.com/iMironRU/osu-schedule" target="_blank" rel="noopener">Исходный код на GitHub</a></div></div>
          <div class="info-row">${ICON.info}<div><small>Источник данных</small>www.osu.ru — официальное расписание ОГУ</div></div>
          <div class="info-row">${ICON.user}<div><small>О проекте</small>неофициальное приложение, данные не изменяются</div></div>
        </div>
      </div>
      <a class="brand-plate" href="https://imiron.ru" target="_blank" rel="noopener"
         title="Знак «Сделано в России» — студия Артемия Лебедева">
        <span class="brand-plate__mark" id="mirMark" role="img" aria-label="Сделано в России"></span>
        <span class="brand-plate__text">Сделал imiron.ru</span>
      </a>
    </section>`;

  view.querySelectorAll('[data-set-theme]').forEach((b) => b.addEventListener('click', () => {
    setTheme(b.dataset.setTheme);
    screenSettings();
  }));

  view.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => {
    favToggle(b.dataset.remove);
    screenSettings();
    toast('Группа убрана из избранного');
  }));

  view.querySelectorAll('[data-move]').forEach((b) => b.addEventListener('click', () => {
    const list = favList();
    const i = list.findIndex((f) => String(f.id) === String(b.dataset.id));
    const j = b.dataset.move === 'up' ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    favSave(list);
    screenSettings();
  }));

  // знак «Сделано в России» — вектор инлайном, чтобы наследовать цвет темы
  const mark = $('#mirMark');
  if (mark) {
    if (mirSvg) mark.innerHTML = mirSvg;
    else fetch('/img/made-in-russia.svg').then((r) => r.text()).then((t) => {
      mirSvg = t;
      mark.innerHTML = t;
    }).catch(() => { mark.textContent = 'Сделано в России'; });
  }

  $('#installBtn')?.addEventListener('click', async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    const { outcome } = await installPrompt.userChoice;
    installPrompt = null;
    toast(outcome === 'accepted' ? 'Устанавливаем…' : 'Установка отменена');
    screenSettings();
  });

  $('#refreshData')?.addEventListener('click', () => {
    localStorage.removeItem('osu.index.v1');
    toast('Обновляем справочники…');
    setTimeout(() => location.reload(), 400);
  });

  const pushMsg = (text, isError = false) => {
    const el = $('#pushMsg');
    if (!el) return;
    el.hidden = false;
    el.textContent = text;
    el.style.color = isError ? '#ef4444' : '';
  };

  $('#pushTime')?.addEventListener('change', async (e) => {
    const time = e.target.value;
    localStorage.setItem('osu.pushTime', time);
    pushInfo.time = time;
    if (!pushInfo.sub) return;
    try {
      pushInfo.busy = true;
      await enablePush(time);          // повторная подписка обновляет время
      pushMsg(`Уведомления будут приходить в ${time}`);
      screenSettings();
    } catch (err) {
      pushMsg(String(err.message || err), true);
    }
  });

  $('#pushOn')?.addEventListener('click', async () => {
    try {
      pushMsg('Подключаем…');
      await enablePush(pushInfo.time);
      screenSettings();
      toast(`Уведомления в ${pushInfo.time}`);
    } catch (err) {
      pushMsg(String(err.message || err), true);
    }
  });

  $('#pushOff')?.addEventListener('click', async () => {
    try {
      await disablePush();
      screenSettings();
      toast('Уведомления выключены');
    } catch (err) {
      pushMsg(String(err.message || err), true);
    }
  });

  $('#pushTest')?.addEventListener('click', async () => {
    try {
      const r = await fetch('/api/push/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: pushInfo.sub?.endpoint }),
      });
      const j = await r.json();
      pushMsg(j.ok ? 'Отправлено — проверьте уведомления' : 'Не удалось отправить', !j.ok);
    } catch (err) {
      pushMsg(String(err.message || err), true);
    }
  });

  $('#checkBuild')?.addEventListener('click', async () => {
    const btn = $('#checkBuild');
    btn.disabled = true;
    try {
      const r = await fetch(`/build.json?t=${Date.now()}`, { cache: 'no-store' });
      const fresh = r.ok ? await r.json() : null;
      if (!fresh || !BUILD || !fresh.commit) buildChecked = 'error';
      else if (fresh.commit !== BUILD.commit || fresh.date !== BUILD.date) {
        buildChecked = 'new';
        BUILD = fresh;   // показываем, что пришло
      } else buildChecked = 'same';
    } catch {
      buildChecked = 'error';
    }
    screenSettings();
    if (buildChecked === 'new') toast('Есть новая версия');
  });

  const hwMsg = (text, isError = false) => {
    const el = $('#hwMsg');
    if (!el) return;
    el.hidden = false;
    el.textContent = text;
    el.style.color = isError ? '#ef4444' : '';
  };

  $('#analyticsToggle')?.addEventListener('click', () => {
    const off = analyticsOff();
    try {
      if (off) localStorage.removeItem('osu.analyticsOff');
      else localStorage.setItem('osu.analyticsOff', '1');
    } catch { /* приватный режим */ }
    toast(off ? 'Статистика включена' : 'Статистика выключена');
    // счётчик подключается при загрузке страницы — перезагружаемся, чтобы отключить по-настоящему
    setTimeout(() => location.reload(), 300);
  });

  $('#hwExport')?.addEventListener('click', () => {
    if (!hwList().length) return;
    hwExportFile();
    hwMsg(`Скачано ${hwList().length} ${plural(hwList().length, 'запись', 'записи', 'записей')}`);
  });

  $('#hwImport')?.addEventListener('click', () => $('#hwImportInput')?.click());
  $('#hwImportInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const { added, updated, total } = await hwImportFile(file);
      screenSettings();
      const el = $('#hwMsg');
      if (el) {
        el.hidden = false;
        el.textContent = `Импорт: добавлено ${added}, обновлено ${updated}, всего ${total}`;
      }
      toast('Домашка загружена');
    } catch (err) {
      hwMsg(`Не получилось: ${String(err.message || err)}`, true);
    } finally {
      e.target.value = '';
    }
  });

  $('#clearSchedules')?.addEventListener('click', () => {
    clearCache();
    toast('Кэш расписаний очищен');
  });
}

/* ------------------------------------------------------------ домашние задания
   Хранятся локально (localStorage): сервер не нужен, работают офлайн и не требуют входа.
   Ключ записи — дата + номер пары + название дисциплины, поэтому задание, записанное
   на «Неделе», видно и на «Сегодня», и в семестре, и на своём экране. */
const HW_KEY = 'osu.homework.v1';

const hwNorm = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');

function hwList() {
  try {
    const arr = JSON.parse(localStorage.getItem(HW_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter((x) => x && x.id && x.text) : [];
  } catch { return []; }
}

/** Копия заданий на сервер — только пока включены уведомления (иначе рассылку не собрать). */
let hwPushTimer = null;

/** Подписка нужна и без захода в настройки: спрашиваем её у service worker при первой надобности. */
async function pushEndpoint() {
  if (pushInfo.sub?.endpoint) return pushInfo.sub.endpoint;
  if (!pushInfo.supported) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (!sub) return null;
    pushInfo.sub = sub;
    return sub.endpoint;
  } catch { return null; }
}

function syncHomeworkToPush() {
  clearTimeout(hwPushTimer);
  hwPushTimer = setTimeout(async () => {
    const endpoint = await pushEndpoint();
    if (!endpoint) return;      // уведомления выключены — на сервер ничего не уходит
    try {
      let r = await fetch('/api/push/homework', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint, homework: hwList() }),
      });
      let j = await r.json().catch(() => ({}));
      // сервер не знает такую подписку (переезд без тома state, чистка подписок) —
      // восстанавливаем её сами, а не молчим
      if (!j.ok) {
        await enablePush(pushInfo.time || '19:00');
        r = await fetch('/api/push/homework', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint, homework: hwList() }),
        });
        j = await r.json().catch(() => ({}));
      }
    } catch { /* нет сети — отправим при следующем изменении */ }
  }, 1200);
}

function hwWrite(list) {
  try { localStorage.setItem(HW_KEY, JSON.stringify(list)); } catch { toast('Не удалось сохранить'); }
  updateHwBadge();
  syncHomeworkToPush();
}

function hwFind(date, n, name) {
  const k = `${date}|${n}|${hwNorm(name)}`;
  return hwList().find((x) => `${x.date}|${x.n}|${hwNorm(x.name)}` === k) || null;
}

function hwUpsert({ date, n, name, text }) {
  const list = hwList();
  const k = `${date}|${n}|${hwNorm(name)}`;
  const i = list.findIndex((x) => `${x.date}|${x.n}|${hwNorm(x.name)}` === k);
  const now = Date.now();
  if (i >= 0) {
    list[i] = { ...list[i], text, updated: now };
  } else {
    list.push({
      id: `hw_${now}_${Math.random().toString(36).slice(2, 7)}`,
      date, n: Number(n), name,
      group: state.entityTitle || '',
      text, done: false, created: now, updated: now,
    });
  }
  hwWrite(list);
}

function hwRemove(id) {
  hwWrite(hwList().filter((x) => x.id !== id));
}

function hwRemoveByKey(date, n, name) {
  const k = `${date}|${n}|${hwNorm(name)}`;
  hwWrite(hwList().filter((x) => `${x.date}|${x.n}|${hwNorm(x.name)}` !== k));
}

function hwToggle(id) {
  const list = hwList();
  const e = list.find((x) => x.id === id);
  if (!e) return;
  e.done = !e.done;
  e.updated = Date.now();
  hwWrite(list);
}

const HW_EXPORT = { app: 'osu-schedule', version: 1 };

function hwExportFile() {
  const payload = { ...HW_EXPORT, exportedAt: new Date().toISOString(), items: hwList() };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `osu-homework-${ymd(today())}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Слияние по ключу дата|пара|дисциплина: побеждает запись с более свежим updated. */
async function hwImportFile(file) {
  const raw = await file.text();
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error('это не JSON'); }
  const items = Array.isArray(data) ? data : data?.items;
  if (!Array.isArray(items)) throw new Error('в файле нет списка заданий');
  const valid = items.filter((x) => x && x.date && x.name && x.text);
  if (!valid.length) throw new Error('в файле нет ни одного задания');

  const list = hwList();
  const byKey = new Map(list.map((x) => [`${x.date}|${x.n}|${hwNorm(x.name)}`, x]));
  let added = 0;
  let updated = 0;
  for (const item of valid) {
    const key = `${item.date}|${item.n}|${hwNorm(item.name)}`;
    const cur = byKey.get(key);
    if (!cur) {
      const entry = {
        id: `hw_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        date: String(item.date),
        n: Number(item.n) || 1,
        name: String(item.name).slice(0, 120),
        group: String(item.group || ''),
        text: String(item.text).slice(0, 1000),
        done: Boolean(item.done),
        created: Number(item.created) || Date.now(),
        updated: Number(item.updated) || Date.now(),
      };
      list.push(entry);
      byKey.set(key, entry);
      added++;
    } else if ((Number(item.updated) || 0) > (Number(cur.updated) || 0)) {
      cur.text = String(item.text).slice(0, 1000);
      cur.done = Boolean(item.done);
      cur.updated = Number(item.updated) || Date.now();
      updated++;
    }
  }
  hwWrite(list);
  return { added, updated, total: list.length };
}

function hwPending() {
  return hwList().filter((x) => !x.done).length;
}

function updateHwBadge() {
  const n = hwPending();
  for (const el of document.querySelectorAll('[data-hw-badge]')) {
    el.textContent = n ? String(n) : '';
    el.hidden = !n;
  }
}

function rerenderHw() {
  if (state.route.name === 'homework') screenHomework();
  else if (state.route.name === 'entity') renderTabContent();
}

/** Блок домашки под парой: форма, запись или кнопка «добавить». */
function hwBlockHtml(date, n, name) {
  const entry = hwFind(date, n, name);
  const editing = state.hwEdit
    && state.hwEdit.date === date
    && Number(state.hwEdit.n) === Number(n)
    && hwNorm(state.hwEdit.name) === hwNorm(name);

  if (editing) {
    return `
      <form class="hw-form" data-hw-form data-date="${date}" data-n="${n}" data-name="${esc(encodeURIComponent(name))}">
        <textarea class="hw-form__input" rows="2" placeholder="Что задали? Например: §4, задачи 12–15">${esc(entry ? entry.text : '')}</textarea>
        <div class="hw-form__row">
          <button type="submit" class="btn btn--primary hw-form__ok">Сохранить</button>
          <button type="button" class="btn hw-form__cancel" data-hw-cancel>Отмена</button>
        </div>
      </form>`;
  }

  if (entry) {
    return `
      <div class="hw${entry.done ? ' hw--done' : ''}">
        <button class="hw__check" data-hw-done="${entry.id}" aria-pressed="${entry.done}" title="${entry.done ? 'Вернуть в работу' : 'Отметить выполненным'}">
          ${entry.done ? ICON.check : '<span class="hw__ring"></span>'}
        </button>
        <button class="hw__text" data-hw-edit="${entry.id}" title="Изменить">${esc(entry.text)}</button>
        <button class="hw__del" data-hw-del="${entry.id}" title="Удалить">${ICON.trash}</button>
      </div>`;
  }

  return `<button class="hw__add" data-hw-add="${date}|${n}|${esc(encodeURIComponent(name))}">${ICON.plus}Домашнее задание</button>`;
}

function screenHomework() {
  state.route = { name: 'homework' };
  setTitle('Домашка');
  setTabbarVisible(true);
  markTab();
  const refresh = $('#refreshBtn');
  if (refresh) refresh.hidden = true;
  const list = hwList();
  const t = ymd(today());
  const undone = list.filter((x) => !x.done).length;
  const sorted = list.slice().sort((a, b) => (a.date === b.date ? a.n - b.n : a.date < b.date ? -1 : 1));
  const ahead = sorted.filter((x) => x.date >= t && !x.done);
  const doneList = sorted.filter((x) => x.done || x.date < t);
  const doneOpen = state.hwDoneOpen;

  const row = (x) => `
    <div class="hw-item${x.done ? ' hw-item--done' : ''}">
      <div class="hw-item__when">
        <b>${esc(WEEKDAYS_SHORT[parseYmd(x.date).getDay()])}, ${esc(fmtDay(x.date, { withWeekday: false }))}</b>
        <span>${relLabel(x.date) || `${x.n} пара`}</span>
      </div>
      <div class="hw-item__main">
        <div class="hw-item__subject">${esc(x.name)}</div>
        <div class="hw-item__text">${esc(x.text)}</div>
        ${x.group ? `<div class="hw-item__group">${ICON.group}${esc(x.group)}</div>` : ''}
      </div>
      <div class="hw-item__actions">
        <button class="hw__check${x.done ? ' hw__check--on' : ''}" data-hw-done="${x.id}" aria-pressed="${x.done}" title="${x.done ? 'Вернуть в работу' : 'Сделано'}">${x.done ? ICON.check : '<span class="hw__ring"></span>'}</button>
        <button class="hw__del" data-hw-del="${x.id}" title="Удалить">${ICON.trash}</button>
      </div>
    </div>`;

  const notes = list.length
    ? `<div class="section-title">Не сделано (${undone})</div>
       ${ahead.length ? `<div class="card card--pad0">${ahead.map(row).join('')}</div>`
         : `<div class="card empty"><b>Всё сделано</b><div>Незакрытых заданий нет.</div></div>`}
       ${doneList.length ? `
         <div class="chips" style="margin:16px 0 10px">
           <button class="chip${doneOpen ? ' chip--accent' : ''}" id="hwDoneToggle">${doneOpen ? 'Скрыть готовые' : `Готовые и прошедшие (${doneList.length})`}</button>
         </div>
         ${doneOpen ? `<div class="card card--pad0">${doneList.map(row).join('')}</div>` : ''}` : ''}`
    : `<div class="card empty">
         <div class="empty__icon">${ICON.book}</div>
         <b>Пока пусто</b>
         <div>Откройте расписание своей группы и нажмите «Домашнее задание» под парой — запись появится здесь и будет видна на любом устройстве, где открыт это приложение (данные хранятся в браузере).</div>
       </div>`;

  $('#view').innerHTML = `
    <section class="screen">
      <h1 class="h1">Домашка</h1>
      <p class="sub">${list.length ? `${list.length} ${plural(list.length, 'запись', 'записи', 'записей')} · ${undone ? `осталось ${undone} ${plural(undone, 'задание', 'задания', 'заданий')}` : 'всё закрыто'}` : 'записывайте, что задали — и не держите в голове'}</p>
      ${notes}
    </section>`;

  $('#hwDoneToggle')?.addEventListener('click', () => {
    state.hwDoneOpen = !doneOpen;
    screenHomework();
  });
}

/* ---------------------------------------------------------------- роутер */
const APP_TITLE = 'Расписание ОГУ';

const analyticsOff = () => {
  try { return localStorage.getItem('osu.analyticsOff') === '1'; } catch { return false; }
};

/** Заголовок окна = «что открыто» + бренд: попадёт в закладки, в шаринг и в отчёты статистики. */
function setTitle(text) {
  document.title = text ? `${text} — ${APP_TITLE}` : APP_TITLE;
}
const KIND_BY_PREFIX = { g: 'group', t: 'teacher', r: 'room', f: 'faculty' };

/** Подменяем адрес на человекочитаемый, не плодя записей в истории. */
function canonicalize(kind, id) {
  const want = `/${PREFIX[kind]}/${encodeURI(slugFor(kind, id))}`;
  // query сохраняем: в нём может быть ?d=2026-12-03 из уведомления
  if (location.pathname !== want) history.replaceState(null, '', want + location.search);
}

/** ?d=YYYY-MM-DD (ссылка из вечернего push) — открыть именно этот день. */
function applyDayParam() {
  const d = new URLSearchParams(location.search).get('d');
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const target = new Date(`${d}T00:00:00`);
  const now = new Date(`${ymd(today())}T00:00:00`);
  const diff = Math.round((target - now) / 86400000);
  if (!Number.isFinite(diff) || Math.abs(diff) > 400) return false;
  state.tab = 'today';
  state.dayOffset = diff;
  return true;
}

async function route() {
  const result = await routeInner();
  try {
    window.osuHit?.(location.pathname + location.search, document.title);
  } catch { /* статистика не должна ломать навигацию */ }
  return result;
}

async function routeInner() {
  if (!state.index) {
    return;   // ждём загрузку индекса
  }
  const parts = decodeURIComponent(location.pathname).split('/').filter(Boolean);
  window.scrollTo({ top: 0 });

  if (!parts.length) return screenSearch();
  const [prefix, segment] = parts;

  if (prefix === 'hw') return screenHomework();
  if (prefix === 'buildings') return screenBuildings();
  if (prefix === 'settings') return screenSettings();
  if (prefix === 'b') return screenBuilding(segment);

  const kind = KIND_BY_PREFIX[prefix];
  if (!kind) return screenSearch();

  const id = resolveSegment(kind, segment);
  if (!id) return notFound(kind === 'group' ? 'Группа не найдена'
    : kind === 'teacher' ? 'Преподаватель не найден'
    : kind === 'room' ? 'Аудитория не найдена' : 'Подразделение не найдено');

  if (kind === 'faculty') {
    const rendered = screenFaculty(id);
    if (rendered !== false) canonicalize('faculty', id);
    return rendered;
  }
  const rendered = screenEntity(kind, id);
  if (rendered !== false) canonicalize(kind, id);
  return rendered;
}

/* ---------------------------------------------------------------- запуск */
async function boot() {
  initTheme();
  favMigrate();
  // страховка: если в адресе оказался OAuth-токен Яндекса (его несут из кабинета
  // вручную — на странице Яндекса он живёт секунды), уводим на приёмник /yandex.html
  if (location.hash.includes('access_token=') || location.search.includes('access_token=')) {
    location.replace('/yandex.html' + (location.hash.includes('access_token=') ? location.hash : location.search));
    return;
  }
  // старые ссылки с решёткой (#/g/17641) ведут на новый адрес
  if (location.hash.startsWith('#/')) {
    history.replaceState({}, '', location.hash.slice(1));
  }
  window.addEventListener('popstate', route);
  window.addEventListener('scroll', () => {
    $('#topbar').classList.toggle('is-scrolled', window.scrollY > 4);
  }, { passive: true });

  // домашка: добавление, правка, отметка, удаление
  document.addEventListener('click', (e) => {
    const add = e.target.closest('[data-hw-add]');
    if (add) {
      const [date, n, enc] = add.dataset.hwAdd.split('|');
      state.hwEdit = { date, n: Number(n), name: decodeURIComponent(enc) };
      rerenderHw();
      return;
    }
    const cancel = e.target.closest('[data-hw-cancel]');
    if (cancel) { state.hwEdit = null; rerenderHw(); return; }
    const edit = e.target.closest('[data-hw-edit]');
    if (edit) {
      const entry = hwList().find((x) => x.id === edit.dataset.hwEdit);
      if (entry) { state.hwEdit = { date: entry.date, n: entry.n, name: entry.name }; rerenderHw(); }
      return;
    }
    const del = e.target.closest('[data-hw-del]');
    if (del) { hwRemove(del.dataset.hwDel); rerenderHw(); toast('Удалено'); return; }
    const done = e.target.closest('[data-hw-done]');
    if (done) { hwToggle(done.dataset.hwDone); rerenderHw(); return; }
  });

  document.addEventListener('submit', (e) => {
    const form = e.target.closest('[data-hw-form]');
    if (!form) return;
    e.preventDefault();
    const text = form.querySelector('.hw-form__input').value.trim();
    const { date, n } = form.dataset;
    const name = decodeURIComponent(form.dataset.name);
    if (text) hwUpsert({ date, n: Number(n), name, text });
    else hwRemoveByKey(date, Number(n), name);
    state.hwEdit = null;
    rerenderHw();
    toast(text ? 'Записано' : 'Удалено');
  });

  updateHwBadge();

  tabbar.addEventListener('click', (e) => {
    const a = e.target.closest('[data-nav]');
    if (!a) return;
    e.preventDefault();
    const favs = favList();
    if (!favs.length) { toast('Добавьте группу в избранное — кнопка «В избранное» на экране группы'); return; }
    if (favs.length > 1) { navigate('/'); return; }
    const pinned = String(favs[0].id);
    if (state.route.name === 'entity' && state.route.kind === 'group' && state.route.id === pinned) {
      state.tab = 'today';
      renderTabContent();
      return;
    }
    navigate(link('group', pinned));
    state.tab = 'today';
  });

  $('#refreshBtn').addEventListener('click', () => {
    if (state.route.name === 'entity') {
      const { kind, id } = state.route;
      localStorage.removeItem('osu.schedules.v1');
      toast('Обновляем…');
      screenEntity(kind, id);
    }
  });

  view.innerHTML = `<div class="skeleton"><div class="sk"></div><div class="sk"></div><div class="sk sk--sm"></div></div>`;

  await loadBuild();

  try {
    state.index = await getIndex();
    buildIndex(state.index);
  } catch (e) {
    view.innerHTML = `<div class="card empty"><div class="empty__icon">${ICON.info}</div>
      <b>Справочник не загрузился</b><div>Проверьте подключение и обновите страницу.</div></div>`;
    return;
  }

  await route();

  // service worker: в разработке (localhost) не регистрируем, чтобы не отдавать
  // устаревшую оболочку; для проверки PWA — добавьте ?sw=1 к адресу
  const isLocal = ['localhost', '127.0.0.1', '0.0.0.0'].includes(location.hostname);
  const forceSW = new URLSearchParams(location.search).get('sw') === '1';
  if ('serviceWorker' in navigator && (!isLocal || forceSW)) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  window.addEventListener('online', () => toast('Снова онлайн'));
  window.addEventListener('offline', () => toast('Офлайн — показываем сохранённое'));
}

boot();
