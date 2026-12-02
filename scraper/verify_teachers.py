#!/usr/bin/env python3
"""Проверка сопоставления преподавателей: страница osu.ru должна вести на тот же prep id."""
import json
import random
import re
import sys
import urllib.request
import concurrent.futures as cf

PATH = sys.argv[1] if len(sys.argv) > 1 else "web/data/index.json"
N = int(sys.argv[2]) if len(sys.argv) > 2 else 40

data = json.load(open(PATH, encoding="utf-8"))
pool = [t for t in data["teachers"] if t.get("siteUrl")]
random.seed(2026)
sample = random.sample(pool, min(N, len(pool)))


def check(t):
    try:
        req = urllib.request.Request(t["siteUrl"], headers={"User-Agent": "Mozilla/5.0"})
        html = urllib.request.urlopen(req, timeout=30).read().decode("koi8-r", errors="replace")
        m = re.search(r"prep=(\d+)&amp;who=2", html)
        return (t["id"], m.group(1) if m else None, t.get("fullName", ""), t["siteUrl"])
    except Exception as e:  # noqa: BLE001
        return (t["id"], f"ERR {type(e).__name__}", t.get("fullName", ""), t["siteUrl"])


with cf.ThreadPoolExecutor(max_workers=4) as ex:
    res = list(ex.map(check, sample))

ok = [r for r in res if r[0] == r[1]]
bad = [r for r in res if r[0] != r[1]]
print(f"всего со страницей: {len(pool)}; проверено {len(res)}; совпало {len(ok)}; не совпало {len(bad)}")
for r in bad[:10]:
    print("MISMATCH", r)
