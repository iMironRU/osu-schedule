#!/usr/bin/env python3
"""Сбор справочников ОГУ для PWA.

Собирает статические JSON-справочники (группы, преподаватели, аудитории,
корпуса, контакты деканатов) с сайта www.osu.ru.

Расписания НЕ собираются здесь: приложение тянет их напрямую с osu.ru
(у сайта открыт CORS: Access-Control-Allow-Origin: *), а сервис-воркер
кэширует на устройстве.

Запуск:  python3 scraper/build_data.py [--out web/data]
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

BASE = "http://www.osu.ru"
SCHED = BASE + "/pages/schedule/"
AJAX = BASE + "/pages/schedule/index.php"
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/122 Safari/537.36")
SLEEP = 0.25          # пауза между запросами, чтобы не грузить сайт
POTOKS = [2026, 2025, 2024, 2023, 2022, 2021]
POTOK_LABEL = {2026: "1 курс", 2025: "2 курс", 2024: "3 курс",
               2023: "4 курс", 2022: "5 курс", 2021: "6 курс"}
CACHE = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".cache")


# ---------------------------------------------------------------- fetching
def _get(url, data=None, ajax=False, tries=3, koi=False):
    headers = {"User-Agent": UA, "Accept-Language": "ru"}
    if ajax:
        headers["X-Requested-With"] = "XMLHttpRequest"
    if data:
        body = urllib.parse.urlencode(data, encoding="koi8-r" if koi else "utf-8").encode()
    else:
        body = None
    last = None
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, data=body, headers=headers)
            with urllib.request.urlopen(req, timeout=40) as r:
                return r.read().decode("koi8-r", errors="replace")
        except Exception as e:      # noqa: BLE001 — сеть бывает любой
            last = e
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"GET {url} failed: {last}")


def cached(key, producer):
    """Кэш сырых ответов — чтобы пересборка не дёргала сайт заново."""
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, key + ".html")
    if os.path.exists(path):
        return open(path, encoding="utf-8").read()
    text = producer()
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    time.sleep(SLEEP)
    return text


def ajax(who, request, **params):
    data = {"who": str(who), "what": "1", "request": request}
    data.update({k: str(v) for k, v in params.items()})
    key = f"ajax_{who}_{request}_" + "_".join(f"{k}-{v}" for k, v in sorted(params.items()))
    return cached(key, lambda: _get(AJAX, data, ajax=True))


LIST_RE = re.compile(
    r"\{\s*'id'\s*:\s*'([^']*)'\s*,\s*'name'\s*:\s*'([^']*)'"
    r"(?:\s*,\s*'title'\s*:\s*'([^']*)')?"
    r"\s*,\s*'params'\s*:\s*'([^']*)'")
LIST_RE2 = re.compile(
    r"\{\s*'id'\s*:\s*'([^']*)'\s*,\s*'title'\s*:\s*'([^']*)'\s*,\s*'name'\s*:\s*'([^']*)'")


def parse_list(text):
    """Разбор ответа ajax: {'list': [{'id','name','title','params'}...]}"""
    out = []
    for m in LIST_RE.finditer(text):
        out.append({"id": m.group(1), "name": m.group(2),
                    "title": m.group(3) or m.group(2), "params": m.group(4)})
    if not out:
        for m in LIST_RE2.finditer(text):
            out.append({"id": m.group(1), "title": m.group(2),
                        "name": m.group(3), "params": ""})
    return out


def unescape_js(s):
    s = s.replace("\\'", "'").replace('\\"', '"')
    return re.sub(r"\s+", " ", s).strip()


# ---------------------------------------------------------------- collect
def collect_faculties(index_html):
    """Факультеты из селекта на странице расписания."""
    faculties = []
    block = index_html[index_html.find("id=\"facult\""):]
    block = block[: block.find("</select>")]
    for m in re.finditer(r"<option[^>]*value='(\d+)'[^>]*title='([^']*)'[^>]*>([^<]*)</option>", block):
        faculties.append({"id": m.group(1), "name": unescape_js(m.group(2)),
                          "short": unescape_js(m.group(3))})
    return faculties


def collect_groups(faculties):
    groups = {}
    for f in faculties:
        for potok in POTOKS:
            text = ajax(1, "group", filial=1, facult=f["id"], potok=potok)
            for item in parse_list(text):
                name = unescape_js(item["name"])
                if not re.search(r"\d", name):
                    continue
                gid = item["id"]
                if gid in groups:
                    continue
                groups[gid] = {"id": gid, "name": name, "facultId": f["id"],
                               "potok": potok, "course": POTOK_LABEL.get(potok, "")}
    return sorted(groups.values(), key=lambda g: (g["facultId"], g["name"]))


def collect_teachers(faculties):
    kafedras, teachers = {}, {}
    for f in faculties:
        text = ajax(2, "kafedra", filial=1, facult=f["id"])
        klist = parse_list(text)
        for k in klist:
            kid = k["id"]
            kafedras.setdefault(kid, {"id": kid, "name": unescape_js(k["name"]),
                                      "title": unescape_js(k["title"]),
                                      "facultId": f["id"]})
        for k in klist:
            ttext = ajax(2, "prep", filial=1, facult=f["id"], kafedra=k["id"])
            for t in parse_list(ttext):
                tid = t["id"]
                if tid in teachers:
                    continue
                teachers[tid] = {"id": tid, "name": unescape_js(t["name"]),
                                 "kafedraId": k["id"], "facultId": f["id"]}
    return list(kafedras.values()), list(teachers.values())


def collect_rooms(index_html):
    # селект корпусов есть только на странице аудиторий (?who=3)
    who3 = cached("who3", lambda: _get(SCHED + "?who=3"))
    korpus_block = who3[who3.find("id=\"korpus\""):]
    kol_end = korpus_block.find("</select>")
    if kol_end > 0:
        korpus_block = korpus_block[:kol_end]
    korpuses = re.findall(r"<option[^>]*value='(\d+)'[^>]*title='([^']*)'", korpus_block)
    rooms = {}
    for kno, ktitle in korpuses:
        stext = ajax(3, "storey", filial=1, korpus=kno)
        for st in parse_list(stext):
            atext = ajax(3, "aud", filial=1, korpus=kno, storey=st["id"])
            for a in parse_list(atext):
                rid = a["id"]
                if not rid or rid in rooms:
                    continue
                storey = int(st["id"]) if st["id"].isdigit() else 0
                rooms[rid] = {"id": rid, "name": unescape_js(a["name"]),
                              "korpus": int(kno), "storey": storey}
    return sorted(rooms.values(), key=lambda r: (r["korpus"], r["name"]))


BUILD_RE = re.compile(r"<tr>(.*?)</tr>", re.S)


def collect_buildings():
    html = cached("campus", lambda: _get("http://abiturient.osu.ru/campus"))
    buildings = []
    for row in BUILD_RE.findall(html):
        cells = re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)
        if len(cells) < 3:
            continue
        no = re.sub(r"<[^>]+>", "", cells[0]).strip()
        if not re.fullmatch(r"\d+", no):
            continue
        facs = [re.sub(r"<[^>]+>", "", x).strip()
                for x in re.findall(r"<a[^>]*>(.*?)</a>", cells[1], re.S)]
        def clean(s):
            s = re.sub(r"<br\s*/?>", ", ", s)
            s = re.sub(r"<[^>]+>", "", s)
            s = s.replace("&#171;", "«").replace("&#187;", "»").replace("&nbsp;", " ")
            return re.sub(r"\s+", " ", s).strip(" ,")
        buildings.append({"no": int(no), "faculties": [f for f in facs if f],
                          "address": clean(cells[2]) or "пр. Победы, 13",
                          "transport": clean(cells[3]) if len(cells) > 3 else ""})
    return buildings


BLOCK_RE = re.compile(
    r"<div class=\"block_title\"><h3>(.*?)</h3></div>\s*<div class=\"block_body\">(.*?)</div>", re.S)


def _text_of(html):
    html = re.sub(r"<br\s*/?>", " ", html)
    html = re.sub(r"<[^>]+>", " ", html)
    html = html.replace("&#171;", "«").replace("&#187;", "»").replace("&nbsp;", " ")
    return re.sub(r"\s+", " ", html).strip()


def _deobfuscate(html):
    """E-mail на страницах ОГУ склеен из кусков через document.write('a'+'b')."""
    pieces = re.findall(r"'(?:[^'\\]|\\.)*'", html)
    if pieces:
        joined = "".join(p[1:-1] for p in pieces)
        m = re.search(r"[\w.+-]+@[\w.-]+\.[a-zа-я]{2,}", joined, re.I)
        if m:
            return m.group(0)
    m = re.search(r"mailto:([^\"'?>]+)", html)
    return m.group(1) if m else ""


def collect_faculty_info(faculties):
    info = {}
    for f in faculties:
        try:
            html = cached(f"facult_{f['id']}", lambda: _get(f"{BASE}/doc/636/facult/{f['id']}"))
        except RuntimeError:
            continue
        # Секции вида <div class="block_title"><h3>Директор</h3></div><div class="block_body">…
        titles = [(m.start(), m.end(), m.group(1).strip())
                  for m in re.finditer(r'<div class="block_title"><h3>([^<]{1,60})</h3></div>', html)]
        blocks = {}
        for idx, (_s, e, label) in enumerate(titles):
            end = titles[idx + 1][0] if idx + 1 < len(titles) else min(len(html), e + 3000)
            body = html[e:end]
            if len(body) > len(blocks.get(label, "")):
                blocks[label] = body
        head_role, head = "", ""
        for role in ("Директор", "Декан", "Руководитель"):
            if role in blocks:
                head_role = role
                # ФИО — строка из трёх слов в <p align="center">
                for p in re.findall(r"<p[^>]*>(.*?)</p>", blocks[role], re.S):
                    cand = _text_of(p)
                    if re.fullmatch(r"[А-ЯЁ][а-яё-]+(\s+[А-ЯЁ][а-яё-]+){2,3}", cand):
                        head = cand
                break
        rooms = "; ".join(_text_of(p) for p in re.findall(r"<p[^>]*>(.*?)</p>", blocks.get("Аудитории", ""), re.S))
        phones = [t for t in (_text_of(p) for p in re.findall(r"<p[^>]*>(.*?)</p>", blocks.get("Телефоны", ""), re.S)) if t]
        if not phones and blocks.get("Телефоны"):
            phones = [_text_of(blocks["Телефоны"])]
        email = _deobfuscate(blocks.get("E-mail", ""))
        info[f["id"]] = {
            "head": head,
            "headRole": head_role,
            "rooms": rooms,
            "phones": ", ".join(phones),
            "email": email,
            "url": f"{BASE}/doc/636/facult/{f['id']}",
        }
    return info


SITE_PREP_RE = re.compile(
    r'<a class="s" href="/doc/1041/kaf/(\d+)/prep/(\d+)">([^<]+)</a>\s*,\s*(.*?)'
    r'<a class="s" href="/doc/635/kafedra/\d+">\s*(?:кафедры\s*)?([^<]*)</a>', re.S)


def site_search(family):
    """Поиск на www.osu.ru/doc/1034 (форма в KOI8-R): фамилия → страницы преподавателей."""
    body = {"doc": "1034", "v_ps": "prepod", "family": family, "name": "", "otch": ""}
    key = "sitesearch_" + re.sub(r"[^0-9a-zа-я]", "", family.lower())
    return cached(key, lambda: _get(BASE + "/doc/1034", body, koi=True))


def _norm_name(s):
    s = s.lower().replace("ё", "е")
    return re.sub(r"\s+", " ", re.sub(r"[^0-9a-zа-я\s-]", " ", s)).strip()


def collect_teacher_pages(teachers, kafedras):
    """Сопоставляет преподавателя из расписания (prep id) с его страницей на osu.ru.

    Ищем по фамилии через /doc/1034, затем сверяем инициалы и кафедру.
    """
    kaf_title = {k["id"]: _norm_name(k["title"]) for k in kafedras}
    by_family = {}
    for t in teachers:
        parts = t["name"].replace(".", "").split()
        if len(parts) < 2:
            continue
        family = parts[0]
        by_family.setdefault(family, []).append(t)

    result = {}
    for family, group in by_family.items():
        try:
            html = site_search(family)
        except RuntimeError:
            continue
        rows = []
        for m in SITE_PREP_RE.finditer(html):
            full = _text_of(m.group(3))
            rows.append({
                "kafSite": m.group(1),
                "siteId": m.group(2),
                "full": full,
                "position": _text_of(m.group(4)).strip(" ,"),
                "kafedra": _text_of(m.group(5)).strip(),
                "url": f"{BASE}/doc/1041/kaf/{m.group(1)}/prep/{m.group(2)}",
            })
        if not rows:
            continue
        fam_norm = _norm_name(family)
        for t in group:
            initials = [p[0] for p in t["name"].replace(".", "").split()[1:3]]
            best, best_score = None, -1
            for r in rows:
                rf = r["full"].split()
                if not rf or _norm_name(rf[0]) != fam_norm:
                    continue
                score = 0
                want_init = [x.lower() for x in initials]
                have_init = [p[0].lower() for p in rf[1:3]]
                if want_init and have_init[:len(want_init)] == want_init:
                    score += 3
                elif want_init and want_init[0] == (have_init[0] if have_init else ""):
                    score += 1
                else:
                    continue
                kt = kaf_title.get(t["kafedraId"], "")
                if kt and _norm_name(r["kafedra"]) and _norm_name(r["kafedra"]) in kt:
                    score += 2
                elif kt and r["kafedra"] and _norm_name(kt).split()[-1] in _norm_name(r["kafedra"]):
                    score += 1
                if score > best_score:
                    best, best_score = r, score
            # берём только уверенные совпадения (инициалы + желательно кафедра)
            if best and best_score >= 3:
                result[t["id"]] = {
                    "url": best["url"],
                    "fullName": best["full"],
                    "position": best["position"],
                }
    return result


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="web/data")
    args = ap.parse_args()

    print("→ факультеты", flush=True)
    index_html = cached("index", lambda: _get(SCHED))
    faculties = collect_faculties(index_html)
    print(f"  {len(faculties)} факультетов", flush=True)

    print("→ группы", flush=True)
    groups = collect_groups(faculties)
    print(f"  {len(groups)} групп", flush=True)

    print("→ кафедры и преподаватели", flush=True)
    kafedras, teachers = collect_teachers(faculties)
    print(f"  {len(kafedras)} кафедр, {len(teachers)} преподавателей", flush=True)

    print("→ аудитории", flush=True)
    rooms = collect_rooms(index_html)
    print(f"  {len(rooms)} аудиторий", flush=True)

    print("→ корпуса", flush=True)
    buildings = collect_buildings()
    print(f"  {len(buildings)} корпусов", flush=True)

    print("→ контакты деканатов", flush=True)
    faculty_info = collect_faculty_info(faculties)
    print(f"  {len(faculty_info)} заполнено", flush=True)

    print("→ страницы преподавателей на osu.ru", flush=True)
    teacher_pages = collect_teacher_pages(teachers, kafedras)
    for t in teachers:
        page = teacher_pages.get(t["id"])
        if page:
            t["siteUrl"] = page["url"]
            t["fullName"] = page["fullName"]
            t["position"] = page["position"]
    print(f"  {len(teacher_pages)} из {len(teachers)} сопоставлено", flush=True)

    data = {
        "generated": datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds"),
        "faculties": faculties,
        "kafedras": kafedras,
        "groups": groups,
        "teachers": teachers,
        "rooms": rooms,
        "buildings": buildings,
        "facultyInfo": faculty_info,
    }
    os.makedirs(args.out, exist_ok=True)
    path = os.path.join(args.out, "index.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    size = os.path.getsize(path) / 1024
    print(f"✔ {path} — {size:.0f} КБ", flush=True)


if __name__ == "__main__":
    sys.exit(main())
