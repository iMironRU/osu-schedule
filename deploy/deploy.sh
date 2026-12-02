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
  server.mjs package.json web "$HOST:$DIR/"

ssh "$HOST" "chown -R osuapp:osuapp $DIR && systemctl restart osu-schedule && sleep 2 && systemctl is-active osu-schedule"
echo "✔ выложено: https://osu.schedule.imiron.ru  (версия $COMMIT$DIRTY)"
