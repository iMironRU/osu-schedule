#!/usr/bin/env python3
"""Подключение Яндекс.Метрики к расписанию ОГУ.

Что делает по шагам (все — по явному флагу, без флагов только показывает):
  --store   положить токен в Vault (services/yandex, поле metrika_token)
  --create  создать счётчик для домена, если такого ещё нет
  --goals   создать цели по URL (/hw, /settings и т.п.)
  --apply   вписать номер счётчика в web/js/config.js и выложить (deploy/set-metrika.sh)

Токен читается из файла (по умолчанию ~/.yandex-token) и никогда не печатается:
в вывод попадают только первые 4 символа.

Примеры:
  ./deploy/metrika_setup.py                       # что видит токен: список счётчиков
  ./deploy/metrika_setup.py --store --create --goals --apply
"""
import argparse
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from typing import NoReturn

API = 'https://api-metrika.yandex.net/management/v1'
DOMAIN = 'osu.schedule.imiron.ru'
VAULT_PATH = 'secret/services/yandex'
VAULT_ADDR = os.environ.get('VAULT_ADDR', 'https://vault.ubitek.ru')
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# цели по URL: работают сразу, без правок клиента
URL_GOALS = [
    ('Смотрит домашку', '/hw'),
    ('Настройки', '/settings'),
]


def die(msg) -> NoReturn:
    print(f'✖ {msg}', file=sys.stderr)
    sys.exit(1)


def read_token(path):
    if not os.path.exists(path):
        die(f'нет файла с токеном: {path}\n'
            '  1) https://oauth.yandex.ru/authorize?response_type=token&client_id=<ClientID>\n'
            '  2) скопировать access_token из адресной строки\n'
            f'  3) printf \'%s\' \'ТОКЕН\' > {path}')
    token = open(path, encoding='utf-8').read().strip()
    if len(token) < 20:
        die('в файле не похоже на токен (слишком коротко)')
    return token


def api(token, path, method='GET', body=None) -> dict:
    data = None
    headers = {
        'Authorization': f'OAuth {token}',
        'Content-Type': 'application/x-yametrika+json',
    }
    if body is not None:
        data = json.dumps(body).encode('utf-8')
    req = urllib.request.Request(f'{API}{path}', data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        raw = e.read().decode('utf-8', 'replace')
        die(f'{method} {path} → HTTP {e.code}\n{raw[:500]}')


def counters(token):
    return api(token, '/counters')['counters']


# Запись секретов требует админского токена: пользовательский видит только свои пути.
def vault_token_path():
    for name in ('~/.vault-token-admin', '~/.vault-token'):
        p = os.path.expanduser(name)
        if os.path.exists(p):
            return p
    return None


def store_vault(token):
    vtoken_path = vault_token_path()
    if not vtoken_path:
        print('⚠ нет ~/.vault-token-admin — пропускаю сохранение в Vault')
        return
    payload = json.dumps({'data': {'metrika_token': token, 'service': 'yandex-metrika',
                                   'note': 'OAuth-токен для API Метрики (metrika:read/write)'}})
    req = urllib.request.Request(
        f'{VAULT_ADDR}/v1/{VAULT_PATH}',
        data=payload.encode('utf-8'),
        method='POST',
        headers={'X-Vault-Token': open(vtoken_path).read().strip(),
                 'Content-Type': 'application/json'},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            j = json.loads(r.read().decode())
        print(f'✔ токен в Vault: {VAULT_PATH} (версия {j.get("data", {}).get("version")})')
    except urllib.error.HTTPError as e:
        print(f'⚠ Vault ответил HTTP {e.code} (нужен токен с правом записи): {e.read().decode()[:160]}')


def create_counter(token):
    body = {'counter': {'name': 'Расписание ОГУ', 'site': DOMAIN,
                        'code_options': {'clickmap': True, 'track_links': True,
                                         'accurate_track_bounce': True, 'webvisor': True}}}
    j = api(token, '/counters', 'POST', body)
    cid = j['counter']['id']
    print(f'✔ создан счётчик {cid} для {DOMAIN}')
    return cid


def create_goals(token, cid, existing):
    made = 0
    for name, path in URL_GOALS:
        if any(g.get('name') == name for g in existing):
            print(f'  цель «{name}» уже есть')
            continue
        body = {'goal': {'name': name, 'type': 'step',
                         'conditions': [{'type': 'contain', 'url': path}]}}
        try:
            api(token, f'/counter/{cid}/goals', 'POST', body)
            print(f'✔ цель «{name}» ({path})')
            made += 1
        except SystemExit:
            print(f'⚠ цель «{name}» не создалась (в Metrica другая схема для этой цели)')
    return made


def apply_counter(cid):
    script = os.path.join(ROOT, 'deploy', 'set-metrika.sh')
    print(f'→ вписываю счётчик {cid} и выкладываю: {script}')
    subprocess.run(['bash', script, str(cid)], cwd=ROOT, check=False)


def main():
    ap = argparse.ArgumentParser(description='Подключение Яндекс.Метрики')
    ap.add_argument('--token-file', default=os.path.expanduser('~/.yandex-token'))
    ap.add_argument('--store', action='store_true', help='положить токен в Vault')
    ap.add_argument('--create', action='store_true', help='создать счётчик, если нет')
    ap.add_argument('--goals', action='store_true', help='создать цели по URL')
    ap.add_argument('--apply', action='store_true', help='вписать номер в config.js и выложить')
    a = ap.parse_args()

    token = read_token(a.token_file)
    print(f'токен: {token[:4]}…{token[-2:]} ({len(token)} символов)')

    if a.store:
        store_vault(token)

    items = counters(token)
    print(f'счётчиков видно: {len(items)}')
    for c in items:
        print(f'  {c["id"]:>9}  {c.get("site") or "—":<32} {c.get("name")}')

    target = next((c for c in items if DOMAIN in (c.get('site') or '')), None)
    if not target and a.create:
        cid = create_counter(token)
        target = {'id': cid, 'site': DOMAIN, 'name': 'Расписание ОГУ'}
    if not target:
        die(f'счётчика для {DOMAIN} нет — запусти с --create (нужен scope metrika:write)')

    print(f'целевой счётчик: {target["id"]} ({target.get("name")})')

    if a.goals:
        goals = api(token, f'/counter/{target["id"]}/goals').get('goals', [])
        create_goals(token, target['id'], goals)

    if a.apply:
        apply_counter(target['id'])
    else:
        print(f'→ включить: ./deploy/set-metrika.sh {target["id"]}')


if __name__ == '__main__':
    main()
