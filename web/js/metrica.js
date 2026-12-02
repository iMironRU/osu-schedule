/* ============================================================
   metrica.js — Яндекс.Метрика для SPA
   ============================================================
   Счётчик задаётся в config.js: window.OSU_CONFIG.metrika = 12345678
   Пока там 0 — скрипт делает ровно ничего (ни запроса, ни cookie).

   Почему не обычная вставка из кабинета: приложение одностраничное, и
   стандартный сниппет считает только первый экран. Здесь:
     • init один раз с defer (не тормозит загрузку), clickmap/trackLinks/
       accurateTrackBounce/webvisor;
     • trackHash выключен — адреса у нас без решётки, ходы отдаём сами;
     • window.osuHit(path, title) — вызов из роутера на каждую смену экрана.

   Отказ от статистики: localStorage.osu.analyticsOff = '1' (галочка в
   настройках) — тогда тег вообще не загружается.
   ============================================================ */
(function () {
  'use strict';

  var cfg = window.OSU_CONFIG || {};
  var id = Number(cfg.metrika || 0);
  if (!id || !/^\d+$/.test(String(id))) return;

  try {
    if (localStorage.getItem('osu.analyticsOff') === '1') return;
  } catch (e) { /* приватный режим — считаем, что статистика разрешена */ }

  // стандартный загрузчик Метрики (без синхронной вставки в разметку)
  (function (m, e, t, r, i, k, a) {
    m[i] = m[i] || function () { (m[i].a = m[i].a || []).push(arguments); };
    m[i].l = 1 * new Date();
    for (var j = 0; j < document.scripts.length; j++) {
      if (document.scripts[j].src === r) return;
    }
    k = e.createElement(t); a = e.getElementsByTagName(t)[0];
    k.async = 1; k.src = r; a.parentNode.insertBefore(k, a);
  })(window, document, 'script', 'https://mc.yandex.ru/metrika/tag.js', 'ym');

  window.ym = window.ym || function () { (window.ym.a = window.ym.a || []).push(arguments); };

  try {
    window.ym(id, 'init', {
      clickmap: true,
      trackLinks: true,
      accurateTrackBounce: true,
      // вебвизор выключен в самом счётчике: записи сессий тут не нужны,
      // включать только вместе с настройкой счётчика в кабинете
      webvisor: false,
      trackHash: false,
      defer: true,
      ecommerce: false,
    });
  } catch (e) { /* счётчик не должен ломать приложение */ }

  var last = '';
  window.osuHit = function (path, title) {
    var p = path || (location.pathname + location.search);
    if (p === last) return;
    last = p;
    try { window.ym(id, 'hit', p, { title: title || document.title }); } catch (e) { /* молча */ }
  };

  // первый экран тоже считаем явно: init без trackHash сам hit не отправит
  if (document.readyState === 'complete') window.osuHit();
  else window.addEventListener('load', function () { window.osuHit(); }, { once: true });
})();
