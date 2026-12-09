#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""make-pinyin-audio.py — 给字卡里的拼音生成读音音频（点击即听）。

做法：取「拼音 + 代表字」→ Edge 神经语音合成（默认女声 Xiaoxiao、放慢 -50%）→ 去首尾静音（留 45ms 尾音）
→ 峰值归一到 0.92 → 24kHz 单声道 mp3 → 写入 web/public/audio/<拼音代号>.<哈希>.mp3，
并登记到 index.json（拼音 → 文件）。网页端只认 index.json，没有登记的拼音保持纯文本。

单字合成若按默认语速，一条只有 0.2–0.3 秒，听着短促；2026-12-09 主人定 **女声 + -50%**
（单字约 0.6–0.7 秒）。文件名带内容哈希，换声音/语速重生成即换 URL，旧缓存不挡新版。

注意：代表字取的是「卡头字 / 字族表该行首字」。单音字没问题；多音字（如 長、行）
合成时会按引擎默认读音读，可能与卡上拼音不合——这类卡铺开前要人工听一遍，
或换一个同音的单音字作代表字（改脚本里的 --card 数据源即可）。

环境（不进 git，跟着 D:\\系统汉字 目录一起搬走）：
    .runtime/audio-tools/   由 pip --target 装好的 edge-tts / miniaudio / lameenc
    （本机沙箱里 .runtime 不可写，先装在 .tmp-tts 也能跑；装法见本文件末尾注释）

用法：
    .runtime\\python\\python.exe tools\\make-pinyin-audio.py --card 山            # 默认女声 -50%
    .runtime\\python\\python.exe tools\\make-pinyin-audio.py --card 山 --force    # 重生成
    .runtime\\python\\python.exe tools\\make-pinyin-audio.py --card 山 --voice zh-CN-YunyangNeural --rate=-40%
