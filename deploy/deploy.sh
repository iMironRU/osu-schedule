#!/usr/bin/env bash
# Сборка и выкладка приложения на хаб.
#   ./deploy/deploy.sh
# Пишет web/build.json (коммит + дата сборки) и синхронизирует файлы.
set -euo pipefail

cd "$(dirname "$0")/.."
HOST=${HOST:-hub}
DIR=${DIR:-/opt/osu-schedule}

COMMIT=$(git rev-parse --short HEAD)
BRANCH=$(git rev-parse --abbrev-ref HEAD)
DATE=$(date +%Y-%m-%dT%H:%M:%S%z)
DIRTY=""
if [[ -n $(git status --porcelain --untracked-files=no) ]]; then DIRTY="-dirty"; fi

mkdir -p web
printf '{"commit":"%s%s","branch":"%s","date":"%s"}\n' "$COMMIT" "$DIRTY" "$BRANCH" "$DATE" > web/build.json
echo "→ версия $COMMIT$DIRTY ($BRANCH), $DATE"

rsync -az --delete \
  --exclude '.cache' --exclude 'recon' --exclude '.git' --exclude 'scraper' \
  --exclude 'node_modules' --exclude 'state' \
  server.mjs package.json web server "$HOST:$DIR/"

# юнит держим в синхроне с репозиторием
scp -q deploy/osu-schedule.service "$HOST:/etc/systemd/system/osu-schedule.service"
ssh "$HOST" "systemctl daemon-reload"

# зависимости сервера (web-push) ставим на месте
ssh "$HOST" "cd $DIR && npm install --omit=dev --no-audit --no-fund --silent >/dev/null 2>&1 || true
  mkdir -p $DIR/state && chown -R osuapp:osuapp $DIR
  systemctl restart osu-schedule && sleep 2 && systemctl is-active osu-schedule"
echo "✔ выложено: https://osu.schedule.imiron.ru  (версия $COMMIT$DIRTY)"
