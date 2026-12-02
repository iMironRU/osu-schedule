#!/usr/bin/env bash
# Создание A-записей в зоне imiron.ru (Selectel DNS API v2)
set -euo pipefail
source ~/.config/selectel/dns.env

TOKEN_FILE=~/.config/selectel/dns.token
if [[ ! -s $TOKEN_FILE ]] || [[ $(( $(date +%s) - $(stat -f %m $TOKEN_FILE) )) -gt 79200 ]]; then
  curl -sS -i --http1.1 -XPOST -H 'Content-Type: application/json' \
    -d "{\"auth\":{\"identity\":{\"methods\":[\"password\"],\"password\":{\"user\":{\"name\":\"$SELECTEL_SERVICE_USER\",\"domain\":{\"name\":\"$SELECTEL_ACCOUNT\"},\"password\":\"$SELECTEL_PASSWORD\"}}},\"scope\":{\"project\":{\"name\":\"$SELECTEL_PROJECT\",\"domain\":{\"name\":\"$SELECTEL_ACCOUNT\"}}}}}" \
    https://cloud.api.selcloud.ru/identity/v3/auth/tokens \
    | awk 'tolower($1)=="x-subject-token:"{print $2}' | tr -d '\r' > "$TOKEN_FILE"
fi
TOKEN=$(cat "$TOKEN_FILE")
echo "token: ${#TOKEN} символов"

API=https://api.selectel.ru/domains/v2
ZONE_ID=$(curl -sS --http1.1 -H "X-Auth-Token: $TOKEN" "$API/zones?limit=100" \
  | python3 -c 'import sys,json; d=json.load(sys.stdin); print(next(z["id"] for z in d["result"] if z["name"].rstrip(".")=="imiron.ru"))')
echo "zone imiron.ru = $ZONE_ID"

add_a() {
  local name=$1 ip=$2
  echo "--- $name → $ip"
  local existing
  existing=$(curl -sS --http1.1 -H "X-Auth-Token: $TOKEN" \
    "$API/zones/$ZONE_ID/rrset?name=$name.imiron.ru.&rrset_types=A" \
    | python3 -c 'import sys,json; d=json.load(sys.stdin); r=[x for x in d["result"] if x["type"]=="A"]; print(r[0]["id"] if r else "")')
  if [[ -n $existing ]]; then
    echo "    уже есть (id $existing), обновляю"
    curl -sS --http1.1 -o /dev/null -w '    HTTP %{http_code}\n' -X PATCH -H "X-Auth-Token: $TOKEN" -H 'Content-Type: application/json' \
      -d "{\"ttl\":300,\"records\":[{\"content\":\"$ip\",\"disabled\":false}],\"comment\":\"osu-schedule\"}" \
      "$API/zones/$ZONE_ID/rrset/$existing"
  else
    curl -sS --http1.1 -o /dev/null -w '    HTTP %{http_code}\n' -X POST -H "X-Auth-Token: $TOKEN" -H 'Content-Type: application/json' \
      -d "{\"name\":\"$name.imiron.ru.\",\"ttl\":300,\"type\":\"A\",\"records\":[{\"content\":\"$ip\",\"disabled\":false}],\"comment\":\"osu-schedule\"}" \
      "$API/zones/$ZONE_ID/rrset"
  fi
}

add_a osu.schedule 82.148.245.97
add_a schedule 82.148.245.97

echo "--- проверка"
curl -sS --http1.1 -H "X-Auth-Token: $TOKEN" "$API/zones/$ZONE_ID/rrset?limit=100&search=schedule" \
  | python3 -c 'import sys,json; d=json.load(sys.stdin); [print("   ", r["name"], r["type"], [c["content"] for c in r["records"]]) for r in d["result"] if "schedule" in r["name"]]'
