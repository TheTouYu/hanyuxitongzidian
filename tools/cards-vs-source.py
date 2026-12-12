#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""字卡对原稿：按卷把原稿切成「字块」，逐张卡比对 本义/转义/辩证/音源。
用法：
  python tools/cards-vs-source.py            # 全库摘要
  python tools/cards-vs-source.py --char 彭  # 单张卡的候选块
  python tools/cards-vs-source.py --json out.json
"""
import re, json, sys, pathlib, difflib, collections

ROOT = pathlib.Path(__file__).resolve().parent.parent
CARD = ROOT / "web" / "public" / "cards"
TXT = ROOT / "web" / ".cache" / "txt"
META = {"index.json", "slim.json", "slim.js", "alias-index.json", "variants.json", "alias-audit.json"}
MARK = re.compile(r"\[图\]（([^）]{1,40})）")
SEC = ("本義", "轉義", "辯證", "音源")
SECKEY = {"本義": "benyi", "轉義": "zhuanyi", "辯證": "bianzheng", "音源": "yinyuan"}
WEIGHT = {"benyi": 0.40, "zhuanyi": 0.30, "bianzheng": 0.15, "yinyuan": 0.15}


def norm(s):
    s = re.sub(r"\{\{[^}]*\}\}", "", s or "")
    return re.sub(r"[\s，。、“”‘’「」『』《》（）()：:；;,.!?！？…—\-\/【】\[\]]", "", s)


def split_sections(text):
    idx = []
    for name in SEC + ("字族衍義",):
        for m in re.finditer(name + "：", text):
            idx.append((m.start(), m.end(), name))
    idx.sort()
    out = {}
    for k, (a, b, name) in enumerate(idx):
        end = idx[k + 1][0] if k + 1 < len(idx) else len(text)
        if name not in out:
            out[name] = text[b:end].strip()
    return out


def parse_blocks(path):
    t = path.read_text(encoding="utf-8", errors="replace")
    marks = list(MARK.finditer(t))
    blocks = []
    for i, m in enumerate(marks):
        end = marks[i + 1].start() if i + 1 < len(marks) else len(t)
        secs = split_sections(t[m.start():end])
        if "本義" not in secs:
            continue
        blocks.append({"id": m.group(1), "sections": secs, "n": {k: norm(v) for k, v in secs.items()}})
    return blocks


def normkey(k):
    s = re.sub(r"\s+", "", k or "").replace("部", "")
    for a, b in (("二十", "廿"), ("三十", "卅"), ("四十", "卌")):
        s = s.replace(a, b)
    return s


_CACHE = {}


def blocks_for(vol):
    if vol in _CACHE:
        return _CACHE[vol]
    v = normkey(vol)
    for p in TXT.glob("*.txt"):
        if normkey(p.stem) == v:
            _CACHE[vol] = parse_blocks(p)
            return _CACHE[vol]
    _CACHE[vol] = []
    return []


def sim(a, b):
    if not a or not b:
        return 0.0
    return difflib.SequenceMatcher(None, a[:400], b[:400]).ratio()


def load_card(p):
    d = json.loads(p.read_text(encoding="utf-8"))
    secs = {}
    for s in d.get("sections") or []:
        for name, key in SECKEY.items():
            if s.get("key") == key:
                secs[key] = str(s.get("text") or "")
    vol = ""
    for s in d.get("sections") or []:
        if s.get("label") == "所属卷":
            for l in s.get("links") or []:
                vol = l.get("ch") or ""
    return d, secs, vol


def audit(char=None):
    rows = []
    files = [CARD / (char + ".json")] if char else sorted(CARD.glob("*.json"))
    for f in files:
        if f.name in META or not f.exists():
            continue
        try:
            d, secs, vol = load_card(f)
        except Exception:
            continue
        if not secs.get("benyi"):
            continue
        blocks = blocks_for(vol)
        if not blocks:
            rows.append({"char": d.get("char"), "vol": vol, "score": 0.0, "noblocks": True})
            continue
        nb = {k: norm(v) for k, v in secs.items()}
        best = None
        for b in blocks:
            total = weight = 0.0
            sims = {}
            for name, key in SECKEY.items():
                if key in nb and name in b["n"]:
                    s = sim(nb[key], b["n"][name])
                    sims[name] = round(s, 3)
                    total += s * WEIGHT[key]
                    weight += WEIGHT[key]
            score = total / weight if weight else 0.0
            if best is None or score > best[0]:
                best = (score, b, sims)
        score, b, sims = best
        rows.append({"char": d.get("char"), "vol": vol, "score": round(score, 3), "best": b["id"], "secs": sims})
    rows.sort(key=lambda r: r["score"])
    return rows


if __name__ == "__main__":
    args = sys.argv[1:]
    char = None
    if "--char" in args:
        char = args[args.index("--char") + 1]
    rows = audit(char)
    if "--json" in args:
        out = args[args.index("--json") + 1]
        pathlib.Path(out).write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
        print("json ->", out)
    if char:
        for r in rows[:3]:
            print(r["char"], "score", r["score"], "best", r.get("best"), r.get("secs"))
    else:
        low = [r for r in rows if not r.get("noblocks") and r["score"] < 0.62]
        nob = [r for r in rows if r.get("noblocks")]
        print("cards:", len(rows), "low(<0.62):", len(low), "no manuscript:", len(nob))
        for r in low[:20]:
            print("  ", r["char"], r["vol"], r["score"], r.get("best"), r.get("secs"))
