# anti-scrape.ps1 — 把反爬规则推到 Cloudflare 边缘（免费版够用）
#
# 为什么要在边缘再做一层：源站（web/guard.mjs）扛得住限速，但每一次被拒的请求
# 仍然要经过家里的上行带宽。把「明知是抓取器」的请求在 Cloudflare 入口就挡掉，
# 源站只服务真人和搜索引擎。
#
# 免费版额度：自定义 WAF 规则 5 条、限速规则 1 条（10 秒窗口）、缓存规则不限。
# 本脚本只建 3 条自定义 + 1 条限速 + 1 条图片缓存，标题都带 [sh-guard] 前缀，
# 重复执行只替换自己那几条，不动你在面板里手建的其他规则。
#
# 用法：
#   $env:CF_API_TOKEN = '在 Cloudflare 面板 → 我的资料 → API 令牌 里建，权限 Zone.WAF Edit + Zone.Cache Rules Edit'
#   .\deploy\cloudflare\anti-scrape.ps1                      # 只打印，不提交（默认）
#   .\deploy\cloudflare\anti-scrape.ps1 -Apply               # 真的提交
#   .\deploy\cloudflare\anti-scrape.ps1 -Verify              # 看边缘现在有什么规则
#
# 注意：PowerShell 5.1 会把无 BOM 的 UTF-8 当 ANSI，本文件必须存成带 BOM 的 UTF-8。

param(
    [string]$Zone = 'xitonghanzi.com',
    [string]$Token = $env:CF_API_TOKEN,
    [switch]$Apply,
    [switch]$Verify
)

$ErrorActionPreference = 'Stop'
$API = 'https://api.cloudflare.com/client/v4'

if (-not $Token) {
    throw '缺 API 令牌：先 set $env:CF_API_TOKEN，或 -Token 传入。权限要 Zone.WAF Edit、Zone.Cache Rules Edit、Zone Read。'
}
$Headers = @{ Authorization = "Bearer $Token"; 'Content-Type' = 'application/json' }

function Api {
    param([string]$Method, [string]$Path, $Body)
    $call = @{ Method = $Method; Uri = "$API$Path"; Headers = $Headers; TimeoutSec = 40 }
    if ($null -ne $Body) { $call.Body = ($Body | ConvertTo-Json -Depth 12 -Compress) }
    try {
        return Invoke-RestMethod @call
    } catch {
        $detail = $_.ErrorDetails.Message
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

function Put-Ruleset([string]$Phase, [object[]]$Rules) {
    return (Api PUT "/zones/$ZoneId/rulesets/phases/$Phase/entrypoint" @{ rules = $Rules }).result
}

# ---------------------------------------------------------------- 规则内容

$aiUas = @(
    'gptbot', 'chatgpt', 'claude', 'ccbot', 'google-extended', 'applebot-extended',
    'perplexity', 'cohere', 'meta-externalagent', 'amazonbot', 'diffbot', 'imagesift',
    'omgili', 'youbot', 'timpibot', 'webzio', 'bytespider'
)
$uaExpr = '(' + (($aiUas | ForEach-Object { '(lower(http.user_agent) contains "' + $_ + '")' }) -join ' or ') + ')'

$toolUas = @('curl/', 'wget/', 'python-requests', 'python-urllib', 'scrapy', 'headlesschrome', 'puppeteer', 'playwright', 'go-http-client', 'okhttp', 'java/')
$toolExpr = '(' + (($toolUas | ForEach-Object { '(lower(http.user_agent) contains "' + $_ + '")' }) -join ' or ') + ')'

$internalPaths = @(
    '/claims-index.json', '/docx-index.json', '/photo-index.json', '/photo-audit.json',
    '/zigen.json', '/cards/index.json', '/cards/slim.json', '/cards/slim.js', '/cards/alias-index.json'
)
$internalExpr = '(http.request.uri.path in {' + (($internalPaths | ForEach-Object { '"' + $_ + '"' }) -join ' ') + '})'

$probeExpr = '((starts_with(http.request.uri.path, "/__hp/")) or (starts_with(http.request.uri.path, "/wp-")) or (starts_with(http.request.uri.path, "/knowledge/")) or (starts_with(http.request.uri.path, "/.git/")) or (http.request.uri.path eq "/.env"))'

$customRules = @(
    [ordered]@{
        action      = 'block'
        description = '[sh-guard] 拒绝 AI 训练与自动化抓取 UA'
        enabled     = $true
        expression  = "$uaExpr or $toolExpr or (http.user_agent eq "")"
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
        expression  = '(http.request.uri.path matches "^/card/")'
        ratelimit   = [ordered]@{
            characteristics   = @('ip.src')
            period            = 10
            requests_per_period = 25
            mitigation_timeout = 60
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
                mode    = 'override_ttl'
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

foreach ($spec in @(
        @{ Phase = 'http_request_firewall_custom'; Rules = $customRules; Label = '自定义 WAF' },
        @{ Phase = 'http_ratelimit'; Rules = $rateRules; Label = '限速' },
        @{ Phase = 'http_request_cache_settings'; Rules = $cacheRules; Label = '缓存' }
    )) {
    Write-Host "`n=== $($spec.Label)：$($spec.Phase) ===" -ForegroundColor Cyan
    $rs = Get-Ruleset $spec.Phase
    $keep = @()
    if ($rs -and $rs.rules) {
        $keep = @($rs.rules | Where-Object { $_.description -notlike '[sh-guard]*' })
        Write-Host ("  现有 {0} 条，其中保留（非本脚本）{1} 条" -f @($rs.rules).Count, $keep.Count)
    }
    $merged = @($keep) + @($spec.Rules)
    if (-not $Apply) {
        Write-Host '  [预演] 将提交以下规则：' -ForegroundColor Yellow
        $merged | Where-Object { $_.description -like '[sh-guard]*' } | ForEach-Object {
            Write-Host ("    - {0}：{1}" -f $_.description, $_.expression)
        }
        continue
    }
    $out = Put-Ruleset $spec.Phase $merged
    Write-Host ("  已提交，边缘现有 {0} 条" -f @($out.rules).Count) -ForegroundColor Green
}

if (-not $Apply) {
    Write-Host "`n预演结束。确认无误后加 -Apply 真正提交。" -ForegroundColor Yellow
    Write-Host '提交后到面板 → 安全 → 事件，能看到被边缘直接挡掉的请求。'
} else {
    Write-Host "`n完成。记得在面板手工确认三项（API 建不了）：" -ForegroundColor Green
    Write-Host '  1) 安全性 → 机器人 → Bot Fight Mode 打开（免费版，只影响已知机器人）'
    Write-Host '  2) 安全性 → 设置 → 安全级别保持 Medium；不要常开 Under Attack（会误伤 SEO 抓取）'
    Write-Host '  3) 速度 → 优化 → Hotlink Protection 打开（防别人直接盗链字形图）'
}
