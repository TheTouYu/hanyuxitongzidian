// guard.mjs — 「系统汉字」反爬守卫（零依赖，Node 18+）
//
// 位置：web/server.mjs 的请求入口，在一切路由之前调用。
// 目标：让「整站镜像 / 批量抓字卡」的成本高到不值得，同时不打扰正常读者和搜索引擎。
//
// 为什么必须自己写：站点在 Cloudflare 命名隧道后面，到了源站 remoteAddress 永远是
// 127.0.0.1，所有访客看起来是同一个 IP。真实 IP 只能信 CF-Connecting-IP（且只在
// 对端是回环地址时才信，否则任何人自填该头就能绕过限速）。
//
// 五道闸：
//   1) 身份：取真实客户端 IP（CF-Connecting-IP / X-Forwarded-For，仅回环对端可信）
//   2) UA  ：AI 训练抓取、商业 SEO 抓取、脚本工具 → 403（特征库见 bots.mjs）
//   3) 路径：内部数据文件（claims-index.json / cards/index.json / slim.* 等）对外 404；
//            探测源码与知识目录（/knowledge/、/.git/ 等）直接拉黑
//   4) 配额：按「页面 / 卡片数据 / 图片 / API」分别令牌桶限速；单位时间抓到的
//            不同卡片数超过阈值另判「爬取形态」，直接封
//   5) 闸门：卡片 JSON 必须来自站内页面（签名 cookie / Sec-Fetch-Site / Referer）
//
// 另外给每个 HTML 响应插入零宽水印（10 位十六进制），把「谁在什么时候看了哪页」
// 记进 web/data/guard.log。别人抄走的正文里带着这串不可见字符，可据此溯源对质
// （web/guard-report.mjs --canary <串>）。
//
// 所有阈值都能用环境变量调，见文件末尾 CONFIG。改大了不用改代码。

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reverse as dnsReverse, resolve4 as dns4, resolve6 as dns6 } from 'node:dns/promises';
import { classifyUA } from './bots.mjs';

// ---------------------------------------------------------------- 配置

const HOUR = 3600_000;
const MIN = 60_000;

function num(name, dflt) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : dflt;
}

const CONFIG = {
  enabled: String(process.env.GUARD_MODE || 'enforce').toLowerCase() !== 'off',
  canary: String(process.env.GUARD_CANARY || '1') !== '0',
  logMax: num('GUARD_LOG_MAX', 8 * 1024 * 1024),
  // 各类配额：[容量(突发), 每秒回填]。下面这些数字是按「真人一页看几十秒」定的。
  quota: {
    browser: {
      page: [40, 0.5], //  30/分钟，突发 40
      data: [60, 1], //     60/分钟
      asset: [400, 20], //  图片/JS/CSS，正常一页几十张图
      api: [60, 1],
      ask: [20, 1 / 3], //   问答复用旧口径：20 次/分钟
    },
    slow: {
      page: [12, 0.15],
      data: [15, 0.25],
      asset: [120, 6],
      api: [15, 0.25],
      ask: [5, 0.08],
    },
    search: {
      page: [300, 5],
      data: [120, 2],
      asset: [2000, 50],
      api: [120, 2],
      ask: [0, 0],
    },
  },
  // 爬取形态：15 分钟内抓了 250 张以上不同卡片 → 封 1 小时
  crawlWindow: num('GUARD_CRAWL_WINDOW_MS', 15 * MIN),
  crawlMax: num('GUARD_CRAWL_MAX', 250),
  // 触发限速后 10 分钟内再犯 5 次 → 封 30 分钟
  strikesMax: num('GUARD_STRIKES_MAX', 5),
  strikeWindow: num('GUARD_STRIKE_WINDOW_MS', 10 * MIN),
  strikeBlock: num('GUARD_STRIKE_BLOCK_MS', 30 * MIN),
  // 同一个 IP 被 UA 拒绝太多次（AI 爬虫一轮几百张图）→ 直接封 IP，免得每条都跑一遍
  uaMax: num('GUARD_UA_MAX', 50),
  uaWindow: num('GUARD_UA_WINDOW_MS', 10 * MIN),
  uaBlock: num('GUARD_UA_BLOCK_MS', 6 * HOUR),
  honeypotBlock: num('GUARD_HONEYPOT_BLOCK_MS', 24 * HOUR),
  crawlBlock: num('GUARD_CRAWL_BLOCK_MS', 60 * MIN),
  // 内部路径探测：1 小时 8 次 → 封 2 小时（读者点到旧链接不该被重罚，扫描器会连试几十个）
  internalMax: num('GUARD_INTERNAL_MAX', 8),
  internalWindow: num('GUARD_INTERNAL_WINDOW_MS', 60 * MIN),
  internalBlock: num('GUARD_INTERNAL_BLOCK_MS', 2 * HOUR),
};

