// test-guard-live.mjs — 对「真的起了一个服务」的守卫做端到端验证（需要 8099 上已有服务）
//
// 用法：
//   $env:PORT='8099'; node web/server.mjs          # 另一个窗口
//   node web/test-guard-live.mjs                   # 默认 http://127.0.0.1:8099
//   GUARD_TEST_URL=http://127.0.0.1:8088 node web/test-guard-live.mjs
//
// 从本机发请求，带上 CF-Connecting-IP 头，等价于「Cloudflare 边缘转来的外网访客」；
// 不带这个头就等价于「本机直连」，守卫应当放行。

import { decodeCanary } from './guard.mjs';

const BASE = (process.env.GUARD_TEST_URL || 'http://127.0.0.1:8099').replace(/\/+$/, '');
const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';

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

let seq = 0;
/** 每个测试用一个新 IP，避免互相污染限速状态 */
function nextIp() {
  seq += 1;
  return `198.51.100.${seq}`;
}

async function get(path, { ip = nextIp(), ua = BROWSER, headers = {}, redirect = 'manual' } = {}) {
  const h = { 'user-agent': ua, ...headers };
  if (ip) h['cf-connecting-ip'] = ip;
  const r = await fetch(BASE + path, { headers: h, redirect });
  const text = await r.text();
  return { status: r.status, headers: r.headers, text, ip };
}

async function main() {
  {
    const r = await get('/');
    ok('首页 200', r.status === 200, String(r.status));
    ok('首页带零宽水印', decodeCanary(r.text).length === 1, JSON.stringify(decodeCanary(r.text)));
    ok('首页下发 sh_g cookie', String(r.headers.get('set-cookie') || '').includes('sh_g='));
  }

  {
    const r = await get('/card/%E5%A3%AB');
    ok('字卡页 200', r.status === 200, String(r.status));
    ok('字卡页有水印', decodeCanary(r.text).length === 1);
    const cookie = String(r.headers.get('set-cookie') || '');
    ok('字卡页下发 sh_g cookie', cookie.includes('sh_g='));
  }

  {
    const r = await get('/cards/%E5%A3%AB.json');
    ok('裸抓卡片 JSON 被 403（gate）', r.status === 403, String(r.status));
    let j = {};
    try {
      j = JSON.parse(r.text);
    } catch {
      /* ignore */
    }
    ok('拒绝体是 JSON 且带说明', j.ok === false && /网页/.test(String(j.error || '')));
  }

  {
    const r = await get('/cards/%E5%A3%AB.json', { headers: { 'sec-fetch-site': 'same-origin' } });
    ok('站内 fetch 取卡片 JSON 放行', r.status === 200, String(r.status));
    ok('卡片 JSON 带 noindex 头', String(r.headers.get('x-robots-tag') || '') === 'noindex');
  }

  {
    const r = await get('/cards/index.json');
    ok('全量卡片索引对外 404', r.status === 404, String(r.status));
    const r2 = await get('/claims-index.json');
    ok('claims-index.json 对外 404', r2.status === 404, String(r2.status));
    const r3 = await get('/cards/slim.json');
    ok('slim.json 对外 404', r3.status === 404, String(r3.status));
    const r4 = await get('/docx-index.json');
    ok('docx-index.json 对外 404', r4.status === 404, String(r4.status));
    const r5 = await get('/app.html');
    ok('内部工具页 app.html 对外 404', r5.status === 404, String(r5.status));
  }

  {
    const r = await get('/cards/variants.json', { headers: { 'sec-fetch-site': 'same-origin' } });
    ok('首页要用的 variants.json 可正常取', r.status === 200, String(r.status));
  }

  {
    const r = await get('/card/%E5%A3%AB', { ua: 'curl/8.5.0' });
    ok('curl UA 被 403', r.status === 403, String(r.status));
    const r2 = await get('/', { ua: 'Mozilla/5.0 (compatible; GPTBot/1.1; +https://openai.com/gptbot)' });
    ok('GPTBot 被 403', r2.status === 403, String(r2.status));
  }

  {
    const r = await get('/api/pricing');
    ok('公开 API 200（/api/pricing）', r.status === 200, String(r.status));
    const r2 = await get('/robots.txt');
    ok('robots.txt 200', r2.status === 200, String(r2.status));
    ok('robots.txt 拒绝 AI 爬虫', /User-agent: GPTBot/.test(r2.text));
    ok('robots.txt 禁止 /cards/', /Disallow: \/cards\//.test(r2.text));
  }

  if (process.env.GUARD_TEST_HEALTH === '1') {
    // 只对线上 8088 有意义：8099 若跑在受限沙箱里，pkc 子进程会 spawn EPERM（环境问题，不是守卫的错）
    const r = await get('/api/health');
    ok('健康检查 200', r.status === 200, String(r.status));
  }

  {
    // 本机直连（不带 CF 头）：内部文件仍然可取，供 app.html/test.html 与工具用
    const r = await get('/cards/index.json', { ip: null });
    ok('本机直连可取 cards/index.json（运维/内部工具）', r.status === 200, String(r.status));
  }

  {
    // 限速：突发 40 → 第 41 个页面请求应当 429
    const ip = nextIp();
    let limited = 0;
    let last = 0;
    for (let i = 0; i < 45; i += 1) {
      const r = await get('/card/%E5%A3%AB', { ip });
      last = r.status;
      if (r.status === 429) limited += 1;
    }
    ok('连续抓页面触发 429', limited > 0 && last === 429, `limited=${limited} last=${last}`);
  }

  {
    // 蜜罐：探测 wp-admin 后整个 IP 被封
    const ip = nextIp();
    const r = await get('/wp-admin', { ip });
    ok('蜜罐路径 403', r.status === 403, String(r.status));
    const r2 = await get('/card/%E5%A3%AB', { ip });
    ok('蜜罐命中后同 IP 被封 429', r2.status === 429, String(r2.status));
  }

  {
    // 重启后正常页面不应被误封（换 IP）
    const r = await get('/about');
    ok('/about 200', r.status === 200, String(r.status));
    const r2 = await get('/glyphs/index.json');
    ok('字形索引（非卡片数据）无需站内来源', r2.status === 200, String(r2.status));
  }

  console.log(`\n${pass} 项通过，${fails.length} 项失败`);
  if (fails.length) {
    for (const f of fails) console.log('  ✗ ' + f);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error('端到端测试崩溃：', e);
  process.exit(1);
});
