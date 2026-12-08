# anti-scrape.ps1 — 把反爬规则推到 Cloudflare 边缘（免费版够用）
#
# 为什么要在边缘再做一层：源站（web/guard.mjs）扛得住限速，但每一次被拒的请求
# 仍然要经过家里的上行带宽。把「明知是抓取器」的请求在 Cloudflare 入口就挡掉，
# 源站只服务真人和搜索引擎。
#
# 免费版额度：自定义 WAF 规则 5 条、限速规则 1 条（计数周期固定 10 秒、缓解时长最长也是
# 10 秒、计数特征只支持 IP）、缓存规则 10 条。本脚本只建 3 条自定义 + 1 条限速 +
# 1 条图片缓存，标题都带 [sh-guard] 前缀，重复执行只替换自己那几条，不动你在面板里
# 手建的其他规则；若同 phase 还没有入口规则集，会改为新建。
#
# 用法：
#   $env:CF_API_TOKEN = '面板 → 头像 → 设置（Settings）→ User settings → API credentials → API tokens 里建；'`n#                       权限 Zone.WAF Edit + Zone.Cache Rules Edit + Zone.Zone Read（新版界面已没有 My Profile 入口）
#   .\deploy\cloudflare\anti-scrape.ps1                      # 只打印，不提交（默认）
#   .\deploy\cloudflare\anti-scrape.ps1 -Apply               # 真的提交
#   .\deploy\cloudflare\anti-scrape.ps1 -Verify              # 看边缘现在有什么规则
#
# 注意：PowerShell 5.1 会把无 BOM 的 UTF-8 当 ANSI，本文件必须存成带 BOM 的 UTF-8。

param(
    [string]$Zone = 'xitonghanzi.com',
    [string]$Token = $env:CF_API_TOKEN,
    [switch]$Apply,
    [switch]$Verify,
    # 只建 WAF 三条 + 限速，不碰缓存规则（令牌没有 Cache Rules 权限时用）
    [switch]$SkipCache,
    # 打印实际发送的 JSON（排错用）
    [switch]$ShowPayload
)

$ErrorActionPreference = 'Stop'
$API = 'https://api.cloudflare.com/client/v4'

# Windows PowerShell 5.1 在部分机器上默认只开 TLS 1.0，调 Cloudflare API 会报
# 「无法建立 SSL/TLS 的安全通道」；这里显式开 1.2（PowerShell 7 会忽略）。
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

if (-not $Token) {
    throw '缺 API 令牌：先 set $env:CF_API_TOKEN，或 -Token 传入。核心规则要 Zone.WAF Edit + Zone.Zone Read；带缓存规则再加 Zone.Cache Rules Edit（找不到权限就加 -SkipCache）。'
}
$Headers = @{ Authorization = "Bearer $Token"; 'Content-Type' = 'application/json' }

# 用 HttpClient 而不是 Invoke-RestMethod：后者出错时经常拿不到响应正文，
# 而 Cloudflare 的 400 只有正文里的 errors[].message 才说清哪个字段不对。
try { Add-Type -AssemblyName System.Net.Http -ErrorAction Stop } catch { }
$script:httpClient = $null
try {
    $script:httpClient = New-Object System.Net.Http.HttpClient
    $script:httpClient.Timeout = [TimeSpan]::FromSeconds(40)
} catch { }