const COOKIE = 'sh_g';
const COOKIE_TTL = 2 * HOUR;

// ---------------------------------------------------------------- 路径归类

// 内部数据 / 源码：对外一律 404（不是 403，不确认它存在）
const RESERVED_ROOT = /^\/(?:claims-index|docx-index|photo-audit2?|photo-dups|photo-near-dups|photo-index|zigen|alias-audit|zizu-bad)\.json$/;
const RESERVED_CARDS = /^\/cards\/(?:index\.json|slim\.json|slim\.js|alias-index\.json)$/;
const SOURCE_EXT = /\.(?:mjs|py|ps1|sh|cmd|bat|md|log|bak|sql|yml|yaml|ini|env)$/i;
// 内部工具页（app/test/card_s 都是开发用的，对外 404；本机直连仍可开）
const INTERNAL_PAGE = /^\/(?:app|test|card_s)\.html$/;
// 探测这些路径的不是正常读者，拉黑
const HONEYPOT = /^\/(?:__hp\/|wp-admin|wp-login|wp-content|wp-includes|xmlrpc\.php|phpmyadmin|admin\.php|\.env(?:\.|$)|\.git(?:\/|$)|\.svn|\.DS_Store|config\.json$|backup|export|dump|server\.mjs$|member\.mjs$|guard\.mjs$|bots\.mjs$|package\.json$)/i;
const INTERNAL_DIR = /^\/(?:knowledge|memory|data|intake|deploy|tools|prompts|sources|\.runtime|\.local|node_modules)(?:\/|$)/i;

/** 请求归类：honeypot / internal / ask / api / data / page / asset */
export function classifyPath(pathname) {
  const p = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (HONEYPOT.test(p)) return 'honeypot';
  if (INTERNAL_DIR.test(p)) return 'internal';
  if (RESERVED_ROOT.test(p) || RESERVED_CARDS.test(p) || SOURCE_EXT.test(p) || INTERNAL_PAGE.test(p)) return 'internal';
  if (p === '/robots.txt') return 'asset';
  if (/^\/api\/ask\/?$/.test(p)) return 'ask';
  if (/^\/api(?:\/|$)/.test(p)) return 'api';
  if (/^\/cards\/[^/]+\.(?:json|js)$/.test(p)) return 'data';
  if (/^\/glyphs\/.*\.(?:json|js)$/.test(p)) return 'data';
  if (/\.html?$/i.test(p) || !/\.[a-z0-9]+$/i.test(p)) return 'page';
  return 'asset';
}

// ---------------------------------------------------------------- 客户端 IP

/**
 * 真实客户端 IP。
 * 只有「连接到本机的对端是回环」时才相信转发头——否则任何直连都能自带
 * CF-Connecting-IP 冒充别人（或把自己伪装成内网）。
 */
export function clientIpOf(req) {
  const peer = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
  const local = peer === '127.0.0.1' || peer === '::1';
  if (local) {
    const cf = String((req.headers && req.headers['cf-connecting-ip']) || '').trim();
    if (cf && /^[0-9a-fA-F:.]{3,45}$/.test(cf)) return { ip: cf, viaEdge: true, peer };
    const xff = String((req.headers && req.headers['x-forwarded-for']) || '').split(',')[0].trim();
    if (xff && /^[0-9a-fA-F:.]{3,45}$/.test(xff)) return { ip: xff, viaEdge: true, peer };
  }
  return { ip: peer || '0.0.0.0', viaEdge: false, peer };
}

// ---------------------------------------------------------------- 零宽水印

const ZW0 = '\u200B'; // 0
const ZW1 = '\u200C'; // 1
const MARK = '\u2060'; // 词连接符，作水印起止标记

