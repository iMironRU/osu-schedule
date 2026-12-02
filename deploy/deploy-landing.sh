#!/usr/bin/env bash
# Выкладка лендинга на schedule.imiron.ru (статичный Hestia-домен, без Node).
#
#   ./deploy/deploy-landing.sh
#
# Требуется: домен уже создан в Hestia с Let's Encrypt и форсом HTTPS
# (v-add-web-domain admin schedule.imiron.ru + v-add-letsencrypt-domain + v-add-web-domain-ssl-force).
set -euo pipefail

HOST="${HOST:-hub}"
DIR="/home/admin/web/schedule.imiron.ru/public_html"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

[ -f landing/index.html ] || { echo "нет landing/index.html" >&2; exit 2; }

rsync -az --delete \
  --exclude '.DS_Store' \
  landing/ "$HOST:$DIR/"

ssh "$HOST" "chown -R admin:admin '$DIR' && find '$DIR' -type f -exec chmod 644 {} + && find '$DIR' -type d -exec chmod 755 {} +"

echo "→ проверка:"
curl -sS -o /dev/null -w "  https://schedule.imiron.ru/ → %{http_code}\n" --max-time 15 https://schedule.imiron.ru/