function Api {
    param([string]$Method, [string]$Path, $Body)
    $json = $null
    if ($null -ne $Body) { $json = ($Body | ConvertTo-Json -Depth 12 -Compress) }
    if ($ShowPayload -and $json) { Write-Host ('  [发送] ' + $json) -ForegroundColor DarkGray }

    if ($script:httpClient) {
        $req = New-Object System.Net.Http.HttpRequestMessage
        $req.Method = New-Object System.Net.Http.HttpMethod($Method)
        $req.RequestUri = New-Object Uri("$API$Path")
        $req.Headers.Authorization = New-Object System.Net.Http.Headers.AuthenticationHeaderValue('Bearer', $Token)
        if ($json) {
            $req.Content = New-Object System.Net.Http.StringContent($json, [Text.Encoding]::UTF8, 'application/json')
        }
        $resp = $script:httpClient.SendAsync($req).GetAwaiter().GetResult()
        $text = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        if (-not $resp.IsSuccessStatusCode) {
            if (-not $text) { $text = '(Cloudflare 未返回正文)' }
            throw "Cloudflare API $Method $Path → HTTP $([int]$resp.StatusCode)`n$text"
        }
        if (-not $text) { return $null }
        return ($text | ConvertFrom-Json)
    }

    # 兜底（拿不到 HttpClient 时）
    $call = @{ Method = $Method; Uri = "$API$Path"; Headers = $Headers; TimeoutSec = 40 }
    if ($json) { $call.Body = $json }
    try {
        return Invoke-RestMethod @call
    } catch {
        $detail = ''
        try { $detail = $_.ErrorDetails.Message } catch { }
        if (-not $detail) { $detail = '(无响应正文)' }
        throw "Cloudflare API $Method $Path 失败：$($_.Exception.Message)`n$detail"
    }
}

function Get-Ruleset([string]$Phase) {
    try {
        return (Api GET "/zones/$ZoneId/rulesets/phases/$Phase/entrypoint").result
    } catch {
        if ($_.Exception.Message -match '404|not found|1000') { return $null }
        throw
    }
}

function Put-Ruleset([string]$Phase, [object[]]$Rules, [string]$Name) {
    # 入口规则集已存在时直接 PUT 覆盖；首次（还没建过该 phase）则 POST 新建。
    try {
        return (Api PUT "/zones/$ZoneId/rulesets/phases/$Phase/entrypoint" @{ rules = $Rules }).result
    } catch {
        if ($_.Exception.Message -notmatch '404|not found|does not exist|2001') { throw }
        Write-Host "  （该 phase 还没有入口规则集，改为新建）" -ForegroundColor DarkYellow
        $body = [ordered]@{
            name  = $Name
            kind  = 'zone'
            phase = $Phase
            rules = $Rules
        }
        return (Api POST "/zones/$ZoneId/rulesets" $body).result
    }
}

# ---------------------------------------------------------------- 规则内容

$aiUas = @(
    'gptbot', 'chatgpt', 'claude', 'ccbot', 'google-extended', 'applebot-extended',
    'perplexity', 'cohere', 'meta-externalagent', 'amazonbot', 'diffbot', 'imagesift',
    'omgili', 'youbot', 'timpibot', 'webzio', 'bytespider'
)
$uaExpr = '(' + (($aiUas | ForEach-Object { '(http.user_agent contains "' + $_ + '")' }) -join ' or ') + ')'

$toolUas = @('curl/', 'wget/', 'python-requests', 'python-urllib', 'scrapy', 'headlesschrome', 'puppeteer', 'playwright', 'go-http-client', 'okhttp', 'java/')
$toolExpr = '(' + (($toolUas | ForEach-Object { '(http.user_agent contains "' + $_ + '")' }) -join ' or ') + ')'

$internalPaths = @(
    '/claims-index.json', '/docx-index.json', '/photo-index.json', '/photo-audit.json',
    '/zigen.json', '/cards/index.json', '/cards/slim.json', '/cards/slim.js', '/cards/alias-index.json'
)
$internalExpr = '(http.request.uri.path in {' + (($internalPaths | ForEach-Object { '"' + $_ + '"' }) -join ' ') + '})'

$probeExpr = '((starts_with(http.request.uri.path, "/__hp/")) or (starts_with(http.request.uri.path, "/wp-")) or (starts_with(http.request.uri.path, "/knowledge/")) or (starts_with(http.request.uri.path, "/.git/")) or (http.request.uri.path eq "/.env"))'

$customRules = @(
    [ordered]@{
        action      = 'block'
        description = '[sh-guard] 拒绝 AI 训练爬虫 UA'
        enabled     = $true
        expression  = $uaExpr
    },
    [ordered]@{
        action      = 'block'
        description = '[sh-guard] 拒绝脚本/自动化工具 UA'
        enabled     = $true
        expression  = $toolExpr
    },
    [ordered]@{
        action      = 'block'
        description = '[sh-guard] 内部数据文件不对外'
        enabled     = $true
        expression  = $internalExpr
    },
    [ordered]@{
        action      = 'block'
        description = '[sh-guard] 探路路径直接拒'
        enabled     = $true
        expression  = $probeExpr
    }
)

