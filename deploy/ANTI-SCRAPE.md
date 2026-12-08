# 反爬与防盗用（2026-12-07 起）

> 一句话：**边缘挡明显是抓取器的、源站按真实 IP 限速并锁住数据入口、内容里埋可溯源的零宽水印。**
> 目标是让「整站镜像」从「一个脚本跑一夜」变成「要几十条代理、跑好几天、还留下可对质的痕迹」。

## 0. 三层各管什么

| 层 | 位置 | 管的事 |
| --- | --- | --- |
| 边缘 | Cloudflare（`deploy/cloudflare/anti-scrape.ps1`） | AI/脚本 UA 直接拒、内部文件拒、`/card/` 每 IP 限速、字形图长缓存；面板可再开「AI 训练爬虫 Block」 |
| 源站 | `web/guard.mjs`（`server.mjs` 请求入口） | 取真实 IP、UA 分类、路径白名单、令牌桶限速、爬取形态判定、卡片 JSON 闸门、蜜罐拉黑、日志与水印 |
| 内容 | `web/public/robots.txt` + 零宽水印 + 版权声明 | 明示不授权训练/镜像；抄走的正文带不可见标记，可反查 IP 与时间 |

**为什么源站必须自己算 IP**：站点在 Cloudflare 命名隧道后面，到了 `127.0.0.1:8088` 的每个请求 `remoteAddress` 都是 `127.0.0.1`。旧版限速按这个字段做，等于全站共用一个桶。现在只在对端是回环时才信 `CF-Connecting-IP`，直连时自填这个头无效。

## 1. 现在到底防住了什么

| 剽窃方式 | 现在的下场 |
| --- | --- |
| 整站镜像 `/card/<字>` 页面 | 每 IP **30 页/分钟**（突发 40）；15 分钟内抓 **250 个不同字卡** 直接封 1 小时 |
| 直接批量拉 `/cards/<字>.json` | 必须从站内页面发起的请求（签名 cookie 或 `Sec-Fetch-Site`），裸抓返回 403 |
| 拉全量索引 | `/cards/index.json`、`/cards/slim.json`、`/cards/slim.js`、`/cards/alias-index.json`、`/claims-index.json`、`/docx-index.json`、`/zigen.json` 等对外一律 **404**（内部工具仍可本机直连取） |
| 用 curl / python / headless 浏览器抓 | UA 直接 403 |
| AI 训练抓取（GPTBot、CCBot、ClaudeBot、Google-Extended、Bytespider…） | robots 全拒 + 源站 UA 403 + 边缘 UA block；名单在 `web/bots.mjs`，改一处三处生效 |
| 商业 SEO/数据爬虫（Ahrefs、Semrush、MJ12…） | 同上 |
| 扫描器探 `/wp-admin`、`/.git/`、`/knowledge/` | 命中即封 24 小时 |
| 盗链字形图 | 可选：Cloudflare Hotlink Protection（开了会丢 Google 图片展示，按需） |
| 抄正文改个名字发出去 | 每页正文埋 10 位十六进制零宽水印，`guard.log` 里有 IP、时间、路径，可反查（见 §4） |

**搜索引擎不受影响**：Googlebot / Bingbot / Baiduspider / Sogou / 360 / Yandex 等只要反查 DNS 确认是真身，就给高配额（300 页/分钟）；冒充这些 UA 的拿不到高配额，只能按普通访客算。

## 2. 阈值与环境变量

全部在 `web/guard.mjs` 顶部 `CONFIG`，可用环境变量覆盖（改完重启服务，守护任务一分钟内会自己拉起）：

| 变量 | 默认 | 含义 |
| --- | --- | --- |
| `GUARD_MODE` | `enforce` | 设 `off` 临时全关（排障用，别长期关） |
| `GUARD_CANARY` | `1` | 页面零宽水印，`0` 关 |
| `GUARD_KEY` | 自动生成 | 运维口令，见 `web/data/guard-token.txt`；请求头 `x-guard-key` |
| `GUARD_CRAWL_MAX` | `250` | 15 分钟内不同卡片数上限 |
| `GUARD_UA_MAX` | `50` | 同一 IP 10 分钟内被 UA 拒多少次后升级为封 IP（6 小时） |
| `GUARD_INTERNAL_MAX` | `8` | 同一 IP 1 小时内探内部路径几次后封 IP（2 小时） |
| `GUARD_STRIKES_MAX` | `5` | 触发限速后再犯几次升级为封禁 |
| `GUARD_HONEYPOT_BLOCK_MS` | `86400000` | 探路路径（`/wp-admin`、`/__hp/`、`/knowledge/` 等）命中封多久 |
| `GUARD_LOG_MAX` | `8388608` | 日志到 8MB 滚一份 `.1` |

日常不用动。真被大规模攻击时优先去 Cloudflare 开 Bot Fight Mode / 提安全级别，别把这里的数字调得太紧——调紧了先误伤的是手机网络下的真读者（运营商 CGNAT，一个出口 IP 后面几百人）。

