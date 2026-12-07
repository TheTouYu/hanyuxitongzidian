#!/usr/bin/env node
// seo-build.mjs — 生成 SEO 静态件：web/public/sitemap.xml、robots.txt、zibiao.html
//
// 用法：
//   node tools/seo-build.mjs                          # 用默认站点域名
//   SITE_URL=https://xitonghanzi.com node tools/...   # 指定正式域名
//
// 数据源只用 web/public/cards/index.json 与 zigen.json，不碰 knowledge/、不碰 .local/。
// 卡内容每变一次（新增卷、补字），重跑一次即可。

import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AI_BOTS, SEO_BOTS } from '../web/bots.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PUBLIC = join(ROOT, 'web', 'public');
const CARD_DIR = join(PUBLIC, 'cards');
const ORIGIN = (process.env.SITE_URL || 'https://xitonghanzi.com').replace(/\/+$/, '');
const TODAY = new Date().toISOString().slice(0, 10);

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

const idxRaw = readJson(join(CARD_DIR, 'index.json'));
const ITEMS = Array.isArray(idxRaw) ? idxRaw : idxRaw.items || [];
const ZG = readJson(join(PUBLIC, 'zigen.json'));

const CN = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
function cnNum(n) {
  if (n < 10) return CN[n];
  if (n < 20) return '十' + (n % 10 ? CN[n % 10] : '');
  if (n < 100) return CN[Math.floor(n / 10)] + '十' + (n % 10 ? CN[n % 10] : '');
  const h = Math.floor(n / 100);
  const r = n % 100;
  return CN[h] + '百' + (r === 0 ? '' : r < 10 ? '零' + CN[r] : cnNum(r));
}
const juanCardName = (j) => '卷' + cnNum(j.no) + j.name;

const isZhang = (c) => /^第.+章/.test(c);
const isJuan = (c) => /^卷/.test(c);
const enc = (c) => '/card/' + encodeURIComponent(c);

// 章 / 卷 卡：索引里可能没有，直接按 data 生成
const zhangCards = ZG.chapters.map((ch) => '第' + cnNum(ch.no) + '章' + ch.name);
const juanCards = ZG.juan.map(juanCardName);

const byName = ZG.byName || {};
const buNames = Object.keys(byName);

// 字卡：排除章卡、卷卡
const ziItems = ITEMS.filter((it) => it && it.c && !isZhang(it.c) && !isJuan(it.c));
// 内容门槛：有一栏以上实际字段的才进 sitemap；一级/二级字根一律收
const richZi = ziItems.filter((it) => (it.lv === 1 || it.lv === 2) || (Array.isArray(it.t) && it.t.length >= 2));
const richSet = new Set(richZi.map((it) => it.c));
const thinZi = ziItems.filter((it) => !richSet.has(it.c));

/* ------------------------------------------------------------------ sitemap */

const urls = [];
const push = (loc, pr, freq = 'monthly') => urls.push({ loc: ORIGIN + loc, pr, freq, lastmod: TODAY });

push('/', 1.0, 'daily');
push('/zibiao', 0.9, 'weekly');
push('/about', 0.6, 'monthly');
for (const c of zhangCards) push(enc(c), 0.7);
for (const c of juanCards) push(enc(c), 0.8);
for (const n of buNames) push(enc(n), 0.8);
for (const it of richZi) push(enc(it.c), it.lv === 1 ? 0.8 : 0.6);

// 部头同时出现在「609 部」和字卡里，按 loc 去重
const seen = new Set();
const uniq = [];
for (const u of urls) {
  if (seen.has(u.loc)) continue;
  seen.add(u.loc);
  uniq.push(u);
}

// 分片：每个 sitemap 最多 5000 条，index 指向它们。
// 原因：3.7MB 单文件经上行较慢的家庭宽带传输要十几秒，抓取方容易超时；
// 另外 priority/changefreq 已被主流引擎忽略，去掉可省约 40% 体积。
const CHUNK = 5000;
const chunks = [];
for (let i = 0; i < uniq.length; i += CHUNK) chunks.push(uniq.slice(i, i + CHUNK));

const urlEntry = (u) => `  <url><loc>${u.loc.replace(/&/g, '&amp;')}</loc><lastmod>${u.lastmod}</lastmod></url>`;

for (let i = 0; i < chunks.length; i++) {
  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...chunks[i].map(urlEntry),
    '</urlset>',
    '',
  ].join('\n');
  writeFileSync(join(PUBLIC, `sitemap-${i + 1}.xml`), body, 'utf8');
}

