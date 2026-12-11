#!/usr/bin/env node
// 搜索日志摘要：默认只看真人（排除 internal / bot）。
// 用法：node tools/search-report.mjs [--all] [--days N] [--top N]
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOG = join(ROOT, 'web', 'data', 'search.log');

const args = process.argv.slice(2);
const all = args.includes('--all');
const daysArg = args.indexOf('--days');
const days = daysArg >= 0 ? Math.max(1, Number(args[daysArg + 1]) || 7) : 7;
const topArg = args.indexOf('--top');
const TOP = topArg >= 0 ? Math.max(1, Number(args[topArg + 1]) || 15) : 15;

function readLines(p) {
  if (!existsSync(p)) return [];
  const out = [];
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try { out.push(JSON.parse(s)); } catch (e) {}
  }
  return out;
}

const rows = [...readLines(LOG + '.1'), ...readLines(LOG)];
if (!rows.length) {
  console.log('还没有搜索记录：' + LOG);
  process.exit(0);
}
const cutoff = Date.now() - days * 86400000;
let list = rows.filter((r) => (r.t || 0) >= cutoff);
if (!all) list = list.filter((r) => !r.internal && !r.bot);

const fmtDay = (ms) => new Date(ms).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
const byDay = new Map();
for (const r of list) {
  const d = fmtDay(r.t);
  if (!byDay.has(d)) byDay.set(d, { n: 0, words: new Set(), miss: 0 });
  const o = byDay.get(d);
  o.n++;
  o.words.add(String(r.q || '').toLowerCase());
  if (!r.hit) o.miss++;
}

const wordCount = new Map();
const missCount = new Map();
for (const r of list) {
  const q = String(r.q || '').trim();
  if (!q) continue;
  const k = q.toLowerCase();
  wordCount.set(k, (wordCount.get(k) || 0) + 1);
  if (!r.hit) missCount.set(k, (missCount.get(k) || 0) + 1);
}
const sortDesc = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, TOP);

console.log(`范围：最近 ${days} 天${all ? '（含 bot / 内部）' : '（已排除 bot / 内部）'}`);
console.log(`查询次数：${list.length}，不同查询词：${wordCount.size}`);
if (list.length) {
  const t0 = Math.min(...list.map((r) => r.t));
  const t1 = Math.max(...list.map((r) => r.t));
  console.log(`时间：${new Date(t0).toLocaleString('zh-CN')} → ${new Date(t1).toLocaleString('zh-CN')}`);
}
console.log('\n按天：');
console.log('  日期    查询   独立词   无结果');
for (const [d, o] of [...byDay.entries()].sort()) {
  console.log(`  ${d}   ${String(o.n).padStart(4)}   ${String(o.words.size).padStart(4)}   ${String(o.miss).padStart(4)}`);
}
console.log('\n最常搜：');
for (const [q, n] of sortDesc(wordCount)) console.log(`  ${String(n).padStart(3)} × ${q}`);
console.log('\n搜不到（可能是缺卡）：');
if (!missCount.size) console.log('  （无）');
for (const [q, n] of sortDesc(missCount)) console.log(`  ${String(n).padStart(3)} × ${q}`);
console.log('\n最近 15 条：');
for (const r of list.slice(-15).reverse()) {
  console.log(`  ${new Date(r.t).toLocaleString('zh-CN')}  ${r.q}  → ${r.n} 条  ${r.ip || ''}${r.internal ? ' [内]' : ''}${r.bot ? ' [bot]' : ''}`);
}
