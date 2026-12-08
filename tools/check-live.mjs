// check-live.mjs — 线上反爬自检（走公网域名，经过 Cloudflare 边缘与源站两层）
//
// 用法：node tools/check-live.mjs
//       SITE_URL=https://你的域名 node tools/check-live.mjs
//       GUARD_SKIP_INTERNAL=1 node tools/check-live.mjs   # 跳过两个内部路径探测
//
// 注意：本脚本会探两个内部路径（/cards/index.json、/claims-index.json），
// 每次运行算 2 次「内部路径探测」；守卫的上限是 1 小时 8 次，所以一小时内别跑超过 4 次，
// 否则本机公网 IP 会被封 2 小时。

import { decodeCanary } from '../web/guard.mjs';

const BASE = (process.env.SITE_URL || 'https://xitonghanzi.com').replace(/\/+$/, '');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let pass = 0;
const fails = [];
const ok = (name, cond, extra = '') => {
  if (cond) {
    pass += 1;
    console.log('  ok   ' + name);
  } else {
    fails.push(name + (extra ? ' → ' + extra : ''));
    console.log('  FAIL ' + name + (extra ? ' → ' + extra : ''));
  }
};

async function get(path, headers = {}) {
  const r = await fetch(BASE + path, { headers: { 'user-agent': UA, ...headers }, redirect: 'manual' });
  const text = await r.text();
  return { status: r.status, headers: r.headers, text };
}

async function main() {
  const home = await get('/');
  ok('首页 200', home.status === 200, String(home.status));
  ok('首页正文带零宽水印', decodeCanary(home.text).length >= 1, `canary=${decodeCanary(home.text).length}`);
  ok('首页下发 sh_g cookie', String(home.headers.get('set-cookie') || '').includes('sh_g='));

  const card = await get('/card/%E5%A3%AB');
  ok('字卡页 200', card.status === 200, String(card.status));
  ok('字卡页带水印', decodeCanary(card.text).length === 1);
  ok('字卡页带 canonical', /rel="canonical"/.test(card.text));

  const bare = await get('/cards/%E5%A3%AB.json');
  ok('裸取卡片 JSON 被拒（403）', bare.status === 403, String(bare.status));

  const same = await get('/cards/%E5%A3%AB.json', { 'sec-fetch-site': 'same-origin' });
  ok('站内 fetch 可取卡片 JSON（200）', same.status === 200, String(same.status));
  ok('卡片 JSON 带 noindex', String(same.headers.get('x-robots-tag') || '') === 'noindex');

  if (process.env.GUARD_SKIP_INTERNAL === '1') {
    console.log('  --   跳过内部路径检查（GUARD_SKIP_INTERNAL=1）');
  } else {
    const idx = await get('/cards/index.json');
    ok('全量索引对外被拒（403/404）', [403, 404].includes(idx.status), String(idx.status));
    const claims = await get('/claims-index.json');
    ok('claims-index 对外被拒（403/404）', [403, 404].includes(claims.status), String(claims.status));
  }

  const gpt = await get('/', { 'user-agent': 'GPTBot/1.1' });
  ok('GPTBot 被 403', gpt.status === 403, String(gpt.status));

  const google = await get('/card/%E5%A3%AB', {
    'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  });
  ok('Googlebot 仍可抓页面（200）', google.status === 200, String(google.status));

  const robots = await get('/robots.txt');
  ok('robots.txt 200', robots.status === 200, String(robots.status));
  ok('robots.txt 禁止 /cards/', /Disallow: \/cards\//.test(robots.text));
  ok('robots.txt 拒绝 GPTBot', /User-agent: GPTBot/.test(robots.text));

  const sm = await get('/sitemap.xml');
  ok('sitemap.xml 200', sm.status === 200, String(sm.status));

  const about = await get('/about');
  ok('/about 200', about.status === 200, String(about.status));

  console.log(`\n${pass} 项通过，${fails.length} 项失败`);
  if (fails.length) {
    for (const f of fails) console.log('  ✗ ' + f);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error('自检崩溃：', e);
  process.exit(1);
});
