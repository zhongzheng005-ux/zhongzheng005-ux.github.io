param([string]$Action = 'menu')
# blog-gate 本机开关（本文件只负责注入代理环境变量并调用 switch.mjs —— Node fetch 走 OpenSSL，比 Windows Schannel 经代理稳）
#   switch.cmd                -> 菜单（1 公开 / 2 仅我 IP / 3 状态 / 0 退出）
#   switch.cmd public         -> 公开
#   switch.cmd ip             -> 仅我 IP（自动取「Worker 看到的我」的当前公网 IP）
#   switch.cmd status         -> 状态
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$here = $PSScriptRoot
if (-not $here) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }

# 系统开着代理（如 v2rayN 127.0.0.1:10808）时让它走代理
try { $reg = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction Stop } catch { $reg = $null }
if ($reg -and $reg.ProxyEnable -eq 1 -and $reg.ProxyServer) {
  $uri = if ($reg.ProxyServer -match '^[a-z]+://') { $reg.ProxyServer } else { "http://$($reg.ProxyServer)" }
  if (-not $env:HTTPS_PROXY) { $env:HTTPS_PROXY = $uri }
  if (-not $env:HTTP_PROXY) { $env:HTTP_PROXY = $uri }
  if (-not $env:NO_PROXY) { $env:NO_PROXY = 'localhost,127.0.0.1,::1' }
  $env:NODE_USE_ENV_PROXY = '1'
}

& node (Join-Path $here 'switch.mjs') $Action
exit $LASTEXITCODE
