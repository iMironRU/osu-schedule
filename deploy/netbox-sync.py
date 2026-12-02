#!/usr/bin/env python3
"""Фиксация деплоя osu.schedule.imiron.ru в NetBox (устройство, сервис, DNS, журнал)."""
import json
import subprocess

TOKEN = open('/Users/mal/.netbox-token').read().strip()
BASE = 'https://netbox.send2me.ru/api'
HDR = ['-H', f'Authorization: Token {TOKEN}', '-H', 'Content-Type: application/json']


def call(method, path, payload=None):
    cmd = ['curl', '-sS', '--http1.1', '-X', method, *HDR, BASE + path]
    if payload is not None:
        cmd += ['-d', json.dumps(payload, ensure_ascii=False)]
    out = subprocess.run(cmd, capture_output=True, text=True).stdout
    try:
        return json.loads(out) if out.strip() else {}
    except json.JSONDecodeError:
        return {'_raw': out[:300]}


DEV = 78
DATE = '02.12.2026'

# ---------------------------------------------------------------- зона imiron.ru
zones = call('GET', '/plugins/netbox-dns/zones/?limit=100')['results']
zone = next(z for z in zones if z['name'] == 'imiron.ru')
print('зона imiron.ru:', zone['id'], '| записей:', zone.get('record_count'))

existing = call('GET', f"/plugins/netbox-dns/records/?zone_id={zone['id']}&limit=200")['results']
have = {(r['name'], r['type']) for r in existing}
print('записей в NetBox:', len(existing))

for name in ('osu.schedule', 'schedule'):
    if (name, 'A') in have:
        print(f'  {name}.A — уже есть')
        continue
    r = call('POST', '/plugins/netbox-dns/records/', {
        'zone': zone['id'], 'name': name, 'type': 'A',
        'value': '82.148.245.97', 'ttl': 300,
        'description': 'osu-schedule: приложение (osu.) и каталог вузов (schedule.)',
    })
    print('  создана запись', name, 'A', '→', r.get('value', r))

# ---------------------------------------------------------------- устройство 78
dev = call('GET', f'/dcim/devices/{DEV}/')
old_comments = dev.get('comments') or ''
add = (f'\n\n{DATE}: введён в строй как хостинг расписаний вузов — '
       f'osu.schedule.imiron.ru (PWA + прокси к osu.ru, Node 22, systemd osu-schedule, '
       f'порт 127.0.0.1:5180, nginx-шаблон Hestia osu-node, LE). '
       f'Каталог вузов schedule.imiron.ru — DNS заведён, приложение в разработке.')
comments = (old_comments + add)[:2000]
r = call('PATCH', f'/dcim/devices/{DEV}/', {'status': 'active', 'comments': comments})
print('устройство 78 → status:', r.get('status'))

# ---------------------------------------------------------------- сервис
print('сервисы сейчас:', [s['name'] for s in call('GET', f'/ipam/services/?device_id={DEV}')['results']])
svc = call('POST', '/ipam/services/', {
    'parent_object_type': 'dcim.device', 'parent_object_id': DEV,
    'name': 'osu-schedule', 'protocol': 'tcp', 'ports': [5180],
    'description': 'Расписание вузов (PWA) + прокси к osu.ru; наружу через nginx https://osu.schedule.imiron.ru',
})
print('сервис:', svc.get('name'), svc.get('ports'), svc.get('_raw', ''))

# ---------------------------------------------------------------- журналы
for text in [
    f'{DATE}: развёрнуто приложение расписания (osu-schedule) — https://osu.schedule.imiron.ru. '
    'Node 22 в /opt/node, код в /opt/osu-schedule (пользователь osuapp), systemd-юнит osu-schedule, '
    'порт 127.0.0.1:5180, кэш прокси /opt/osu-schedule/.cache. '
    'В HestiaCP создан домен osu.schedule.imiron.ru с шаблоном nginx «osu-node» (proxy → 5180), '
    'сертификат Let\'s Encrypt, включён принудительный HTTPS.',
]:
    j = call('POST', '/extras/journal-entries/', {
        'assigned_object_type': 'dcim.device', 'assigned_object_id': DEV,
        'kind': 'success', 'comments': text,
    })
    print('журнал 78:', j.get('id', j))

j = call('POST', '/extras/journal-entries/', {
    'assigned_object_type': 'dcim.device', 'assigned_object_id': 24,
    'kind': 'danger',
    'comments': f'{DATE}: проверен доступ — хост не отвечает: ICMP 100% loss, порты 22/80/443/8443/'
                '2222-2225/3000/8006 закрыты и с рабочей машины, и с entry-VPS 193.233.216.219. '
                'PTR 190383.simplecloud.ru. CNAME/alias «hub» и xui.send2me.ru уже указывают на '
                '82.148.245.97 (VPS Hub-Hestia), то есть узел де-факто выведен. '
                'Новые сервисы на него не планируются.',
})
print('журнал 24:', j.get('id', j))