const indexXml = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...chunks.map(
    (_, i) => `  <sitemap><loc>${ORIGIN}/sitemap-${i + 1}.xml</loc><lastmod>${TODAY}</lastmod></sitemap>`
  ),
  '</sitemapindex>',
  '',
].join('\n');
writeFileSync(join(PUBLIC, 'sitemap.xml'), indexXml, 'utf8');

/* ------------------------------------------------------------------ robots */

// 两组：默许正常读者与搜索引擎；AI 训练/商业抓取器一律全站拒。
// 名单从 web/bots.mjs 读，跟源站守卫同一份，不要在别处再抄一遍。
const ROBOTS = [
  'User-agent: *',
  'Allow: /',
  'Disallow: /api/',
  'Disallow: /cards/',
  'Disallow: /admin',
  'Disallow: /app.html',
  'Disallow: /test.html',
  '',
  '# 本站内容受著作权保护，不授权用于模型训练或数据集镜像',
  ...AI_BOTS.flatMap((ua) => [`User-agent: ${ua}`, 'Disallow: /', '']),
  ...SEO_BOTS.flatMap((ua) => [`User-agent: ${ua}`, 'Disallow: /', '']),
  'Sitemap: ' + ORIGIN + '/sitemap.xml',
  '',
].join('\n');
writeFileSync(join(PUBLIC, 'robots.txt'), ROBOTS, 'utf8');

/* ------------------------------------------------------------------ 目录页 */

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const link = (c, label) => `<a href="${enc(c)}">${esc(label || c)}</a>`;

const chaptersHtml = ZG.chapters
  .map((ch) => {
    const js = ZG.juan.filter((j) => j.no >= ch.from && j.no <= ch.to);
    return (
      `<section><h2>第${cnNum(ch.no)}章　${esc(ch.name)}</h2>` +
      `<p class="meta">第 ${ch.from}–${ch.to} 卷</p>` +
      `<p>${js.map((j) => link(juanCardName(j), '卷' + cnNum(j.no) + '　' + j.name)).join(' · ')}</p>` +
      `</section>`
    );
  })
  .join('\n');

const juanHtml = ZG.juan
  .map((j) => {
    const bus = (j.bu || []).map((b) => link(b.name, `${b.no}.${b.name}部`)).join('、');
    return `<p><b>${link(juanCardName(j), '卷' + cnNum(j.no) + '　' + j.name)}</b> <span class="meta">第${j.from}–${j.to}部</span><br>${bus}</p>`;
  })
  .join('\n');

const zibiao = `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>目录：609 部 · 100 卷 · 12 章｜系统汉字</title>
<meta name="description" content="系统汉字全库目录：12 章、100 卷、609 部，按卷查部，按部查字。每字给出字形、字根、本义、转义与字族。">
<link rel="canonical" href="${ORIGIN}/zibiao">
<style>
body{font:16px/1.9 "Microsoft YaHei",sans-serif;max-width:1080px;margin:24px auto;padding:0 18px;color:#222}
h1{font-size:26px;margin:0 0 6px}h2{font-size:20px;color:#7a3b2a;margin:26px 0 6px}
a{color:#1a5fb4;text-decoration:none}a:hover{text-decoration:underline}
.meta{color:#888;font-size:13px}
section{border-top:1px solid #eee;padding-top:8px}
p{margin:6px 0}
nav a{margin-right:14px}
</style>
<h1>系统汉字 · 目录</h1>
<p class="meta">12 章 / 100 卷 / 609 部 · 生成于 ${TODAY}</p>
<nav><a href="/">首页</a>${ZG.chapters.map((c) => `<a href="#ch${c.no}">第${cnNum(c.no)}章</a>`).join('')}</nav>

<h2 id="chapters">按章</h2>
${chaptersHtml}

<h2 id="juan">按卷查部</h2>
${juanHtml}
`;

writeFileSync(join(PUBLIC, 'zibiao.html'), zibiao, 'utf8');

/* ------------------------------------------------------------------ 报告 */

console.log('[seo] origin      :', ORIGIN);
console.log('[seo] sitemap urls:', uniq.length, '(去重前', urls.length + ')', '→', chunks.length, '个分片');
console.log('      章', zhangCards.length, '· 卷', juanCards.length, '· 部', 609, '（有部名可出链', buNames.length, '）');
console.log('      字卡（有内容）', richZi.length, '· 薄页（未收录）', thinZi.length);
console.log('[seo] 写出: web/public/{sitemap.xml, robots.txt, zibiao.html}');
