#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""make-pinyin-audio.py — 给字卡里的拼音生成读音音频（点击即听）。

做法：拿**拼音本身**（如「shān」「zhǎng」）交给 Edge 中文语音合成——实测「shì」与
「士」、「zhǎng」与「掌」合成的音频逐字节相同，说明引擎是按拼音读的，声调准确；
再也不用挑代表字，多音字（長 cháng/zhǎng）也不会读错。
音频流程：合成 → 去首尾静音（留 45ms 尾音）→ 峰值归一到 0.92 → 24kHz 单声道 mp3
→ 按内容哈希命名 → 登记到 index.json（拼音 → 文件）。
网页端只认 index.json，没有登记的拼音保持纯文本。

单字合成若按默认语速，一条只有 0.2–0.3 秒，听着短促；2026-12-09 主人定 **女声 + -50%**
（单字约 0.6–0.8 秒）。文件名带内容哈希，换声音/语速重生成即换 URL，旧缓存不挡新版。

环境（不进 git，跟着 D:\\系统汉字 目录一起搬走）：
    .runtime/audio-tools/   由 pip --target 装好的 edge-tts / miniaudio / lameenc
    （本机沙箱里 .runtime 不可写，先装在 .tmp-tts 也能跑；装法见本文件末尾注释）

用法：
    .runtime\\python\\python.exe tools\\make-pinyin-audio.py --card 山            # 一张卡
    .runtime\\python\\python.exe tools\\make-pinyin-audio.py --card 山 --force    # 重生成
    .runtime\\python\\python.exe tools\\make-pinyin-audio.py --all                # 全库字卡的拼音一次做完
    .runtime\\python\\python.exe tools\\make-pinyin-audio.py --all --limit 20     # 试跑前 20 个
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

# 合成依赖装在源码树之外的两个候选位置之一：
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

CARD_META = {'index.json', 'slim.json', 'slim.js', 'alias-index.json', 'variants.json', 'alias-audit.json'}

# 不是拼音、或引擎读不出的记号：跳过，卡片上保持纯文本。
#   iodine：碘卡把英文释义写进了拼音栏（「diǎn、iodine」），是卡片数据问题；
#   ī í ǐ ì / i：卑卡读音列被截成只剩韵母（本应 bēi/bí/bǐ/bì 等），也是卡片数据问题。
SKIP_TOKENS = {'iodine', 'ī', 'í', 'ǐ', 'ì', 'i'}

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


def split_tokens(py):
    """「què/hù」「chěng、 chǎn」这类多读音，拆成一个个音节。"""
    return [p.strip() for p in re.split(r'\s*[\/、,，]\s*', str(py or '')) if p.strip()]


def unique_tokens(tokens):
    seen, out = set(), []
    for t in tokens:
        if t in seen or t in SKIP_TOKENS or pinyin_key(t) is None:
            continue
        seen.add(t)
        out.append(t)
    return out


def card_tokens(d):
    """一张卡（已解析）→ 卡头拼音 + 字族表读音列里的所有音节。"""
    tokens = []
    tokens.extend(split_tokens(d.get('pinyin')))
    for s in d.get('sections') or []:
        for g in s.get('groups') or []:
            head = g.get('header') or ['字', '读音', '类属', '取义落点']
            if len(head) < 2 or '读音' not in str(head[1]):
                continue
            for row in g.get('rows') or []:
                if len(row) >= 2:
                    tokens.extend(split_tokens(row[1]))
    return unique_tokens(tokens)


def collect_corpus_tokens():
    """扫全库字卡，收集所有拼音音节。"""
    tokens = set()
    for f in sorted(CARD_DIR.glob('*.json')):
        if f.name in CARD_META:
            continue
        try:
            d = json.loads(f.read_text(encoding='utf-8'))
        except Exception:
            continue
        tokens.update(card_tokens(d))
    return tokens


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
    # 峰值归一：不同音节/不同发音人的 TTS 音量差得远（实测 0.25–0.7），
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


def write_clip(tokens, clip, voice, rate, manifest, sources):
    """编码、按内容哈希命名落盘、登记清单，并清掉这个音节的旧文件。

    tokens 是同一个读音的不同写法（如 jiù / jìu），共用一段音频。
    """
    data = encode_mp3(clip)
    key = pinyin_key(tokens[0])
    fname = '%s.%s.mp3' % (key, hashlib.sha1(data).hexdigest()[:8])
    (AUDIO_DIR / fname).write_bytes(data)
    for token in tokens:
        manifest[token] = fname
        sources[token] = {'pinyin': token, 'voice': voice, 'rate': rate, 'file': fname,
                          'ms': int(len(clip) * 1000 / SAMPLE_RATE)}
    for stale in AUDIO_DIR.glob(key + '*.mp3'):
        if stale.name != fname and re.fullmatch(re.escape(key) + r'(\.[0-9a-f]{8})?\.mp3', stale.name):
            stale.unlink()
    return fname


