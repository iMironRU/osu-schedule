#!/usr/bin/env bash
# Вписать номер счётчика Яндекс.Метрики и выложить приложение.
#
#   ./deploy/set-metrika.sh 12345678
#   ./deploy/set-metrika.sh 0          # выключить
#
# Номер счётчика виден в кабинете metrica.yandex.ru (список счётчиков) или в коде
# страницы как ym(<номер>, 'init', …).
set -euo pipefail

ID="${1:-}"
if ! [[ "$ID" =~ ^[0-9]+$ ]]; then
  echo "нужен номер счётчика: ./deploy/set-metrika.sh 12345678 (0 — выключить)" >&2
  exit 2
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

sed -i.bak -E "s/^  metrika: [0-9]+,/  metrika: ${ID},/" web/js/config.js
rm -f web/js/config.js.bak
grep -E "^  metrika:" web/js/config.js

git add web/js/config.js
git -c user.name="mal" -c user.email="mal@local" commit -q -m "Метрика: счётчик ${ID:-выключен}" || echo "изменений нет"
git pull --rebase -q origin main || true
git push -q origin main || true

./deploy/deploy.sh

echo
if [ "$ID" = "0" ]; then
  echo "Статистика выключена."
else
  echo "Проверка: откройте сайт и посмотрите запросы к mc.yandex.ru, либо"
  echo "  curl -s https://osu.schedule.imiron.ru/js/config.js | grep metrika"
fi
