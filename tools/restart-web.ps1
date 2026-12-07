# restart-web.ps1 — 让 8088 换上新代码（不需要管理员、不需要进另一个会话）
#
# 背景：线上服务是「系统汉字-网页守护」计划任务（每分钟一轮）拉起的，跑在任务会话里，
# 当前会话看不到它的 PID，直接 Stop-Process 会「找不到进程」。所以改代码后不要硬杀，
# 写一个标记文件，让守护脚本自己停旧进程、拉新进程：
#
#   1) 本脚本写 web\data\restart.request
#   2) 守护脚本下一轮检测到标记：停 8088 上的 node → 重新拉起 → 删标记
#   3) 本脚本轮询，直到首页响应带上守卫下发的 sh_g cookie（说明新代码已生效）
#
# 用法： .\tools\restart-web.ps1            # 等最多 180 秒
#        .\tools\restart-web.ps1 -TimeoutSec 300

param([int]$TimeoutSec = 180)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$marker = Join-Path $root 'web\data\restart.request'
New-Item -ItemType Directory -Force -Path (Split-Path $marker) | Out-Null
Set-Content -Path $marker -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' restart-web.ps1') -Encoding UTF8
Write-Host "已写重启标记：$marker"
Write-Host '守护任务每分钟一轮，最迟约 1 分钟生效，等首页带上 sh_g cookie…'

$deadline = (Get-Date).AddSeconds($TimeoutSec)
$probe = @(
    '-s', '-D', '-', '-o', 'NUL',
    '-H', 'CF-Connecting-IP: 203.0.113.250',
    '-A', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
    'http://127.0.0.1:8088/'
)
$ok = $false
while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 4
    try {
        $head = (& curl.exe @probe) -join "`n"
        if ($head -match 'set-cookie:.*sh_g=') { $ok = $true; break }
    } catch {
        # 服务正在重启，连不上属正常
    }
}

if (-not $ok) {
    Write-Host "等了 $TimeoutSec 秒仍未看到新代码生效。" -ForegroundColor Yellow
    Write-Host '检查：① 计划任务「系统汉字-网页守护」是否在跑（看 web\.cache\keepalive-state.json 的 checkedAt）'
    Write-Host '      ② web\.cache\keepalive.log 末尾有没有「按 restart.request 重启服务」'
    Write-Host '      ③ web\.cache\server.err.log 有没有新代码的启动错误'
    exit 1
}

Write-Host '新代码已生效。' -ForegroundColor Green
$h = & curl.exe -s -o NUL -w '%{http_code}' -H 'CF-Connecting-IP: 203.0.113.251' -A 'curl/8.5.0' 'http://127.0.0.1:8088/cards/index.json'
Write-Host "自检：抓取器 UA 请求 /cards/index.json → HTTP $h（期望 403/404）"
$h2 = & curl.exe -s -o NUL -w '%{http_code}' -H 'CF-Connecting-IP: 203.0.113.252' -A 'Mozilla/5.0 Chrome/131.0' 'http://127.0.0.1:8088/cards/index.json'
Write-Host "自检：浏览器 UA 裸取 /cards/index.json → HTTP $h2（期望 404）"
