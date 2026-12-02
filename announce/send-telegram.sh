#!/usr/bin/env bash
# Отправка анонса в Telegram: два альбома (вертикальные и квадратные слайды) и два ролика.
#
# Telegram из РФ напрямую недоступен — идём через локальный Hiddify (127.0.0.1:12334).
# Токен берётся из ~/.hermes/.env, в вывод не попадает.
#
#   ./announce/send-telegram.sh                        # два альбома + два ролика со звуком
#   ./announce/send-telegram.sh "" silent              # только ролики без звука
#   ./announce/send-telegram.sh "" short               # только короткие ролики без звука
set -euo pipefail

CHAT="${1:-$(grep -m1 '^TELEGRAM_HOME_CHANNEL=' "$HOME/.hermes/.env" | cut -d= -f2- | tr -d '"')}"
WHAT="${2:-all}"        # all | silent
TOKEN="$(grep -m1 '^TELEGRAM_BOT_TOKEN=' "$HOME/.hermes/.env" | cut -d= -f2- | tr -d '"')"
PROXY="${PROXY:-http://127.0.0.1:12334}"
DIR="$(cd "$(dirname "$0")" && pwd)"
API="https://api.telegram.org/bot${TOKEN}"

[ -n "$CHAT" ] && [ -n "$TOKEN" ] || { echo "нет chat_id или токена" >&2; exit 2; }

send_album() {
  local prefix="$1" caption="$2"
  local media args=()
  media=$(python3 - "$prefix" "$caption" <<'PY'
import json, sys
prefix, caption = sys.argv[1], sys.argv[2]
items = []
for i in range(1, 7):
    item = {"type": "photo", "media": f"attach://p{i}"}
    if i == 1 and caption:
        item["caption"] = caption
    items.append(item)
print(json.dumps(items, ensure_ascii=False))
PY
)
  for i in 1 2 3 4 5 6; do
    args+=(-F "p${i}=@${DIR}/${prefix}-${i}.png")
  done
  curl -sS --max-time 180 -x "$PROXY" -X POST "$API/sendMediaGroup" \
    -F "chat_id=${CHAT}" -F "media=${media}" "${args[@]}" \
    | python3 -c "import json,sys; d=json.load(sys.stdin); print('альбом', '$prefix', '→', 'ok, сообщений: '+str(len(d['result'])) if d.get('ok') else d)"
}

send_video() {
  local file="$1" caption="$2" w="$3" h="$4"
  curl -sS --max-time 300 -x "$PROXY" -X POST "$API/sendVideo" \
    -F "chat_id=${CHAT}" -F "video=@${DIR}/${file}" \
    -F "caption=${caption}" -F "width=${w}" -F "height=${h}" \
    -F "supports_streaming=true" \
    | python3 -c "import json,sys; d=json.load(sys.stdin); print('видео', '$file', '→', 'ok, id '+str(d['result']['message_id']) if d.get('ok') else d)"
}

if [ "$WHAT" = "short" ]; then
  send_video "osu-anons-1080x1350-short-silent.mp4" "Короткая версия без звука — 13 секунд, 1080×1350: обложка → поиск → цвета → установка." 1080 1350
  send_video "osu-anons-1080x1080-short-silent.mp4" "Короткая версия без звука, квадрат 1080×1080." 1080 1080
elif [ "$WHAT" = "silent" ]; then
  send_video "osu-anons-1080x1350-silent.mp4" "Тот же ролик без звука — 1080×1350, 33 секунды." 1080 1350
  send_video "osu-anons-1080x1080-silent.mp4" "Без звука, квадрат 1080×1080." 1080 1080
else
  send_album "slide" "🎓 Расписание ОГУ — анонс. Вертикальные слайды 1080×1350 для карусели."
  send_album "square" "Квадратные версии тех же слайдов 1080×1080 — для сторис и постов."
  send_video "osu-anons-1080x1350.mp4" "Ролик из этих же слайдов, 33 секунды, музыка своя (сгенерирована, без лицензионных ограничений). 1080×1350" 1080 1350
  send_video "osu-anons-1080x1080.mp4" "Тот же ролик в квадрате 1080×1080." 1080 1080
fi

echo "готово, чат ${CHAT}"