/** 把 10 位十六进制 token 编成零宽字符串（正文里不可见，复制会随身带走） */
export function encodeCanary(token) {
  let out = MARK;
  for (const ch of String(token || '')) {
    const v = parseInt(ch, 16);
    if (!Number.isFinite(v)) continue;
    for (let i = 3; i >= 0; i -= 1) out += (v >> i) & 1 ? ZW1 : ZW0;
  }
  return out + MARK;
}

/** 从任意文本里取回水印 token（可能多个） */
export function decodeCanary(text) {
  const found = [];
  const re = /\u2060([\u200B\u200C]+)\u2060/g;
  let m;
  while ((m = re.exec(String(text || '')))) {
    let hex = '';
    for (let i = 0; i + 4 <= m[1].length; i += 4) {
      let v = 0;
      for (let k = 0; k < 4; k += 1) v = (v << 1) | (m[1][i + k] === ZW1 ? 1 : 0);
      hex += v.toString(16);
    }
    if (hex) found.push(hex);
  }
  return found;
}

// ---------------------------------------------------------------- 工具

function cookieOf(req, name) {
  const raw = String((req.headers && req.headers.cookie) || '');
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

// ---------------------------------------------------------------- 守卫

/**
 * @param {object} opts
 * @param {string} opts.dataDir           状态与日志目录（web/data）
 * @param {string} opts.secret            签名密钥（复用 member.mjs 的 secret.key）
 * @param {(s:string)=>void} [opts.log]   接进服务自身日志
 */
export function createGuard(opts) {
  const dataDir = opts.dataDir;
  const secret = String(opts.secret || 'dev-secret');
  const say = typeof opts.log === 'function' ? opts.log : () => {};
  const cfg = { ...CONFIG, ...(opts.config || {}) };
  if (opts.quota) cfg.quota = { ...cfg.quota, ...opts.quota };

  try {
    mkdirSync(dataDir, { recursive: true });
  } catch {
    /* 目录建不了也不致命，日志会静默失败 */
  }
  const BLOCK_FILE = join(dataDir, 'guard-blocks.json');
  const LOG_FILE = join(dataDir, 'guard.log');
  const KEY_FILE = join(dataDir, 'guard-token.txt');

  // 运维口令：绕过 UA/限速（本机 curl 自测、监控探活用），只认请求头，不进 URL
  let opsKey = String(process.env.GUARD_KEY || '').trim();
  if (!opsKey && existsSync(KEY_FILE)) opsKey = readFileSync(KEY_FILE, 'utf8').trim();
  if (!opsKey) {
    opsKey = randomBytes(12).toString('base64url');
    try {
      writeFileSync(KEY_FILE, opsKey);
    } catch {
      /* 忽略 */
    }
  }

  const hmac = (v) => createHmac('sha256', secret).update(v).digest('hex').slice(0, 32);

  // ---- 状态 ----
  const buckets = new Map(); // `${ip}|${kind}` -> {t, at}
  const strikes = new Map(); // ip -> {n, at}
  const uaHits = new Map(); // ip -> {n, at}
  const logBudget = new Map(); // ip -> {n, at}，防止单 IP 刷爆日志
  const internalHits = new Map(); // ip -> {n, at}
  const crawlSeen = new Map(); // ip -> {ids:Set, at}
  const botCache = new Map(); // ip -> {ok, until, name}
  const blocks = new Map(); // ip -> {until, reason}
  const stats = { since: Date.now(), requests: 0, blocked: 0, limited: 0, byReason: {} };
  let logSize = 0;
  let dirty = false;
  let blockMtime = 0;

  try {
    logSize = existsSync(LOG_FILE) ? statSync(LOG_FILE).size : 0;
  } catch {
    logSize = 0;
  }

  function loadBlocks() {
    blocks.clear();
    blockMtime = 0;
    dirty = false;
    try {
      blockMtime = statSync(BLOCK_FILE).mtimeMs;
      const raw = JSON.parse(readFileSync(BLOCK_FILE, 'utf8'));
      for (const [ip, v] of Object.entries(raw || {})) {
        if (v && Number(v.u) > Date.now()) blocks.set(ip, { until: Number(v.u), reason: String(v.r || '') });
      }
    } catch {
      /* 没有封禁文件，或内容坏了：就当全空 */
    }
  }
  loadBlocks();

  // ---- 日志 ----
  function logLine(obj) {
    try {
      if (logSize > cfg.logMax) {
        try {
          renameSync(LOG_FILE, LOG_FILE + '.1');
        } catch {
          /* 旧文件被占用就算了，直接追加 */
        }
        logSize = 0;
      }
      const s = JSON.stringify(obj) + '\n';
      appendFileSync(LOG_FILE, s);
      logSize += s.length;
    } catch {
      /* 日志失败不能影响响应 */
    }
  }

  // 拦截日志限流：一个 IP 每分钟最多 30 条，防止爬虫一轮几百张图把日志刷满
  function blockLog(obj) {
    const now = obj.t || Date.now();
    let b = logBudget.get(obj.ip);
    if (!b || now - b.at > MIN) {
      b = { n: 0, at: now };
      logBudget.set(obj.ip, b);
    }
    if (b.n >= 30) return;
    b.n += 1;
    logLine(obj);
  }

  function saveBlocks() {
    if (!dirty) return;
    dirty = false;
    const out = {};
    const now = Date.now();
    for (const [ip, v] of blocks) if (v.until > now) out[ip] = { u: v.until, r: v.reason };
    try {
      writeFileSync(BLOCK_FILE, JSON.stringify(out));
      blockMtime = statSync(BLOCK_FILE).mtimeMs;
    } catch {
      /* 忽略 */
    }
  }

  function blockIp(ip, ms, reason) {
    const until = Date.now() + ms;
    const old = blocks.get(ip);
    if (!old || old.until < until) {
      blocks.set(ip, { until, reason });
      dirty = true;
      saveBlocks();
    }
  }

  // ---- 配额 ----
  function take(key, cap, rate, now) {
    let b = buckets.get(key);
    if (!b) {
      b = { t: cap, at: now };
      buckets.set(key, b);
    } else {
      const dt = Math.max(0, (now - b.at) / 1000);
      b.t = Math.min(cap, b.t + dt * rate);
      b.at = now;
    }
    if (b.t < 1) return { ok: false, wait: Math.max(1, Math.ceil((1 - b.t) / Math.max(rate, 0.001))) };
    b.t -= 1;
    return { ok: true };
  }

  function strike(ip, now) {
    const s = strikes.get(ip);
    if (!s || now - s.at > cfg.strikeWindow) {
      strikes.set(ip, { n: 1, at: now });
      return;
    }
    s.n += 1;
    if (s.n >= cfg.strikesMax) {
      strikes.delete(ip);
      blockIp(ip, cfg.strikeBlock, 'rate');
    }
  }

  // UA 被拒次数：AI 爬虫往往一口气抓几千张图，超过阈值直接封 IP（连浏览器 UA 也不放）
  function uaStrike(ip, now) {
    const h = uaHits.get(ip);
    const n = !h || now - h.at > cfg.uaWindow ? 1 : h.n + 1;
    uaHits.set(ip, { n, at: now });
    if (n >= cfg.uaMax) blockIp(ip, cfg.uaBlock, 'ua');
    return n;
  }

  // ---- 搜索引擎反查（防冒充；异步，不拖慢首字节）----
  function verifyBot(ip, bot) {
    botCache.set(ip, { ok: false, until: Date.now() + 30 * MIN, name: bot.name, pending: true });
    (async () => {
      let ok = false;
      try {
        const names = await dnsReverse(ip);
        const host = String((names && names[0]) || '').toLowerCase().replace(/\.$/, '');
        const suffixOk = host && bot.dns.some((d) => host === d || host.endsWith('.' + d));
        if (suffixOk) {
          const want = /:/.test(ip) ? await dns6(host) : await dns4(host);
          ok = (want || []).some((a) => String(a) === ip);
        }
      } catch {
        ok = false;
      }
      botCache.set(ip, { ok, until: Date.now() + (ok ? 6 * HOUR : 30 * MIN), name: bot.name });
    })();
  }

  // ---- cookie / 闸门 ----
  function signedCookie(ip) {
    const ts = Date.now();
    return `${ts}.${hmac(`g:${ts}:${ip}`)}`;
  }

  function cookieOk(req, ip) {
    const raw = cookieOf(req, COOKIE);
    if (!raw) return false;
    const i = raw.lastIndexOf('.');
    if (i < 0) return false;
    const ts = Number(raw.slice(0, i));
    const sig = raw.slice(i + 1);
    if (!Number.isFinite(ts) || Date.now() - ts > COOKIE_TTL) return false;
    if (!safeEqual(sig, hmac(`g:${ts}:${ip}`))) return false;
    return true;
  }

  function sameSite(req) {
    const host = String((req.headers && req.headers.host) || '').toLowerCase();
    const sfs = String((req.headers && req.headers['sec-fetch-site']) || '').toLowerCase();
    if (sfs === 'same-origin' || sfs === 'same-site') return true;
    const ref = String((req.headers && req.headers.referer) || '');
    if (!ref) return false;
    try {
      const h = new URL(ref).host.toLowerCase();
      return h === host || (host && h.endsWith('.' + host));
    } catch {
      return false;
    }
  }

  /** 卡片 JSON 只给「从站内页面点进来的」请求；搜索引擎与运维口令豁免 */
  function dataGateOk(req, ip) {
    return cookieOk(req, ip) || sameSite(req);
  }

  // 让守卫的 cookie 与业务 cookie 并存（不覆盖 shop 的 Set-Cookie）
  function armCookie(res, value) {
    const original = res.writeHead.bind(res);
    let armed = true;
    res.writeHead = function patched(statusCode, ...rest) {
      if (armed) {
        armed = false;
        const line = `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(COOKIE_TTL / 1000)}`;
        const cur = res.getHeader('set-cookie');
        if (!cur) res.setHeader('Set-Cookie', line);
        else {
          const arr = Array.isArray(cur) ? cur.slice() : [String(cur)];
          if (!arr.some((c) => String(c).startsWith(COOKIE + '='))) arr.push(line);
          res.setHeader('Set-Cookie', arr);
        }
      }
      return original(statusCode, ...rest);
    };
  }

  // ---- 判定 ----
  function fail(info, status, reason, extra = {}) {
    if (!info.local) {
      stats.blocked += 1;
      stats.byReason[reason] = (stats.byReason[reason] || 0) + 1;
    }
    return { action: 'block', status, reason, ...extra, ...info };
  }

  /**
   * 请求入口。返回 { action:'pass'|'block', ... }。
   * 不直接写响应——怎么回复交给 server（HTML 要人话，API 要 JSON）。
   */
  async function check(req, res, url) {
    const now = Date.now();
    const { ip, viaEdge } = clientIpOf(req);
    const ua = String((req.headers && req.headers['user-agent']) || '');
    const path = (url && url.pathname) || '/';
    const method = String(req.method || 'GET').toUpperCase();
    const info = { ip, ua, path, method, kind: 'page', cls: 'browser', local: !viaEdge };

    // 本机直连（守护脚本、自测）没有转发头，不是外网流量，放行
    if (!viaEdge) return { action: 'pass', ...info };

    if (!cfg.enabled) return { action: 'pass', ...info };
    stats.requests += 1;

    if (!['GET', 'HEAD', 'POST'].includes(method)) return fail(info, 405, 'method');

    // 运维口令：本机 curl 自测、监控探活
    if (opsKey && safeEqual(req.headers['x-guard-key'], opsKey)) return { action: 'pass', ...info, ops: true };

    // 1) UA
    const c = classifyUA(ua);
    info.cls = c.cls;
    if (c.cls === 'ai' || c.cls === 'seo' || c.cls === 'tool' || c.cls === 'empty') {
      const n = uaStrike(ip, now);
      blockLog({ t: now, ip, m: method, p: path, s: 403, r: 'ua', n, ua: ua.slice(0, 160), b: c.name || c.cls });
      return fail(info, 403, 'ua');
    }

    // 2) 路径
    const kind = classifyPath(path);
    info.kind = kind;
    if (kind === 'honeypot') {
      // 搜索引擎顺着旧链接或爬虫规则来踩是正常的，回 404 就好，不要封它
      if (c.cls === 'search') {
        logLine({ t: now, ip, m: method, p: path, s: 404, r: 'honeypot', b: c.name });
        return fail(info, 404, 'honeypot');
      }
      blockIp(ip, cfg.honeypotBlock, 'honeypot');
      blockLog({ t: now, ip, m: method, p: path, s: 403, r: 'honeypot', ua: ua.slice(0, 120) });
      return fail(info, 403, 'honeypot');
    }
    if (kind === 'internal') {
      if (c.cls !== 'search') {
        const h = internalHits.get(ip);
        const n = !h || now - h.at > cfg.internalWindow ? 1 : h.n + 1;
        internalHits.set(ip, { n, at: now });
        if (n >= cfg.internalMax) blockIp(ip, cfg.internalBlock, 'internal');
        blockLog({ t: now, ip, m: method, p: path, s: 404, r: 'internal', n, ua: ua.slice(0, 120) });
      }
      return fail(info, 404, 'internal');
    }

    // 3) 已在黑名单（封禁文件被人工改过就先重载，便于就地解封，不必重启）
    let bl = blocks.get(ip);
    if (bl && bl.until > now) {
      try {
        const m = existsSync(BLOCK_FILE) ? statSync(BLOCK_FILE).mtimeMs : 0;
        if (m !== blockMtime) {
          loadBlocks();
          bl = blocks.get(ip);
        }
      } catch {
        /* 忽略 */
      }
    }
    if (bl) {
      if (bl.until > now) {
        blockLog({ t: now, ip, m: method, p: path, s: 429, r: bl.reason, until: bl.until });
        return fail(info, 429, bl.reason, { retryAfter: Math.max(1, Math.ceil((bl.until - now) / 1000)) });
      }
      blocks.delete(ip);
    }

    // 4) 搜索引擎要验明正身；未验证先按普通访客算
    let cls = c.cls === 'search' ? 'browser' : c.cls === 'slow' ? 'slow' : 'browser';
    if (c.cls === 'search') {
      const v = botCache.get(ip);
      if (!v || v.until < now) verifyBot(ip, c.bot);
      else if (v.ok) cls = 'search';
    }
    info.cls = cls;

    // 5) 配额
    const table = cfg.quota[cls] || cfg.quota.browser;
    const [cap, rate] = table[kind] || table.page || [40, 0.5];
    const gate = take(`${ip}|${kind}`, cap, rate, now);
    if (!gate.ok) {
      stats.limited += 1;
      strike(ip, now);
      blockLog({ t: now, ip, m: method, p: path, s: 429, r: 'rate', k: kind, wait: gate.wait, ua: ua.slice(0, 120) });
      return fail(info, 429, 'rate', { retryAfter: gate.wait });    }

    // 6) 爬取形态：抓得多不要紧，抓得「广」才露馅
    if (kind === 'page' || kind === 'data') {
      let cr = crawlSeen.get(ip);
      if (!cr || now - cr.at > cfg.crawlWindow) {
        cr = { ids: new Set(), at: now };
        crawlSeen.set(ip, cr);
      }
      if (cr.ids.size === 0) cr.at = now;
      cr.ids.add(path);
      if (cr.ids.size > cfg.crawlMax) {
        blockIp(ip, cfg.crawlBlock, 'crawl');
        blockLog({ t: now, ip, m: method, p: path, s: 429, r: 'crawl', n: cr.ids.size });
        return fail(info, 429, 'crawl', { retryAfter: Math.floor(cfg.crawlBlock / 1000) });
      }
    }

    // 7) 卡片数据闸门
    if (kind === 'data' && /^\/cards\//.test(path) && cls !== 'search' && !dataGateOk(req, ip)) {
      blockLog({ t: now, ip, m: method, p: path, s: 403, r: 'gate', ua: ua.slice(0, 120) });
      return fail(info, 403, 'gate');
    }

    // 8) 给正常页面发通行证与零宽水印
    if (kind === 'page') {
      armCookie(res, signedCookie(ip));
      if (cfg.canary) {
        const token = randomBytes(5).toString('hex');
        info.canary = token;
        res.__shCanary = token;
        logLine({ t: now, ip, m: method, p: path, s: 200, k: 'page', c: token, ua: ua.slice(0, 120) });
      }
    }
    return { action: 'pass', ...info };
  }

  /** 统一的拒绝响应：HTML 给人话，API/数据给 JSON */
  function reject(res, g) {
    const retry = g.retryAfter ? { 'retry-after': String(g.retryAfter) } : {};
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-robots-tag', 'noindex');
    for (const [k, v] of Object.entries(retry)) res.setHeader(k, v);
    const status = g.status || 403;

    if (status === 404) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('404');
    }
    const wantsJson =
      g.kind === 'data' || g.kind === 'api' || g.kind === 'ask' || /^\/api\//.test(g.path || '');
    if (wantsJson) {
      const msg =
        g.reason === 'gate'
          ? '卡片数据请在网页中打开。'
          : g.reason === 'ua'
            ? '本站不向自动化程序提供数据。'
            : g.reason === 'rate' || g.reason === 'crawl'
              ? '请求过于频繁，请稍后再试。'
              : '请求被拒绝。';
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: msg }));
    }
    const html =
      '<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>访问受限</title>' +
      '<style>body{font:16px/1.9 "Microsoft YaHei",sans-serif;max-width:640px;margin:18vh auto;padding:0 22px;color:#333}' +
      'h1{font-size:22px;color:#8a5a2b}a{color:#8a5a2b}small{color:#999}</style>' +
      '<h1>访问受限</h1>' +
      (status === 429
        ? '<p>这个 IP 的请求太密了。本站的字卡是逐条校过的内容，扛不住批量抓取，请过一会儿再访问。</p>'
        : '<p>本站不向自动化程序提供数据。</p>') +
      '<p>正常读者请缓解几秒后刷新，或回到 <a href="/">首页</a>。若因误判无法访问，请把时间、网络环境发到站点联系方式。</p>' +
      '<small>系统汉字 · 内容受著作权保护，未经许可不得批量抓取、镜像或转载。</small>';
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(html);
  }

  /**
   * 给 HTML 注入零宽水印（每页一次）。
   * 不往页面里塞隐藏的蜜罐链接：搜索引擎会顺着链接来踩，把 Googlebot 封了得不偿失。
   */
  function inject(html, g) {
    const out = String(html || '');
    if (!out || !cfg.canary || !g || !g.canary) return out;
    const token = encodeCanary(g.canary);
    // 优先塞进标题（h2/h1）正文，其次塞在 body 开头；零宽字符对读者不可见
    if (out.includes('</h2>')) return out.replace('</h2>', token + '</h2>');
    if (out.includes('</h1>')) return out.replace('</h1>', token + '</h1>');
    const m = out.match(/<body[^>]*>/i);
    return m ? out.replace(m[0], m[0] + token) : out;
  }

  // 定时清理：令牌桶 30 分钟没用就丢，封禁到期就删
  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of buckets) if (now - v.at > 30 * MIN) buckets.delete(k);
    for (const [k, v] of crawlSeen) if (now - v.at > cfg.crawlWindow) crawlSeen.delete(k);
    for (const [k, v] of strikes) if (now - v.at > cfg.strikeWindow) strikes.delete(k);
    for (const [k, v] of uaHits) if (now - v.at > cfg.uaWindow) uaHits.delete(k);
    for (const [k, v] of logBudget) if (now - v.at > MIN) logBudget.delete(k);
    for (const [k, v] of internalHits) if (now - v.at > cfg.internalWindow) internalHits.delete(k);
    for (const [k, v] of botCache) if (v.until < now) botCache.delete(k);
    for (const [k, v] of blocks) if (v.until < now) blocks.delete(k);
    // 运维手工改过封禁文件（删条目 = 解封）→ 自动重载，不用重启服务；
    // 放在回写之前，免得把人工改动盖掉
    try {
      const m = existsSync(BLOCK_FILE) ? statSync(BLOCK_FILE).mtimeMs : 0;
      if (m !== blockMtime) loadBlocks();
    } catch {
      /* 忽略 */
    }
    if (dirty) saveBlocks();
  }, 5 * MIN);
  if (sweeper.unref) sweeper.unref();

  return {
    cfg,
    check,
    reject,
    inject,
    decodeCanary,
    opsKey,
    stats: () => ({ ...stats, blocks: blocks.size, uaCache: botCache.size }),
    blockIp: (ip, ms, reason) => blockIp(ip, ms, reason),
    save: saveBlocks,
    close: () => {
      clearInterval(sweeper);
      saveBlocks();
    },
  };
}
