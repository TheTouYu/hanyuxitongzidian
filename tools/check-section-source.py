#!/usr/bin/env python
# check-section-source.py — 核对每张卡的正文栏（本義/轉義/辯證/音源/釋義）是否取自「所属卷」原文。
# 用途：抓「内嵌字形回填」这类批量脚本跨卷取段造成的张冠李戴（例：意卡本義抄成辛部本義）。
#
#   .runtime\python\python.exe tools\check-section-source.py            # 全库摘要
#   .runtime\python\python.exe tools\check-section-source.py --list-a   # 列出部头/二级的错段
#   .runtime\python\python.exe tools\check-section-source.py --char 意  # 单字
#
# 判定：把卡片各栏文字与所属卷文本都做「去空白、去 {{图}}、去 [图]」归一后比 substring。
#   A 类：部头/二级，整段能在别的卷找到 → 张冠李戴（要修）
#   B 类：三级族字，文本见别的卷 → 多为同一族字在两卷重复，属「所属卷」标注问题
#   C 类：全库都找不到 → 早期改写文本，另一类问题
# 退出码：A 类 > 0 时为 1。
import glob, json, os, re, sys, collections

CN = {'零':0,'一':1,'二':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9}
def cn2int(s):
    t=0;n=0
    for ch in s:
        if ch in CN: n=CN[ch]
        elif ch=='十': t+=(n or 1)*10; n=0
        elif ch=='百': t+=(n or 1)*100; n=0
        elif ch in '廿卅卌': t+=(n or 1)*{'廿':20,'卅':30,'卌':40}[ch]; n=0
        else: return None
    return t+n

def norm(s):
    s=re.sub(r'\{\{[^}]*\}\}','',str(s or '')).replace('[图]','')
    return re.sub(r'\s+','',s).replace('\u200b','')

vols={}
for p in glob.glob('web/.cache/txt/*.txt'):
    key=re.sub(r'\s+','',os.path.basename(p)[:-4])
    m=re.match(r'^卷([一二三四五六七八九十百廿卅卌零]+)(.*)$',key)
    if not m: continue
    n=cn2int(m.group(1))
    if not n: continue
    name=m.group(2)
    if name.endswith('部'): name=name[:-1]
    vols[(n,name)]=norm(open(p,encoding='utf-8',errors='ignore').read())

def vol_of(label):
    m=re.match(r'^卷([一二三四五六七八九十百廿卅卌零]+)(.*)$',re.sub(r'\s+','',str(label or '')))
    if not m: return None
    n=cn2int(m.group(1)); name=m.group(2)
    if name.endswith('部'): name=name[:-1]
    if (n,name) in vols: return (n,name)
    for (nn,nm) in vols:
        if nn==n and (nm.startswith(name) or name.startswith(nm)): return (nn,nm)
    return None

SEC=('benyi','zhuanyi','bianzheng','yinyuan','shiyi')
args=sys.argv[1:]
only=args[args.index('--char')+1] if '--char' in args else None
list_a='--list-a' in args

A=[]; b=collections.Counter(); c=collections.Counter(); checked=0; unresolved=0; cards=0
for p in sorted(glob.glob('web/public/cards/*.json')):
    try: d=json.load(open(p,encoding='utf-8'))
    except Exception: continue
    if not isinstance(d,dict) or 'sections' not in d or 'char' not in d: continue
    if only and d['char']!=only: continue
    cards+=1
    label=''
    for s in d['sections']:
        if s.get('key')=='suoshujuan':
            if s.get('text'): label=s['text']
            for l in (s.get('links') or []):
                if l.get('label'): label=l['label']; break
    v=vol_of(label)
    if not v: unresolved+=1; continue
    body=vols[v]
    for s in d['sections']:
        if s.get('key') not in SEC: continue
        t=norm(s.get('text'))
        if len(t)<8: continue
        checked+=1
        if t in body: continue
        srcs=[k for k,txt in vols.items() if t in txt]
        lv=d.get('level')
        if srcs and lv in (1,2):
            A.append((d['char'], s.get('key'), v, srcs))
        elif srcs:
            b[d['char']]+=1
        else:
            c[d['char']]+=1

print('cards %d | unresolved(无卷名) %d | checked %d' % (cards, unresolved, checked))
print('A 部头/二级 整段取自别卷：%d 段 / %d 卡' % (len(A), len({a[0] for a in A})))
print('B 三级族字见别卷：%d 段 / %d 卡（多为同名族字两卷重复，属卷标问题）' % (sum(b.values()), len(b)))
print('C 全库找不到：%d 段 / %d 卡（早期改写文本）' % (sum(c.values()), len(c)))
if A and (list_a or only):
    for ch, sec, own, srcs in A:
        print('  A %s %s own=%s src=%s' % (ch, sec, own, srcs))
sys.exit(1 if A else 0)
