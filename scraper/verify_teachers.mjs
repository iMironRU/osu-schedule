#!/usr/bin/env node
/**
 * Проверка сопоставления преподавателей: страница на osu.ru должна вести
 * на тот же pref id, что и расписание.
 *
 * Запуск: node scraper/verify_teachers.mjs web/data/index.json 60
 */
import { readFileSync } from 'node:fs';

const dec = new TextDecoder('koi8-r');

function argAt(i, fallback) {
  return process.argv[i] || fallback;
}

const path = argAt(2, 'web/data/index.json');
const n = Number(argAt(3, 40));

const data = JSON.parse(readFileSync(path, 'utf8'));
const pool = data.teachers.filter((t) => t.siteUrl);

// детерминированная выборка без Math.random: шаг по массиву
const step = Math.max(1, Math.floor(pool.length / n));
const sample = [];
for (let i = 0; i < pool.length && sample.length < n; i += step) sample.push(pool[i]);

async function check(t) {
  try {
    const res = await fetch(t.siteUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    const html = dec.decode(new Uint8Array(await res.arrayBuffer()));
    const m = html.match(/prep=(\d+)&amp;who=2/);
    return { id: t.id, real: m ? m[1] : null, name: t.fullName || t.name, url: t.siteUrl };
  } catch (e) {
    return { id: t.id, real: `ERR ${e.message}`, name: t.fullName || t.name, url: t.siteUrl };
  }
}

const results = [];
for (let i = 0; i < sample.length; i += 4) {
  const batch = sample.slice(i, i + 4);
  results.push(...(await Promise.all(batch.map(check))));
}

const ok = results.filter((r) => r.id === r.real);
const bad = results.filter((r) => r.id !== r.real);
console.log(`всего со страницей: ${pool.length}; проверено ${results.length}; совпало ${ok.length}; не совпало ${bad.length}`);
for (const r of bad.slice(0, 10)) console.log('MISMATCH', r);
process.exit(bad.length ? 1 : 0);