## 3. 部署与验收

**源站（每次改 `guard.mjs` / `server.mjs` 后）**

```powershell
# 1) 自测（不启服务）
node web\test-guard.mjs

# 2) 起一个测试端口（不影响线上 8088）
$env:PORT='8099'; $env:SITE_URL='https://xitonghanzi.com'; node web\server.mjs

# 3) 另一个窗口跑端到端
node web\test-guard-live.mjs        # 默认打 http://127.0.0.1:8099

# 4) 重启 8088 换上新代码：写标记让守护任务自己停旧拉新（别硬杀进程）
.\tools\restart-web.ps1
#    若提示「禁止运行脚本」：
#    powershell -ExecutionPolicy Bypass -File tools\restart-web.ps1
```

**为什么不能直接 `Stop-Process`**：线上服务是「系统汉字-网页守护」计划任务在任务会话里拉起的，普通会话里 `Get-Process` / `Stop-Process` 会报「找不到进程」。`restart-web.ps1` 写 `web\data\restart.request`，守护任务下一轮（≤1 分钟）检测到后停旧拉新，再删标记。

**公网验收**

```powershell
node tools\check-live.mjs      # 18 项：正常页面 200、裸取数据 403/404、AI 爬虫 403、Googlebot 200
```

想看原始状态码（任何一台能正常访问的机器）：

```powershell
# 正常读者：200
curl.exe -s -o NUL -w "%{http_code}`n" https://xitonghanzi.com/
curl.exe -s -o NUL -w "%{http_code}`n" https://xitonghanzi.com/card/%E5%A3%AB

# 裸取数据：404
curl.exe -s -o NUL -w "%{http_code}`n" https://xitonghanzi.com/cards/index.json

# 抓取器：403
curl.exe -s -o NUL -w "%{http_code}`n" -A "GPTBot/1.1" https://xitonghanzi.com/
```

本机自测若被限速挡住，用运维口令（**只在源站有效**）：

```powershell
$k = Get-Content web\data\guard-token.txt -Raw
curl.exe -s -o NUL -w "%{http_code}`n" -H "x-guard-key: $($k.Trim())" -A "curl/8.5.0" http://127.0.0.1:8088/
```

> 边缘规则上线后，公网请求若自称 `curl/`、`python-requests`、`headlesschrome` 等，会在 Cloudflare 入口就被 403，**根本到不了源站**，运维口令自然也救不了。公网自测请带浏览器 UA（`tools\check-live.mjs` 已经这么做）；确实要用 curl 测公网，就临时在面板给这条 IP 加一条 Skip 规则，测完删掉。

**边缘（一次性）**

```powershell
$env:CF_API_TOKEN = '面板 → 头像 → 设置（Settings）→ User settings → API credentials → API tokens；权限 Zone.WAF Edit + Zone.Cache Rules Edit + Zone.Zone Read（新版界面已没有 My Profile，直接开 dash.cloudflare.com/profile/api-tokens 也行）'
.\deploy\cloudflare\anti-scrape.ps1 -Verify     # 看现在有什么
.\deploy\cloudflare\anti-scrape.ps1             # 预演
.\deploy\cloudflare\anti-scrape.ps1 -Apply      # 提交
```

> 免费版限速规则只有 **1 条**：计数周期固定 10 秒、缓解时长最长也是 10 秒、计数特征只支持 IP。脚本推的就是这个规格；若你面板里已有一条别的限速规则，`-Apply` 会因超限被拒，先决定留哪条。
>
> 缓存规则要 `Zone › Cache Rules › Edit`（面板权限组里在「Cache 和性能」组内，找「缓存规则」；Cloudflare 文档还要求 `Account Rulesets Edit`、`Account Filter Lists Edit`，一般建 zone 规则用不到）。**找不到这项权限就先加 `-SkipCache`**，只推 WAF 三条 + 限速——反爬核心就是这些，缓存只是加速图片。某个 phase 失败时脚本会继续推其余 phase，最后列出哪项没成功。

面板里还有几项，**按需处理**（都有代价，看完再决定）：

1. **推荐**：安全性 → 设置（Security → Settings）→ 筛选 **Bot traffic** → **AI Crawler and Agent access policies** → 把 **Training** 设为 **Block**（Search 保持 Allow，Agents 按需）→ Save。这是 Cloudflare 自带的 AI 训练爬虫开关，不挑战搜索引擎。
2. **不建议**：同页 **Bot Fight Mode**。免费版会对可疑机器人出 JS 挑战，且不能对指定路径跳过，百度等抓取器有误伤风险；源站已按 UA 拦，够用。
3. **不建议默认开**：同页筛选 **Client-side abuse** → **Hotlink Protection**。能挡盗链，但 Cloudflare 明确说会让图片在 Google 图片里不显示；真发现盗链再开。
4. 安全级别保持默认 **Medium**，**不要常开 Under Attack**（会挑战搜索引擎）。

上线后到百度搜索资源平台 / 必应 / Google Search Console 各「抓取诊断」一次 `/card/士`，确认仍是 200。若被 429，说明该 IP 被限速，等一分钟重试即可，不要急着关守卫。

## 4. 日常看什么、怎么溯源

```powershell
node web\guard-report.mjs                 # 最近 1 天：拦了多少、按原因、Top IP/路径/UA
node web\guard-report.mjs --days 7 --tail 30
```

`web/data/guard.log` 是 JSONL，一行一次记录：

- 通过：`{t,ip,m,p,s:200,k:"page",c:"水印token",ua}`（**每页一行**，用于溯源）
- 拦截：`{t,ip,m,p,s:403|404|429,r:"ua|rate|crawl|gate|honeypot|internal",...}`

**判断是不是真被盯上**：看 `拦截原因` 里 `crawl` / `rate` 的占比、Top IP 是不是集中在同一两条云厂商网段、`gate` 里有多少是 `python-requests` 一类。

**水印溯源**：从对方页面复制一段正文（含零宽字符），粘进命令：

```powershell
node web\guard-report.mjs --canary "<粘贴的正文片段>"
```

命中会列出时间、IP、路径。注意：日志只留最近 8MB（约几万条）；要紧的取证先 `Copy-Item web\data\guard.log 取证\guard-yyyyMMdd.log` 留档，再截图对方页面（带 URL 与时间）。

## 5. 误伤与解封

- **自己或监控被拦**：区分两层——被源站拦（429/403 `ua`）用 `x-guard-key` 请求头（`web/data/guard-token.txt`）；被边缘拦（403，事件里显示 `[sh-guard]` 规则）则运维口令无效，得改 UA 或在面板加 Skip 规则。不要把自己的 IP 写进白名单代码。
- **临时全关**：`$env:GUARD_MODE='off'` 后重启（只关源站守卫，不关边缘）；只在排障时用。
- **解封某个 IP**：把 `web/data/guard-blocks.json` 里对应条目删掉（或整个文件写成 `{}`）。下一次该 IP 的请求会触发重载，当场放行，**不用重启**；5 分钟一轮的巡检也会重载。注意别在爬虫正猛的时候改，它可能刚被封又被写回去——先看清 `until` 与 `reason`。
- **守护脚本的公网健康检查**会带 `x-guard-key`，所以本机 IP 被自己限速时不会误报「公网不通」。
- **内部工具页**：`/app.html`、`/test.html` 现在线上不可用（robots 屏蔽 + 守卫 404），需要时在本机 `http://127.0.0.1:8088/app.html` 打开。
- **SEO 页面被 429**：先查 `guard.log` 里该路径的原因；`card` 类 429 多是同一 IP 短时间翻太多字卡，属正常保护。