def tone_vowel_ok(token):
    """声调符号标在该标的元音上吗？jiū ✓ / jīu ✗，shuò ✓ / shùo ✗。"""
    base = pinyin_key(token)[:-1]
    if 'a' in base:
        expected = 'a'
    elif 'e' in base:
        expected = 'e'
    elif 'ou' in base:
        expected = 'o'
    else:
        vowels = [c for c in base if c in 'aeiou']
        expected = vowels[-1] if vowels else ''
    for ch in token:
        if ch in TONE_MAP and TONE_MAP[ch][1] > 0:
            return TONE_MAP[ch][0] == expected
    return False


def pick_token(tokens):
    """同一个 key 的几种写法里，挑声调标得规范的那个去合成。"""
    return sorted(tokens, key=lambda t: (not tone_vowel_ok(t), len(t), t))[0]


async def _synth_one(token, voice, rate, sem):
    async with sem:
        raw = TMP_DIR / (pinyin_key(token) + '.raw.mp3')
        err = None
        for attempt in range(3):
            try:
                await synth(token, voice, raw, rate)
                return token, raw, None
            except Exception as e:
                err = e
                await asyncio.sleep(1.0 + attempt * 1.5)  # 网络抖动/限流，退避重试
        return token, None, err


async def _synth_batch(tokens, voice, rate, concurrency):
    sem = asyncio.Semaphore(concurrency)
    tasks = [asyncio.create_task(_synth_one(t, voice, rate, sem)) for t in tokens]
    return [await t for t in asyncio.as_completed(tasks)]


def _save(manifest_path, sources_path, manifest, sources):
    save_json(manifest_path, dict(sorted(manifest.items(), key=lambda kv: kv[0])))
    save_json(sources_path, dict(sorted(sources.items(), key=lambda kv: kv[0])))


def _finish(manifest, failed, fail_log):
    if fail_log:
        (AUDIO_DIR / 'failures.txt').write_text(
            '\n'.join('%s\t%s' % (t, e) for t, e in fail_log) + '\n', encoding='utf-8', newline='\n')
        print('失败清单：web/public/audio/failures.txt')
    else:
        try:
            (AUDIO_DIR / 'failures.txt').unlink()
        except OSError:
            pass

    # 同一段音频被两个不同读音共用 = 引擎没按拼音读（把两个音节读成一样），要人工听；
    # 同一个读音的不同写法（jiù / jìu）共用是正常的，不算。
    by_hash = {}
    for tok, fn in manifest.items():
        parts = fn.rsplit('.', 2)
        if len(parts) == 3:
            by_hash.setdefault(parts[1], []).append(tok)
    dups = [sorted(v) for v in by_hash.values() if len({pinyin_key(t) for t in v}) > 1]
    if dups:
        (AUDIO_DIR / 'duplicates.txt').write_text(
            '\n'.join('\t'.join(group) for group in sorted(dups)) + '\n', encoding='utf-8', newline='\n')
        print('可疑：%d 组不同音节共用同一段音频，见 duplicates.txt' % len(dups))
    else:
        try:
            (AUDIO_DIR / 'duplicates.txt').unlink()
        except OSError:
            pass
    return 0 if not failed else 1


def run_all(args):
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    manifest_path = AUDIO_DIR / 'index.json'
    sources_path = AUDIO_DIR / 'sources.json'
    manifest = load_json(manifest_path, {})
    sources = load_json(sources_path, {})

    print('扫描全库字卡…')
    tokens = collect_corpus_tokens()
    # 同一读音可能有几种写法（jiù / jìu），按 key 归组，只合成一次、共用一段音频
    by_key = {}
    for token in sorted(tokens):
        by_key.setdefault(pinyin_key(token), []).append(token)
    todo = []
    for key, group in sorted(by_key.items()):
        intact = all(manifest.get(t) and (AUDIO_DIR / manifest[t]).exists() for t in group)
        if intact and not args.force:
            continue
        todo.append((key, pick_token(group), group))
    if args.limit:
        todo = todo[:args.limit]
    print('全库 %d 个音节（%d 个读音），本次待生成 %d 个，发音人 %s，语速 %s，并发 %d'
          % (len(tokens), len(by_key), len(todo), args.voice, args.rate, args.concurrency))

    done = failed = 0
    fail_log = []
    for i in range(0, len(todo), 40):
        batch = todo[i:i + 40]
        results = asyncio.run(_synth_batch([t for _, t, _ in batch], args.voice, args.rate, args.concurrency))
        by_text = {text: (raw, err) for text, raw, err in results}
        for key, text, group in batch:
            raw, err = by_text.get(text, (None, 'no result'))
            if err:
                failed += 1
                fail_log.append((text, repr(err)))
                print('  失败  %s：%r' % (text, err))
                continue
            try:
                clip = decode_trim(raw, target_peak=args.peak)
                write_clip(group, clip, args.voice, args.rate, manifest, sources)
                done += 1
            except Exception as e:
                failed += 1
                fail_log.append((text, repr(e)))
                print('  失败  %s：%r' % (text, e))
            finally:
                try:
                    raw.unlink()
                except OSError:
                    pass
        _save(manifest_path, sources_path, manifest, sources)
        print('  进度 %d/%d，失败 %d' % (done + failed, len(todo), failed))

    print('完成：生成 %d，失败 %d，清单共 %d 条' % (done, failed, len(manifest)))
    return _finish(manifest, failed, fail_log)