$rateRules = @(
    [ordered]@{
        action      = 'block'
        description = '[sh-guard] 字卡页限速：每 IP 10 秒 25 次'
        enabled     = $true
        expression  = '(starts_with(http.request.uri.path, "/card/"))'
        ratelimit   = [ordered]@{
            # 免费版：计数特征只支持 IP（cf.colo.id 由 API 强制带上）、周期固定 10 秒、
            # 缓解时长最长也是 10 秒、全站只能 1 条限速规则。
            characteristics   = @('cf.colo.id', 'ip.src')
            period            = 10
            requests_per_period = 25
            mitigation_timeout = 10
            counting_expression = ''
        }
    }
)

$cacheRules = @(
    [ordered]@{
        action      = 'set_cache_settings'
        description = '[sh-guard] 字形与插图长缓存'
        enabled     = $true
        expression  = '(starts_with(http.request.uri.path, "/glyphs/")) or (starts_with(http.request.uri.path, "/img/"))'
        action_parameters = [ordered]@{
            cache    = $true
            edge_ttl = [ordered]@{
                # Cloudflare 现行取值为 respect_origin / override_origin / bypass_by_default
                mode    = 'override_origin'
                default = 2592000
            }
        }
    }
)

# ---------------------------------------------------------------- 主流程

Write-Host "`n=== 0. 解析域名 ===" -ForegroundColor Cyan
$z = (Api GET "/zones?name=$Zone").result | Select-Object -First 1
if (-not $z) { throw "这个令牌看不到域名 $Zone（检查令牌权限里是否包含该域名）" }
$ZoneId = $z.id
Write-Host "zone: $Zone  id: $ZoneId  状态: $($z.status)"

if ($Verify) {
    foreach ($phase in @('http_request_firewall_custom', 'http_ratelimit', 'http_request_cache_settings')) {
        Write-Host "`n--- $phase ---" -ForegroundColor Cyan
        $rs = Get-Ruleset $phase
        if (-not $rs -or -not $rs.rules) { Write-Host '  （空）'; continue }
        foreach ($r in $rs.rules) {
            Write-Host ("  [{0}] {1}`n      {2}" -f $r.action, $r.description, $r.expression)
        }
    }
    exit 0
}

$specs = @(
    @{ Phase = 'http_request_firewall_custom'; Rules = $customRules; Label = '自定义 WAF' },
    @{ Phase = 'http_ratelimit'; Rules = $rateRules; Label = '限速' }
)
if (-not $SkipCache) {
    $specs += @{ Phase = 'http_request_cache_settings'; Rules = $cacheRules; Label = '缓存' }
} else {
    Write-Host "`n（-SkipCache：跳过缓存规则，只推 WAF 与限速）" -ForegroundColor DarkYellow
}