"""
import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
AUDIO_DIR = ROOT / 'web' / 'public' / 'audio'
CARD_DIR = ROOT / 'web' / 'public' / 'cards'
TMP_DIR = ROOT / '.tmp-audio-gen'

# 合成依赖（edge-tts / miniaudio / lameenc）装在源码树之外的两个候选位置之一：
# 先用 .runtime/audio-tools（随目录搬走），没有就用 .tmp-tts（临时安装）。
for _p in (ROOT / '.runtime' / 'audio-tools', ROOT / '.tmp-tts'):
    if _p.exists():
        sys.path.insert(0, str(_p))

import asyncio  # noqa: E402
import edge_tts  # noqa: E402
import lameenc  # noqa: E402
import miniaudio  # noqa: E402

DEFAULT_VOICE = 'zh-CN-XiaoxiaoNeural'
# 单字默认语速太快（0.2–0.3 秒），听感短促；主人 2026-12-09 定 -50% 女声。
DEFAULT_RATE = '-50%'
SAMPLE_RATE = 24000
BITRATE = 48

# 带声调字母 → (基本字母, 声调)
TONE_MAP = {
    'ā': ('a', 1), 'á': ('a', 2), 'ǎ': ('a', 3), 'à': ('a', 4),
    'ē': ('e', 1), 'é': ('e', 2), 'ě': ('e', 3), 'è': ('e', 4),
    'ī': ('i', 1), 'í': ('i', 2), 'ǐ': ('i', 3), 'ì': ('i', 4),
    'ō': ('o', 1), 'ó': ('o', 2), 'ǒ': ('o', 3), 'ò': ('o', 4),
    'ū': ('u', 1), 'ú': ('u', 2), 'ǔ': ('u', 3), 'ù': ('u', 4),
    'ǖ': ('v', 1), 'ǘ': ('v', 2), 'ǚ': ('v', 3), 'ǜ': ('v', 4),
    'ü': ('v', 0), 'ń': ('n', 2), 'ň': ('n', 3), 'ǹ': ('n', 4), 'ḿ': ('m', 2),
}


def pinyin_key(py):
    """shì → shi4；lǜ → lv4；轻声（无声调）记 5。非单音节返回 None。"""
    py = str(py or '').strip()
    if not py:
        return None
    out, tone = [], 0
    for ch in py:
        if ch in TONE_MAP:
            base, t = TONE_MAP[ch]
            out.append(base)
            tone = tone or t
        elif re.match(r'[a-zA-Z]', ch):
            out.append(ch.lower())
        else:
            return None
    key = ''.join(out)
    if not key or not re.fullmatch(r'[a-z]+', key):
        return None
    return key + str(tone or 5)


def collect_from_card(card_json):
    """从字卡里取 (拼音, 代表字)：卡头拼音 → 卡名；字族表读音 → 该行首字。"""
    d = json.loads(Path(card_json).read_text(encoding='utf-8'))
    char = str(d.get('char') or d.get('head') or '').strip()
    pairs = []

    def add(py, src):
        py = str(py or '').strip()
        src = re.sub(r'[（(].*?[）)]', '', str(src or '')).strip()
        if not py or not src:
            return
        if pinyin_key(py) is None:  # 多读、含标点的一律跳过，留给人工
            return
        pairs.append((py, src))

    add(d.get('pinyin'), char)
    for s in d.get('sections') or []:
        for g in s.get('groups') or []:
            head = g.get('header') or ['字', '读音', '类属', '取义落点']
            if len(head) < 2 or '读音' not in str(head[1]):
                continue
            for row in g.get('rows') or []:
                if len(row) < 2:
                    continue
                add(row[1], row[0])
    # 同一拼音只留第一个代表字
    seen, out = set(), []
    for py, src in pairs:
        if py in seen:
            continue
        seen.add(py)
        out.append((py, src))
    return out


def decode_trim(path, threshold_ratio=0.03, pad_ms=45, target_peak=0.92):
    """解码成 24k 单声道，按能量裁掉首尾静音，返回 int16 列表。"""
    # 用字节解码：miniaudio 的 decode_file 走 C 的 ANSI fopen，本目录名是中文，
    # 传绝对路径会打不开；decode(bytes) 不受文件名编码影响。
    dec = miniaudio.decode(Path(path).read_bytes(), output_format=miniaudio.SampleFormat.SIGNED16,
                           nchannels=1, sample_rate=SAMPLE_RATE)
    smp = list(dec.samples)
    if not smp:
        raise RuntimeError('解码后没有音频数据')
    peak = max(abs(x) for x in smp)
    if peak < 500:
        raise RuntimeError('合成结果近乎静音')
    thr = max(300, int(peak * threshold_ratio))
    step = max(1, SAMPLE_RATE // 200)  # 5ms 一格
    first = last = -1
    for i in range(0, len(smp), step):
        if max(abs(x) for x in smp[i:i + step]) > thr:
            first = i
            break
    for i in range(len(smp) - step, -1, -step):
        if max(abs(x) for x in smp[i:i + step]) > thr:
            last = min(len(smp), i + step)
            break
    if first < 0 or last <= first:
        raise RuntimeError('找不到有效语音段')
    pad = int(SAMPLE_RATE * pad_ms / 1000)
    a, b = max(0, first - pad), min(len(smp), last + pad)
    clip = smp[a:b]
    fade = int(SAMPLE_RATE * 0.008)  # 8ms 淡入淡出，防爆音
    for i in range(min(fade, len(clip))):
        clip[i] = int(clip[i] * i / fade)
        clip[-1 - i] = int(clip[-1 - i] * i / fade)
    # 峰值归一：不同字/不同发音人的 TTS 音量差得远（实测 0.25–0.7），
    # 统一拉到 target_peak 附近，听感才一致、才「响亮」；0 表示不归一。
    if target_peak > 0:
        cur = max(1, max(abs(x) for x in clip))
        gain = (target_peak * 32767) / cur
        clip = [max(-32768, min(32767, int(x * gain))) for x in clip]
    return clip


def encode_mp3(samples):
    enc = lameenc.Encoder()
    enc.set_bit_rate(BITRATE)
    enc.set_in_sample_rate(SAMPLE_RATE)
    enc.set_channels(1)
    enc.set_quality(2)
    import array
    return enc.encode(array.array('h', samples).tobytes()) + enc.flush()


async def synth(text, voice, out_path, rate):
    communicate = edge_tts.Communicate(text, voice, rate=rate)
    await communicate.save(str(out_path))


def load_json(path, default):
    try:
        return json.loads(Path(path).read_text(encoding='utf-8'))
    except Exception:
        return default


def save_json(path, obj):
    Path(path).write_text(json.dumps(obj, ensure_ascii=False, indent=1) + '\n', encoding='utf-8', newline='\n')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--card', required=True, help='字卡名（web/public/cards/<名>.json）')
    ap.add_argument('--voice', default=DEFAULT_VOICE, help='Edge 语音名，默认 ' + DEFAULT_VOICE)
    ap.add_argument('--rate', default=DEFAULT_RATE, help='语速（Edge 写法，如 -50%%、+0%%），默认 ' + DEFAULT_RATE)
    ap.add_argument('--force', action='store_true', help='已存在的音频也重新生成')
    ap.add_argument('--peak', type=float, default=0.92, help='峰值归一目标（0–1），0 表示不归一')
    args = ap.parse_args()

    card_path = CARD_DIR / (args.card + '.json')
    if not card_path.exists():
        sys.exit('找不到字卡：' + str(card_path))

    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    manifest_path = AUDIO_DIR / 'index.json'
    sources_path = AUDIO_DIR / 'sources.json'
    manifest = load_json(manifest_path, {})
    sources = load_json(sources_path, {})

    pairs = collect_from_card(card_path)
    if not pairs:
        sys.exit('这张卡里没有可生成的单音节拼音')

    ok, skipped, failed = [], [], []
    for py, src in pairs:
        key = pinyin_key(py)
        # 文件名带内容短哈希：换发音人/换语速重生成时 URL 跟着变，
        # 浏览器和 CDN 上缓存着的旧音频自然失效，不会「改了听不到」。
        old = manifest.get(py)
        if old and (AUDIO_DIR / old).exists() and not args.force:
            skipped.append((py, src, old))
            continue
        raw = TMP_DIR / (key + '.raw.mp3')
        try:
            asyncio.run(synth(src, args.voice, raw, args.rate))
            clip = decode_trim(raw, target_peak=args.peak)
            data = encode_mp3(clip)
            fname = '%s.%s.mp3' % (key, hashlib.sha1(data).hexdigest()[:8])
            (AUDIO_DIR / fname).write_bytes(data)
            manifest[py] = fname
            sources[py] = {'char': src, 'voice': args.voice, 'rate': args.rate, 'file': fname,
                           'ms': int(len(clip) * 1000 / SAMPLE_RATE)}
            ok.append((py, src, fname, len(clip) * 1000 // SAMPLE_RATE))
            # 清掉这个音节以前生成的文件（固定名 key.mp3 或旧哈希名）
            for stale in AUDIO_DIR.glob(key + '*.mp3'):
                if stale.name == fname:
                    continue
                if re.fullmatch(re.escape(key) + r'(\.[0-9a-f]{8})?\.mp3', stale.name):
                    stale.unlink()
        except Exception as e:  # 单条失败不影响整批
            failed.append((py, src, repr(e)))
        finally:
            try:
                raw.unlink()
            except OSError:
                pass

    save_json(manifest_path, dict(sorted(manifest.items(), key=lambda kv: kv[0])))
    save_json(sources_path, dict(sorted(sources.items(), key=lambda kv: kv[0])))

    print('字卡：%s，单音节 %d 个' % (args.card, len(pairs)))
    for py, src, fname, ms in ok:
        print('  生成  %s（%s）→ %s  %dms' % (py, src, fname, ms))
    for py, src, fname in skipped:
        print('  已有  %s（%s）→ %s' % (py, src, fname))
    for py, src, err in failed:
        print('  失败  %s（%s）：%s' % (py, src, err))
    print('清单：%s（共 %d 条）' % (manifest_path.relative_to(ROOT), len(manifest)))
    return 0 if not failed else 1


if __name__ == '__main__':
    sys.exit(main())

# 依赖装法（一次性，需联网）：
#   .runtime\python\python.exe -m pip install --target .runtime\audio-tools edge-tts miniaudio lameenc
# 本机沙箱下 pip 的临时目录会 PermissionError，可用 .tmp-pip\pipinstall.py 的 mkdir 补丁代跑。
