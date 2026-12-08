#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""card-audit.py — 字卡审校指纹：记下「审定过的卡」的内容指纹，之后谁改了卡就能一眼看出。

用法：
  .runtime\\python\\python.exe tools\\card-audit.py check         # 列出与审校基线不符的卡（退出码 1 = 有改动）
  .runtime\\python\\python.exe tools\\card-audit.py check --json  # 机器可读
  .runtime\\python\\python.exe tools\\card-audit.py stamp         # 把当前所有卡记为「已审」（整库盖戳）
  .runtime\\python\\python.exe tools\\card-audit.py stamp --only 意,睪,禺   # 只盖这几张（审过一批后盖一批）

指纹口径：卡 JSON 按 sort_keys 规范化后取 sha256 前 16 位——只改空白/键序不算变，
任何字段（正文、别名、栏序、图列表）变化都会变。
基线文件：data/card-audit.json（进 git，可与卡一起回滚）。
"""
import hashlib, io, json, os, sys, datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
C = os.path.join(ROOT, 'web', 'public', 'cards')
BASE = os.path.join(ROOT, 'data', 'card-audit.json')
SKIP = {'index.json', 'variants.json', 'alias-index.json', 'slim.json', 'slim.js', 'root-variants.json'}

def fp(d):
    raw = json.dumps(d, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()[:16]

def cards():
    out = {}
    for fn in sorted(os.listdir(C)):
        if not fn.endswith('.json') or fn in SKIP:
            continue
        try:
            d = json.load(io.open(os.path.join(C, fn), encoding='utf-8'))
        except Exception:
            continue
        if not isinstance(d, dict) or not d.get('char') or 'sections' not in d:
            continue
        out[d['char']] = d
    return out

def load_base():
    if not os.path.exists(BASE):
        return {'version': 1, 'stamped': '', 'cards': {}}
    return json.load(io.open(BASE, encoding='utf-8'))

def save_base(b):
    os.makedirs(os.path.dirname(BASE), exist_ok=True)
    tmp = BASE + '.tmp'
    with io.open(tmp, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(b, f, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    os.replace(tmp, BASE)

def main(argv):
    cmd = argv[0] if argv else 'check'
    only = None
    if '--only' in argv:
        i = argv.index('--only')
        only = [x.strip() for x in argv[i + 1].split(',') if x.strip()]
    cur = cards()
    base = load_base()
    bc = base.get('cards') or {}

    if cmd == 'stamp':
        n = 0
        for ch, d in cur.items():
            if only is not None and ch not in only:
                continue
            bc[ch] = fp(d); n += 1
        base['cards'] = bc
        base['stamped'] = datetime.date.today().isoformat()
        base['version'] = 1
        save_base(base)
        print('已盖戳 %d 张（基线共 %d 张，%s）' % (n, len(bc), base['stamped']))
        return 0

    changed, added, gone = [], [], []
    for ch, d in cur.items():
        h = fp(d)
        old = bc.get(ch)
        if old is None:
            added.append(ch)
        elif old != h:
            changed.append(ch)
    for ch in bc:
        if ch not in cur:
            gone.append(ch)

    print('审校基线 %s：%d 张；现有卡 %d 张' % (base.get('stamped') or '（无）', len(bc), len(cur)))
    print('改动 %d 张；新增 %d 张；已删 %d 张' % (len(changed), len(added), len(gone)))
    for title, arr in (('改动', changed), ('新增', added), ('已删', gone)):
        if arr:
            print('  %s：%s' % (title, ' '.join(sorted(arr)[:60]) + (' …' if len(arr) > 60 else '')))
    if '--json' in argv:
        print(json.dumps({'changed': changed, 'added': added, 'gone': gone}, ensure_ascii=False))
    return 1 if (changed or added or gone) else 0

if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.exit(main(sys.argv[1:]))