## 6. 真要维权时的取证清单

1. 本文件 + `web/public/robots.txt`（证明已明确声明不授权）+ 站点页脚版权署名；
2. `guard.log` 导出（对方 IP、UA、抓取节奏、时间）；
3. 水印命中记录（`--canary` 输出）；
4. 对方页面截图（含地址栏与系统时间）+ 与本站卡片的逐字比对（保留零宽字符）；
5. 平台投诉（搜索引擎快照删除、域名/主机商 abuse 邮箱）与律师函要点：著作权法意义上的「实质性相似」＋「接触（有抓取日志）」＋「不适用合理使用（商业性整站复制）」。

## 7. 明确不做的事

- **全站验证码 / 登录墙**：会毁掉 SEO 与阅读体验，等于把 2.5 万条 sitemap 白交出去；
- **封整段 IP / 封海外**：运营商 CGNAT 与公司出口会误伤大量真读者；
- **常开 Under Attack**：搜索引擎也会被挑战，收录掉得比抓取快；
- **在 robots 里 Disallow 搜索引擎**：只 Disallow AI 与商业爬虫，别把 `*` 写死。

## 8. 已知取舍

- 搜索引擎高配额依赖 DNS 反查；反查失败时按普通访客算（页面 40 突发 / 30 每分钟），正常抓取够用，只是慢一点。
- 运维口令是万能钥匙：能绕 UA 与路径，别写进公开文档、别贴群。
- 限速状态在内存里，重启即清空；封禁落盘在 `web/data/guard-blocks.json`。
- 图片不做 cookie 闸门（社交平台预览、微信分享需要直取），靠边缘缓存 + 防盗链 + 单 IP 限速。
- 探路路径（`/wp-admin`、`/.git/`、`/__hp/` 等）对普通访客与抓取器命中即封；对自称搜索引擎的 UA 只回 404，避免把 Googlebot/Baiduspider 一并封了。
- 页面里不放隐藏的蜜罐链接：搜索引擎会顺着链接踩进来，得不偿失；只保留探路路径与零宽水印。
- 家里上行带宽仍是瓶颈：边缘缓存 `/glyphs/`、`/img/` 后，重复访问不再回源。
