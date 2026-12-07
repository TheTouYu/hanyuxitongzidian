// test-guard.mjs — web/guard.mjs 的自测（零依赖，不启服务）
//
// 用法：node web/test-guard.mjs
// 覆盖：真实 IP 取值、UA 分类、路径归类、限速、内部路径 404、蜜罐拉黑、
//       卡片 JSON 闸门、零宽水印、爬取形态、搜索引擎不误伤、运维口令、本机放行。

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGuard, clientIpOf, classifyPath, decodeCanary } from './guard.mjs';
import { classifyUA } from './bots.mjs';

let pass = 0;
const fails = [];

async function ok(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log('  ok   ' + name);
  } catch (e) {
    fails.push(name + ' → ' + e.message);
    console.log('  FAIL ' + name + ' → ' + e.message);
  }
}

const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';

function req({ path = '/', method = 'GET', ua = BROWSER, ip = '203.0.113.9', headers = {}, peer = '127.0.0.1' } = {}) {
  return {
    method,
    url: path,
    socket: { remoteAddress: peer },
    headers: { host: 'xitonghanzi.com', 'user-agent': ua, 'cf-connecting-ip': ip, ...headers },
  };
}
function res() {
  return {
    headers: {},
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    getHeader(k) {
      return this.headers[k.toLowerCase()];
    },
    writeHead() {},
    end() {},
  };
}
const u = (p) => new URL(p, 'http://xitonghanzi.com');

const dirs = [];
function tmpDir() {
  const dir = mkdtempSync(join(tmpdir(), 'sh-guard-'));
  dirs.push(dir);
  return dir;
}
function freshGuard(extra = {}) {
  return createGuard({
    dataDir: tmpDir(),
    secret: 'test-secret',
    log: () => {},
    quota: {
      browser: { page: [100, 0], data: [100, 0], asset: [100, 0], api: [100, 0], ask: [5, 0] },
      slow: { page: [5, 0], data: [5, 0], asset: [5, 0], api: [5, 0], ask: [5, 0] },
      search: { page: [100, 0], data: [100, 0], asset: [100, 0], api: [100, 0], ask: [0, 0] },
      ...(extra.quota || {}),
    },
    config: extra.config || {},
  });
}