def run_card(args):
    card_path = CARD_DIR / (args.card + '.json')
    if not card_path.exists():
        sys.exit('找不到字卡：' + str(card_path))
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    manifest_path = AUDIO_DIR / 'index.json'
    sources_path = AUDIO_DIR / 'sources.json'
    manifest = load_json(manifest_path, {})
    sources = load_json(sources_path, {})

    d = json.loads(card_path.read_text(encoding='utf-8'))
    tokens = card_tokens(d)
    if not tokens:
        sys.exit('这张卡里没有可生成的拼音音节')

    ok, skipped, failed = [], [], []
    by_key = {}
    for token in tokens:
        by_key.setdefault(pinyin_key(token), []).append(token)
    for key, group in sorted(by_key.items()):
        intact = all(manifest.get(t) and (AUDIO_DIR / manifest[t]).exists() for t in group)
        if intact and not args.force:
            skipped.extend((t, manifest[t]) for t in group)
            continue
        text = pick_token(group)
        raw = TMP_DIR / (key + '.raw.mp3')
        try:
            asyncio.run(synth(text, args.voice, raw, args.rate))
            clip = decode_trim(raw, target_peak=args.peak)
            fname = write_clip(group, clip, args.voice, args.rate, manifest, sources)
            ok.append((text, fname, len(clip) * 1000 // SAMPLE_RATE))
        except Exception as e:  # 单条失败不影响整批
            failed.append((text, repr(e)))
        finally:
            try:
                raw.unlink()
            except OSError:
                pass

    _save(manifest_path, sources_path, manifest, sources)
    print('字卡：%s，音节 %d 个' % (args.card, len(tokens)))
    for token, fname, ms in ok:
        print('  生成  %s → %s  %dms' % (token, fname, ms))
    for token, fname in skipped:
        print('  已有  %s → %s' % (token, fname))
    for token, err in failed:
        print('  失败  %s：%s' % (token, err))
    print('清单：%s（共 %d 条）' % (manifest_path.relative_to(ROOT), len(manifest)))
    return _finish(manifest, len(failed), failed)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--card', help='字卡名（web/public/cards/<名>.json）；--all 时省略')
    ap.add_argument('--all', action='store_true', help='扫全库字卡，把所有拼音音节一次生成')
    ap.add_argument('--limit', type=int, default=0, help='--all 时只做前 N 个（试跑用）')
    ap.add_argument('--concurrency', type=int, default=4, help='--all 时的并发合成数，默认 4')
    ap.add_argument('--voice', default=DEFAULT_VOICE, help='Edge 语音名，默认 ' + DEFAULT_VOICE)
    ap.add_argument('--rate', default=DEFAULT_RATE, help='语速（Edge 写法，如 -50%%、+0%%），默认 ' + DEFAULT_RATE)
    ap.add_argument('--force', action='store_true', help='已存在的音频也重新生成')
    ap.add_argument('--peak', type=float, default=0.92, help='峰值归一目标（0–1），0 表示不归一')
    args = ap.parse_args()

    if args.all:
        return run_all(args)
    if not args.card:
        ap.error('要么给 --card，要么给 --all')
    return run_card(args)


if __name__ == '__main__':
    sys.exit(main())

# 依赖装法（一次性，需联网）：
#   .runtime\python\python.exe -m pip install --target .runtime\audio-tools edge-tts miniaudio lameenc
# 本机沙箱下 pip 的临时目录会 PermissionError，可用 .tmp-pip\pipinstall.py 的 mkdir 补丁代跑。
