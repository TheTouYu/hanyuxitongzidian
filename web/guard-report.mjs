// guard-report.mjs — 看反爬日志：谁在被拦、拦了多少、水印对到谁
//
// 用法（在仓库根目录跑）：
//   node web/guard-report.mjs                 # 最近 1 天概览
//   node web/guard-report.mjs --days 7        # 最近 7 天
//   node web/guard-report.mjs --tail 30       # 最近 30 条拦截明细
//   node web/guard-report.mjs --canary <串>   # 用抄来的正文里的零宽串溯源
//
// 日志在 web/data/guard.log（JSONL，8MB 自动滚一份 .1）。

import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeCanary } from './guard.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const LOG = join(HERE, 'data', 'guard.log');

const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const days = Number(arg('--days', '1')) || 1;
const top = Number(arg('--top', '10')) || 10;
const tail = Number(arg('--tail', '0')) || 0;
const canaryArg = arg('--canary', '');

if (!existsSync(LOG)) {
  console.log(`还没有守卫日志：${LOG}`);
  console.log('部署后访问几次站点，日志就会出来。');
  process.exit(0);
}

const lines = readFileSync(LOG, 'utf8').split('\n').filter(Boolean);
const since = Date.now() - days * 86400_000;
const rows = [];
for (const line of lines) {
  try {
    const o = JSON.parse(line);
    if (Number(o.t) >= since) rows.push(o);
  } catch {
    /* 半行（写入时被杀）忽略 */
  }
}

// ---- 水印溯源 ----
if (canaryArg) {
  const tokens = decodeCanary(canaryArg);
  const target = new Set(tokens.length ? tokens : [canaryArg.trim().toLowerCase()]);
  const hits = rows.filter((r) => r.c && target.has(String(r.c).toLowerCase()));
  console.log(`水印 ${[...target].join(' / ')}：命中 ${hits.length} 条`);
  for (const h of hits) {
    console.log(`  ${new Date(h.t).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}  ${h.ip || '-'}  ${h.p || '-'}  ${h.ua || ''}`);
  }
  if (!hits.length) {
    console.log('  没对上：可能日志已滚动（看 guard.log.1），或这段文本不是从本站抄的。');
  }
  process.exit(0);
}

// ---- 汇总 ----
const byReason = new Map();
const byStatus = new Map();
const byIp = new Map();
const byPath = new Map();
const byUa = new Map();
const hour = new Map();
let blocked = 0;

for (const r of rows) {
  byStatus.set(r.s, (byStatus.get(r.s) || 0) + 1);
  if (r.r) {
    blocked += 1;
    byReason.set(r.r, (byReason.get(r.r) || 0) + 1);
    byIp.set(r.ip, (byIp.get(r.ip) || 0) + 1);
    byPath.set(r.p, (byPath.get(r.p) || 0) + 1);
    const ua = String(r.ua || r.b || '(空)').slice(0, 80);
    byUa.set(ua, (byUa.get(ua) || 0) + 1);
  }
  const d = new Date(r.t);
  const k = `${String(d.getFullYear()).slice(2)}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}时`;
  hour.set(k, (hour.get(k) || 0) + 1);
}

const sortDesc = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]);
const show = (title, entries, n = top) => {
  console.log(`\n${title}`);
  if (!entries.length) {
    console.log('  （无）');
    return;
  }
  for (const [k, v] of entries.slice(0, n)) console.log(`  ${String(v).padStart(6)}  ${k}`);
};

console.log(`反爬日志：${LOG}`);
console.log(`最近 ${days} 天：${rows.length} 条记录，拦截 ${blocked} 次（${((blocked / Math.max(1, rows.length)) * 100).toFixed(1)}%）`);

show('状态码分布', sortDesc(byStatus));
show('拦截原因（ua=爬虫UA  rate=超速  crawl=批量抓卡片  gate=裸取JSON  honeypot=探路  internal=探内部文件）', sortDesc(byReason));
show('拦截最多的 IP', sortDesc(byIp));
show('被拦最多的路径', sortDesc(byPath), 8);
show('被拦最多的 UA', sortDesc(byUa), 8);
show('活跃时段', [...hour.entries()].sort((a, b) => a[0].localeCompare(b[0])), 24);

if (tail > 0) {
  console.log(`\n最近 ${tail} 条拦截明细`);
  for (const r of rows.filter((x) => x.r).slice(-tail)) {
    console.log(
      `  ${new Date(r.t).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}  ${String(r.s).padEnd(3)} ${String(r.r).padEnd(8)} ${(r.ip || '-').padEnd(16)} ${r.p}  ${String(r.ua || r.b || '').slice(0, 60)}`
    );
  }
}
