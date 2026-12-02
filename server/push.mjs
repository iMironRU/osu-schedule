/* ============================================================
   push.mjs — подписки на вечерние уведомления и рассылка.
   VAPID-ключи генерируются один раз и лежат в state/vapid.json;
   подписки — в state/push.json (простой JSON, без БД).
   ============================================================ */
import fs from 'node:fs';
import path from 'node:path';
import * as webpushModule from 'web-push';

// пакет CJS: в ESM функции живут либо в default, либо в самом модуле
const webpush = webpushModule.default && typeof webpushModule.default.setVapidDetails === 'function'
  ? webpushModule.default
  : webpushModule;
import { parseScheduleHtml, isoInTz, hhmmInTz, addDaysIso, buildMessage } from './parse.mjs';

const SUBJECT = process.env.VAPID_SUBJECT || 'mailto:post@mail.osu.ru';

function ensureKeys(stateDir) {
  const file = path.join(stateDir, 'vapid.json');
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const keys = webpush.generateVAPIDKeys();
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(keys, null, 2), { mode: 0o600 });
  return keys;
}

export function createPush({ stateDir, port, log = console.log }) {
  fs.mkdirSync(stateDir, { recursive: true });
  const keys = ensureKeys(stateDir);
  webpush.setVapidDetails(SUBJECT, keys.publicKey, keys.privateKey);

  const storeFile = path.join(stateDir, 'push.json');
  let subs = [];
  try { subs = JSON.parse(fs.readFileSync(storeFile, 'utf8')).subs || []; } catch { subs = []; }

  const save = () => {
    fs.writeFileSync(storeFile, JSON.stringify({ subs }, null, 2), { mode: 0o600 });
  };

  const publicKey = () => keys.publicKey;

  // копия домашних заданий с клиента: нужна только для текста рассылки,
  // приходит лишь при включённых уведомлениях и живёт в записи подписки
  const HW_MAX = 300;
  const HW_TEXT = 300;

  function normHomework(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const it of list.slice(0, HW_MAX)) {
      if (!it || typeof it !== 'object') continue;
      const date = String(it.date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const n = Number(it.n);
      if (!Number.isFinite(n)) continue;
      const name = String(it.name || '').trim().slice(0, 120);
      const text = String(it.text || '').trim().slice(0, HW_TEXT);
      if (!name || !text) continue;
      out.push({ date, n, name, text, done: Boolean(it.done) });
    }
    return out;
  }

  function setHomework(endpoint, list) {
    const sub = subs.find((x) => x.endpoint === endpoint);
    if (!sub) return { ok: false, error: 'нет такой подписки' };
    sub.homework = normHomework(list);
    save();
    log(`push: задания для ${endpoint.slice(-12)} — ${sub.homework.length}`);
    return { ok: true, count: sub.homework.length };
  }

  function subscribe(body) {
    if (!body || !body.subscription?.endpoint) throw new Error('нет subscription.endpoint');
    const sub = body.subscription;
    const groups = (body.groups || []).map(String).filter((g) => /^\d+$/.test(g)).slice(0, 10);
    const time = /^\d{2}:\d{2}$/.test(body.time || '') ? body.time : '19:00';
    const tz = body.tz || 'Asia/Yekaterinburg';
    const entry = {
      endpoint: sub.endpoint,
      keys: sub.keys || {},
      groups,
      time,
      tz,
      notifyEmpty: Boolean(body.notifyEmpty),
      homework: normHomework(body.homework),
      created: new Date().toISOString(),
      lastSent: '',
    };
    const i = subs.findIndex((s) => s.endpoint === sub.endpoint);
    if (i >= 0) subs[i] = { ...subs[i], ...entry };
    else subs.push(entry);
    save();
    log(`push: подписка ${i >= 0 ? 'обновлена' : 'добавлена'} (${groups.length} групп, ${time} ${tz})`);
    return { ok: true, count: subs.length };
  }

  function unsubscribe(endpoint) {
    const before = subs.length;
    subs = subs.filter((s) => s.endpoint !== endpoint);
    save();
    return { ok: true, removed: before - subs.length };
  }

  function status(endpoint) {
    const s = subs.find((x) => x.endpoint === endpoint);
    return s ? { subscribed: true, time: s.time, tz: s.tz, groups: s.groups } : { subscribed: false };
  }

  async function fetchPage(groupId) {
    const url = `http://127.0.0.1:${port}/api/schedule?who=1&what=1&filial=1&mode=full&group=${groupId}`;
    const res = await fetch(url, { headers: { 'User-Agent': 'osu-schedule-push' } });
    if (!res.ok) throw new Error(`schedule ${groupId}: HTTP ${res.status}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    return new TextDecoder('koi8-r').decode(buf);
  }

  async function send(sub, payload) {
    try {
      const res = await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: sub.keys },
        JSON.stringify(payload),
        { TTL: 12 * 3600 },
      );
      log(`push: отправлено ${sub.endpoint.slice(-12)} → HTTP ${res?.statusCode || 201} («${payload.title}»)`);
      return true;
    } catch (e) {
      if (e?.statusCode === 404 || e?.statusCode === 410) {
        log(`push: подписка устарела (${e.statusCode}), удаляю`);
        subs = subs.filter((s) => s.endpoint !== sub.endpoint);
        save();
      } else {
        log(`push: ошибка отправки ${e?.statusCode || ''} ${e?.body || e?.message || e}`);
      }
      return false;
    }
  }

  async function digestFor(sub, iso) {
    const times = new Map();
    const merged = new Map();
    const names = [];
    for (const gid of sub.groups) {
      try {
        const html = await fetchPage(gid);
        const parsed = parseScheduleHtml(html);
        const pairs = parsed.days.get(iso) || [];
        // название группы — выбранный пункт в селекте групп
        const gmatch = html.match(/<option selected value='\d+'[^>]*>([^<]+)<\/option>\s*<\/select>/)
          || html.match(/fast-links"><li><a[^>]*>([^<]+)<\/a>/);
        const gname = gmatch ? gmatch[1].trim() : '';
        for (const [n, t] of parsed.times) times.set(n, t);
        for (const p of pairs) merged.set(`${p.pare}|${p.name}|${p.room}`, p);
        if (gname) names.push(gname);
      } catch (e) {
        log(`push: не смог получить расписание группы ${gid}: ${e.message}`);
      }
    }
    const pairs = [...merged.values()].sort((a, b) => a.pare - b.pare);
    const msg = buildMessage(iso, times, pairs, [...new Set(names)]);
    return { ...msg, groupId: sub.groups[0] };
  }

  /** Дописывает к сводке незакрытые задания на этот день (не более 5 строк). */
  function withHomework(digest, sub, iso) {
    const items = (sub.homework || []).filter((h) => h.date === iso && !h.done).slice(0, 5);
    if (!items.length) return digest;
    const lines = items.map((h) => {
      const text = h.text.length > 60 ? `${h.text.slice(0, 58)}…` : h.text;
      return `• ${h.name}: ${text}`;
    });
    const more = (sub.homework || []).filter((h) => h.date === iso && !h.done).length - items.length;
    if (more > 0) lines.push(`и ещё ${more}…`);
    return {
      ...digest,
      body: `${digest.body}\n\nДомашка:${'\n'}${lines.join('\n')}`,
    };
  }

  /** Текст рассылки без отправки — чтобы проверять сборку сообщения, не гоняя реальные push. */
  async function preview(body = {}) {
    const groups = (body.groups || []).map(String).filter((g) => /^\d+$/.test(g)).slice(0, 10);
    const tz = body.tz || 'Asia/Yekaterinburg';
    const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '')
      ? body.date
      : addDaysIso(isoInTz(new Date(), tz), 1);
    if (!groups.length) return { title: 'нет групп', body: '', empty: true, date };
    const fake = { groups, tz, homework: normHomework(body.homework) };
    const digest = withHomework(await digestFor(fake, date), fake, date);
    return {
      title: digest.title, body: digest.body, empty: digest.empty, date,
      url: `/g/${groups[0]}?d=${date}`,
    };
  }

  async function tick() {
    const now = new Date();
    for (const sub of subs) {
      const today = isoInTz(now, sub.tz);
      if (sub.lastSent === today) continue;
      // окно в 2 часа: если сервер перезапускался или тик проспал минуту — всё равно отправим
      const [th, tm] = sub.time.split(':').map(Number);
      const [nh, nm] = hhmmInTz(now, sub.tz).split(':').map(Number);
      const lag = (nh * 60 + nm) - (th * 60 + tm);
      if (lag < 0 || lag > 120) continue;
      if (!sub.groups.length) continue;

      const tomorrow = addDaysIso(today, 1);
      const digest = withHomework(await digestFor(sub, tomorrow), sub, tomorrow);
      if (digest.empty && !sub.notifyEmpty) {
        sub.lastSent = today;
        save();
        continue;
      }
      const ok = await send(sub, {
        title: digest.title,
        body: digest.body,
        url: `/g/${digest.groupId}?d=${tomorrow}`,
        tag: `osu-${tomorrow}`,
      });
      if (ok) {
        sub.lastSent = today;
        save();
        log(`push: отправлено ${sub.endpoint.slice(-12)} (${digest.title})`);
      }
    }
  }

  async function sendTest(endpoint) {
    const sub = subs.find((s) => s.endpoint === endpoint) || subs[0];
    if (!sub) return { ok: false, error: 'нет подписок' };
    const ok = await send(sub, {
      title: 'Проверка уведомлений',
      body: `Так будет выглядеть вечернее сообщение о занятиях.\nКаждый день в ${sub.time} (${sub.tz}).`,
      url: '/settings',
      tag: 'osu-test',
    });
    return { ok, sent: subs.length };
  }

  let timer = null;
  function start() {
    if (timer) return;
    timer = setInterval(() => { tick().catch((e) => log(`push: tick ${e.message}`)); }, 30_000);
    timer.unref?.();
    log(`push: планировщик запущен (подписок: ${subs.length})`);
  }

  return {
    publicKey, subscribe, unsubscribe, status, start, tick, sendTest,
    setHomework, preview,
    stats: () => ({ subs: subs.length }),
  };
}
