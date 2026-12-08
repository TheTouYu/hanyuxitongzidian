@echo off
chcp 936 >nul
setlocal
cd /d "%~dp0..\.."
echo.
echo ============================================================
echo   系统汉字 · 把反爬规则推到 Cloudflare 边缘
echo ============================================================
echo.
echo 需要先把 Cloudflare 的 API 令牌复制到剪贴板
echo （cfut_ 开头那一串，创建令牌后只显示一次）。
echo.
set /p CF_API_TOKEN=请粘贴令牌，然后按回车：
if "%CF_API_TOKEN%"=="" goto :no_token
echo.
echo [1/2] 检查令牌和域名...
powershell -NoProfile -ExecutionPolicy Bypass -File "deploy\cloudflare\anti-scrape.ps1" -Verify
if errorlevel 1 goto :failed
echo.
echo [2/2] 提交规则...
powershell -NoProfile -ExecutionPolicy Bypass -File "deploy\cloudflare\anti-scrape.ps1" -Apply
if errorlevel 1 goto :failed
echo.
echo 全部完成。请把本窗口截图发给助手核对。
pause
exit /b 0
:no_token
echo.
echo 没有输入令牌，已退出。
pause
exit /b 1
:failed
echo.
echo 执行出错，请把本窗口里的红字截图发给助手。
pause
exit /b 1