$failed = @()
foreach ($spec in $specs) {
    Write-Host "`n=== $($spec.Label)：$($spec.Phase) ===" -ForegroundColor Cyan
    $rs = Get-Ruleset $spec.Phase
    $keep = @()
    if ($rs -and $rs.rules) {
        $keep = @($rs.rules | Where-Object { -not ([string]$_.description).StartsWith('[sh-guard]') })
        Write-Host ("  现有 {0} 条，其中保留（非本脚本）{1} 条" -f @($rs.rules).Count, $keep.Count)
    }
    $merged = @($keep) + @($spec.Rules)
    if ($spec.Phase -eq 'http_ratelimit' -and $keep.Count -gt 0) {
        Write-Host "  ⚠ 免费版全站只允许 1 条限速规则；现有非本脚本规则 $($keep.Count) 条，提交很可能被拒。" -ForegroundColor Yellow
        Write-Host '     先决定：保留你原有那条，还是删掉它换成本脚本这条。' -ForegroundColor Yellow
    }
    if (-not $Apply) {
        Write-Host '  [预演] 将提交以下规则：' -ForegroundColor Yellow
        $merged | Where-Object { ([string]$_.description).StartsWith('[sh-guard]') } | ForEach-Object {
            Write-Host ("    - {0}：{1}" -f $_.description, $_.expression)
        }
        continue
    }
    try {
        $out = Put-Ruleset $spec.Phase $merged ("[sh-guard] " + $spec.Label)
        Write-Host ("  已提交，边缘现有 {0} 条" -f @($out.rules).Count) -ForegroundColor Green
    } catch {
        $failed += $spec.Label
        Write-Host ("  [失败] {0} 未提交：{1}" -f $spec.Label, $_.Exception.Message) -ForegroundColor Red
        # 多条规则的 phase 失败时，逐条重试，把 Cloudflare 对具体哪一条的报错打出来
        $rows = @($spec.Rules)
        if ($rows.Count -gt 1) {
            Write-Host '  逐条重试，定位不合法的规则：' -ForegroundColor Yellow
            $good = @()
            for ($i = 0; $i -lt $rows.Count; $i++) {
                $r = $rows[$i]
                try {
                    $null = Put-Ruleset $spec.Phase @($r) ("[sh-guard] " + $spec.Label)
                    $good += $r
                    Write-Host ("    第 {0} 条「{1}」：通过" -f ($i + 1), $r.description) -ForegroundColor Green
                } catch {
                    Write-Host ("    第 {0} 条「{1}」：失败" -f ($i + 1), $r.description) -ForegroundColor Red
                    Write-Host ("      {0}" -f $_.Exception.Message) -ForegroundColor DarkRed
                }
            }
            if ($good.Count -eq $rows.Count) {
                # 每条单独都能过：把整批再 PUT 一次，恢复成完整三条
                try {
                    $null = Put-Ruleset $spec.Phase $good ("[sh-guard] " + $spec.Label)
                    $failed = @($failed | Where-Object { $_ -ne $spec.Label })
                    Write-Host '    三条单独都能通过，已按整批重新提交。' -ForegroundColor Green
                } catch {
                    Write-Host ("    整批重提交仍失败：{0}" -f $_.Exception.Message) -ForegroundColor Red
                }
            } elseif ($good.Count -gt 0) {
                try {
                    $null = Put-Ruleset $spec.Phase $good ("[sh-guard] " + $spec.Label)
                    Write-Host ("    已保留通过的 {0} 条。" -f $good.Count) -ForegroundColor Yellow
                } catch { }
            }
        }
        Write-Host '  继续处理其余 phase。' -ForegroundColor Yellow
    }
}

if (-not $Apply) {
    Write-Host "`n预演结束。确认无误后加 -Apply 真正提交。" -ForegroundColor Yellow
    Write-Host '提交后到面板 → 安全性 → 事件（Security → Analytics → Events），能看到被边缘直接挡掉的请求。'
} else {
    Write-Host "`n规则已推到边缘。面板里还有可选项，按需处理：" -ForegroundColor Green
    Write-Host '  1) 推荐：安全性 → 设置（Security → Settings）→ 筛选 Bot traffic →'
    Write-Host '     AI Crawler and Agent access policies → Training 选 Block（Search 保持 Allow）→ Save。'
    Write-Host '     这是 Cloudflare 自带的 AI 训练爬虫开关，不挑战搜索引擎。'
    Write-Host '  2) 不建议：同页的 Bot Fight Mode。免费版会对可疑机器人出 JS 挑战，百度等抓取器有误伤风险；'
    Write-Host '     源站已按 UA 拦截，够用。'
    Write-Host '  3) 不建议默认开：同页筛选 Client-side abuse → Hotlink Protection。'
    Write-Host '     开了能挡盗链，但 Cloudflare 明说会让图片在 Google 图片里不显示；真发现盗链再开。'
    Write-Host '  4) 安全级别保持默认 Medium，不要常开 Under Attack（会挑战搜索引擎）。'
}

if ($failed.Count -gt 0) {
    Write-Host ("`n未成功：{0}。" -f ($failed -join '、')) -ForegroundColor Yellow
    Write-Host 'WAF 与限速只要成功了，反爬核心就已生效；缓存规则是加速用的，可稍后再补：' -ForegroundColor Yellow
    Write-Host '  · 令牌补上 Zone.Cache Rules Edit 后重跑；或' -ForegroundColor Yellow
    Write-Host '  · 加 -SkipCache 只推核心规则。' -ForegroundColor Yellow
    exit 1
}