async function main() {
  /* -------------------------------------------------------------- 单元 */

  await ok('clientIpOf：回环对端才信 CF-Connecting-IP', () => {
    assert.equal(clientIpOf(req({ ip: '198.51.100.7' })).ip, '198.51.100.7');
    assert.equal(clientIpOf(req({ ip: '198.51.100.7' })).viaEdge, true);
    const direct = req({ ip: '198.51.100.7', peer: '198.51.100.7' });
    assert.equal(clientIpOf(direct).ip, '198.51.100.7');
    assert.equal(clientIpOf(direct).viaEdge, false);
  });

  await ok('classifyUA：AI / 商业抓取 / 脚本 / 搜索引擎', () => {
    assert.equal(classifyUA('Mozilla/5.0 (compatible; GPTBot/1.1; +https://openai.com/gptbot)').cls, 'ai');
    assert.equal(classifyUA('CCBot/2.0 (https://commoncrawl.org/faq/)').cls, 'ai');
    assert.equal(classifyUA('Mozilla/5.0 (compatible; AhrefsBot/7.0)').cls, 'seo');
    assert.equal(classifyUA('curl/8.5.0').cls, 'tool');
    assert.equal(classifyUA('python-requests/2.31').cls, 'tool');
    assert.equal(classifyUA('').cls, 'empty');
    assert.equal(classifyUA('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)').cls, 'search');
    assert.equal(classifyUA('Mozilla/5.0 (compatible; Baiduspider/2.0)').cls, 'search');
    assert.equal(classifyUA('Mozilla/5.0 (compatible; Applebot-Extended/0.1)').cls, 'ai');
    assert.equal(classifyUA(BROWSER).cls, 'browser');
  });

  await ok('classifyPath：内部数据 / 蜜罐 / 卡片 / 页面', () => {
    assert.equal(classifyPath('/cards/index.json'), 'internal');
    assert.equal(classifyPath('/cards/slim.json'), 'internal');
    assert.equal(classifyPath('/claims-index.json'), 'internal');
    assert.equal(classifyPath('/knowledge/hanzi-origin/liushu.md'), 'internal');
    assert.equal(classifyPath('/wp-admin'), 'honeypot');
    assert.equal(classifyPath('/__hp/abcd'), 'honeypot');
    assert.equal(classifyPath('/cards/士.json'), 'data');
    assert.equal(classifyPath('/card/士'), 'page');
    assert.equal(classifyPath('/about'), 'page');
    assert.equal(classifyPath('/glyphs/index.json'), 'data');
    assert.equal(classifyPath('/glyphs/chars/2f00.png'), 'asset');
    assert.equal(classifyPath('/robots.txt'), 'asset');
  });

  await ok('零宽水印可编可解', () => {
    const guard = createGuard({ dataDir: tmpDir(), secret: 's', log: () => {} });
    const out = guard.inject('<h2>士</h2><body>x</body>', { canary: 'a1b2c3d4e5' });
    assert.deepEqual(decodeCanary(out), ['a1b2c3d4e5']);
    assert.ok(!out.includes('/__hp/'), '不应往页面里塞隐藏链接（会被搜索引擎踩到）');
    guard.close();
  });

  /* -------------------------------------------------------------- 集成 */

  await ok('curl UA 被 403（ua）', async () => {
    const guard = freshGuard();
    const g = await guard.check(req({ ua: 'curl/8.5.0', path: '/card/士' }), res(), u('/card/士'));
    assert.equal(g.action, 'block');
    assert.equal(g.status, 403);
    assert.equal(g.reason, 'ua');
    guard.close();
  });

  await ok('同一 IP 反复被 UA 拒 → 升级为封 IP', async () => {
    const guard = freshGuard({ config: { uaMax: 3, uaBlock: 60000 } });
    const ip = '203.0.113.44';
    for (let i = 0; i < 3; i += 1) {
      const g = await guard.check(req({ ua: 'GPTBot/1.1', ip, path: '/glyphs/羊/01.png' }), res(), u('/glyphs/x'));
      assert.equal(g.reason, 'ua');
    }
    // 换个正常浏览器 UA 也被封
    const g2 = await guard.check(req({ ip, path: '/card/士' }), res(), u('/card/士'));
    assert.equal(g2.status, 429);
    assert.equal(g2.reason, 'ua');
    guard.close();
  });

  await ok('内部 JSON 对外 404，探测 3 次后封 IP', async () => {
    const guard = freshGuard({ config: { internalMax: 3, internalBlock: 60_000 } });
    for (let i = 0; i < 3; i += 1) {
      const g = await guard.check(req({ path: '/cards/index.json' }), res(), u('/cards/index.json'));
      assert.equal(g.status, 404);
    }
    const g4 = await guard.check(req({ path: '/card/士' }), res(), u('/card/士'));
    assert.equal(g4.status, 429);
    assert.equal(g4.reason, 'internal');
    guard.close();
  });

  await ok('蜜罐路径命中即拉黑', async () => {
    const guard = freshGuard();
    const g = await guard.check(req({ path: '/wp-login.php' }), res(), u('/wp-login.php'));
    assert.equal(g.reason, 'honeypot');
    const g2 = await guard.check(req({ path: '/card/士' }), res(), u('/card/士'));
    assert.equal(g2.status, 429);
    guard.close();
  });

  await ok('页面配额用尽返回 429（rate）', async () => {
    const guard = freshGuard({
      quota: { browser: { page: [2, 0], data: [100, 0], asset: [100, 0], api: [100, 0], ask: [5, 0] } },
    });
    assert.equal((await guard.check(req({ path: '/card/甲' }), res(), u('/card/甲'))).action, 'pass');
    assert.equal((await guard.check(req({ path: '/card/乙' }), res(), u('/card/乙'))).action, 'pass');
    const three = await guard.check(req({ path: '/card/丙' }), res(), u('/card/丙'));
    assert.equal(three.status, 429);
    assert.equal(three.reason, 'rate');
    assert.ok(three.retryAfter >= 1);
    guard.close();
  });

  await ok('卡片 JSON 需站内来源（cookie / Sec-Fetch-Site）', async () => {
    const guard = freshGuard();
    const blocked = await guard.check(req({ path: '/cards/士.json' }), res(), u('/cards/士.json'));
    assert.equal(blocked.reason, 'gate');

    const viaFetch = await guard.check(
      req({ path: '/cards/士.json', headers: { 'sec-fetch-site': 'same-origin' } }),
      res(),
      u('/cards/士.json')
    );
    assert.equal(viaFetch.action, 'pass');

    // 先开页面拿 cookie（writeHead 时才会挂 Set-Cookie）
    const r = res();
    await guard.check(req({ path: '/card/士' }), r, u('/card/士'));
    r.writeHead(200);
    const setCookie = r.getHeader('set-cookie');
    assert.ok(setCookie && String(setCookie).startsWith('sh_g='));
    const value = String(setCookie).split(';')[0].split('=')[1];
    const viaCookie = await guard.check(
      req({ path: '/cards/士.json', headers: { cookie: 'sh_g=' + value } }),
      res(),
      u('/cards/士.json')
    );
    assert.equal(viaCookie.action, 'pass');
    guard.close();
  });

  await ok('页面响应带零宽水印，可从正文解出', async () => {
    const guard = freshGuard();
    const r = res();
    const g = await guard.check(req({ path: '/card/士' }), r, u('/card/士'));
    assert.ok(g.canary && /^[0-9a-f]{10}$/.test(g.canary));
    const html = guard.inject('<h2>士</h2><body>x</body>', g);
    assert.deepEqual(decodeCanary(html), [g.canary]);
    guard.close();
  });

  await ok('单位时间抓不同卡片过多 → 封（crawl）', async () => {
    const guard = freshGuard({ config: { crawlMax: 3, crawlBlock: 60_000 } });
    for (const ch of '甲乙丙') {
      const g = await guard.check(req({ path: '/card/' + ch }), res(), u('/card/' + encodeURIComponent(ch)));
      assert.equal(g.action, 'pass');
    }
    const bad = await guard.check(req({ path: '/card/丁' }), res(), u('/card/丁'));
    assert.equal(bad.reason, 'crawl');
    guard.close();
  });

  await ok('Googlebot 不被 UA 规则误杀', async () => {
    const guard = freshGuard();
    const g = await guard.check(
      req({ path: '/card/士', ua: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' }),
      res(),
      u('/card/士')
    );
    assert.equal(g.action, 'pass');
    guard.close();
  });

  await ok('运维口令绕过 UA 与路径规则', async () => {
    const guard = freshGuard();
    const g = await guard.check(
      req({ path: '/cards/index.json', ua: 'curl/8.5.0', headers: { 'x-guard-key': guard.opsKey } }),
      res(),
      u('/cards/index.json')
    );
    assert.equal(g.action, 'pass');
    guard.close();
  });

  await ok('本机直连（无转发头）放行', async () => {
    const guard = freshGuard();
    const local = req({ path: '/cards/index.json' });
    delete local.headers['cf-connecting-ip'];
    const g = await guard.check(local, res(), u('/cards/index.json'));
    assert.equal(g.action, 'pass');
    assert.equal(g.local, true);
    guard.close();
  });

  await ok('POST 之外的写方法被 405 挡下', async () => {
    const guard = freshGuard();
    const g = await guard.check(req({ path: '/card/士', method: 'DELETE' }), res(), u('/card/士'));
    assert.equal(g.status, 405);
    guard.close();
  });

  for (const d of dirs) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      /* 忽略 */
    }
  }

  console.log(`\n${pass} 项通过，${fails.length} 项失败`);
  if (fails.length) {
    for (const f of fails) console.log('  ✗ ' + f);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error('测试崩溃：', e);
  process.exit(1);
});
