// bots.mjs — 爬虫特征库（guard.mjs 与 tools/seo-build.mjs 共用，只此一份）
//
// 分五类：
//   ai       AI 训练/问答抓取器：一律拒（robots 与源站 UA 两道）
//   seo      商业 SEO/数据抓取器：一律拒
//   tool     脚本/自动化工具：一律拒（浏览器不会自称 curl/python/HeadlessChrome）
//   search   搜索引擎：放行，但要反查 DNS 确认不是冒充（见 guard.mjs）
//   slow     抓得凶、但会带来站外分发的爬虫：限速放行，不硬拒
//
// 改这张表就等于改策略；robots.txt 的 AI 组由 tools/seo-build.mjs 从这里读，别再手写一份。

/** AI 训练/问答抓取器（拒绝） */
export const AI_BOTS = [
  'GPTBot',
  'ChatGPT-User',
  'OAI-SearchBot',
  'ClaudeBot',
  'Claude-Web',
  'anthropic-ai',
  'CCBot',
  'Google-Extended',
  'Applebot-Extended',
  'PerplexityBot',
  'Perplexity-User',
  'cohere-ai',
  'Meta-ExternalAgent',
  'Amazonbot',
  'Diffbot',
  'ImagesiftBot',
  'Omgilibot',
  'AI2Bot',
  'YouBot',
  'Timpibot',
  'Webzio-Extended',
];

/** 商业 SEO / 数据抓取器（拒绝） */
export const SEO_BOTS = [
  'AhrefsBot',
  'SemrushBot',
  'MJ12bot',
  'DotBot',
  'BLEXBot',
  'DataForSeoBot',
  'SerpstatBot',
  'LinkdexBot',
  'Screaming Frog',
  'CensysInspect',
  'NetcraftSurveyAgent',
  'Shodan',
];

/** 脚本/自动化工具特征（拒绝）。浏览器不会带这些串。 */
export const TOOL_UA_RE =
  /(?:^|[^a-z])(?:curl|wget|python-requests|python-urllib|python-httpx|httpx|aiohttp|scrapy|node-fetch|undici|axios|okhttp|apache-httpclient|httpclient|go-http-client|java\/|libwww-perl|postmanruntime|insomnia|restsharp|powershell|winhttp|headlesschrome|phantomjs|puppeteer|playwright|selenium|webdriver|mechanize|masscan|zgrab|nikto|sqlmap|nmap)(?:[^a-z]|$)/i;

/** 抓得凶但会带来分发的爬虫：限速，不硬拒（按 UA 认，不反查） */
export const SLOW_UA_RE = /bytespider|petalbot|yisouspider|sogou\s*web|sm-shenma|shenmaspider/i;

/** 搜索引擎：UA 命中后还要 DNS 反查域名后缀，确认不是冒充 */
export const SEARCH_BOTS = [
  { name: 'Googlebot', ua: /googlebot|google-inspectiontool|storebot-google|googleother/i, dns: ['googlebot.com', 'google.com'] },
  { name: 'Bingbot', ua: /bingbot|bingpreview|adidxbot|msnbot/i, dns: ['search.msn.com', 'bing.com'] },
  { name: 'Baiduspider', ua: /baiduspider|baidu\.com\/search/i, dns: ['baidu.com', 'baidu.jp'] },
  { name: 'Sogou', ua: /sogou\s*(?:web|inst|spider)/i, dns: ['sogou.com'] },
  { name: '360Spider', ua: /360spider|haosouspider/i, dns: ['360.cn', 'haosou.com'] },
  { name: 'Yandex', ua: /yandex(?:bot|images|mobilebot|accessibility)/i, dns: ['yandex.com', 'yandex.ru', 'yandex.net'] },
  { name: 'DuckDuckBot', ua: /duckduckbot/i, dns: ['duckduckgo.com'] },
  { name: 'Applebot', ua: /applebot/i, dns: ['applebot.apple.com', 'apple.com'] },
  { name: 'YisouSpider', ua: /yisouspider/i, dns: ['yisou.com'] },
  { name: 'Shenma', ua: /shenmaspider|sm-shenma/i, dns: ['sm.cn'] },
];

const AI_RE = new RegExp(AI_BOTS.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');
const SEO_RE = new RegExp(SEO_BOTS.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');

/**
 * 判定 UA 归属。
 * @returns {{cls:'empty'|'ai'|'seo'|'tool'|'search'|'slow'|'browser', name?:string, bot?:object}}
 */
export function classifyUA(ua) {
  const s = String(ua || '').trim();
  if (!s) return { cls: 'empty' };
  // 先判 AI：Applebot-Extended 要落在 AI，不能被 Applebot 抢走
  if (AI_RE.test(s)) return { cls: 'ai', name: s.match(AI_RE)[0] };
  if (SEO_RE.test(s)) return { cls: 'seo', name: s.match(SEO_RE)[0] };
  if (TOOL_UA_RE.test(s)) return { cls: 'tool', name: s.match(TOOL_UA_RE)[0] };
  const bot = SEARCH_BOTS.find((b) => b.ua.test(s));
  if (bot) return { cls: 'search', name: bot.name, bot };
  if (SLOW_UA_RE.test(s)) return { cls: 'slow', name: s.match(SLOW_UA_RE)[0] };
  return { cls: 'browser' };
}

/** 该 UA 是否在「硬拒」之列（便于 server 端只调一次） */
export function isHardBlockUA(ua) {
  const c = classifyUA(ua).cls;
  return c === 'ai' || c === 'seo' || c === 'tool' || c === 'empty';
}
