param([switch]$SkipVerify)
# blog-gate 初始化 / 修复脚本（跑一次即可，之后用 switch.cmd 或 deploy.ps1）：
#   1) 装 wrangler
#   2) wrangler login（浏览器里点 Allow）
#   3) 建 KV namespace，把 id 写进 wrangler.toml
#   4) 同步静态站到 gate/public，部署 Worker
#   5) 写 GATE_TOKEN secret，写本机 config.json，自检
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$here = $PSScriptRoot
if (-not $here) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }
$root = Split-Path -Parent $here
Set-Location $here

# 系统开着代理（如 v2rayN 127.0.0.1:10808）时，让 wrangler/Node 也走它，否则 Node 直连 Cloudflare 会超时。
function Use-SystemProxy {
  try { $reg = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction Stop } catch { return $null }
  if ($reg.ProxyEnable -eq 1 -and $reg.ProxyServer) {
    $uri = if ($reg.ProxyServer -match '^[a-z]+://') { $reg.ProxyServer } else { "http://$($reg.ProxyServer)" }
    if (-not $env:HTTPS_PROXY) { $env:HTTPS_PROXY = $uri }
    if (-not $env:HTTP_PROXY) { $env:HTTP_PROXY = $uri }
    if (-not $env:NO_PROXY) { $env:NO_PROXY = 'localhost,127.0.0.1,::1' }
    $env:NODE_USE_ENV_PROXY = '1'
    Write-Host "  使用系统代理：$uri"
    return $uri
  }
  return $null
}
$proxy = Use-SystemProxy

function Run([string]$Exe, [string[]]$Argv) {
  $out = & $Exe @Argv 2>&1 | Out-String
  return @{ code = $LASTEXITCODE; out = $out }
}

function Require-Ok($r, [string]$what) {
  if ($r.code -ne 0) { throw "$what 失败（exit $($r.code)）：`n$($r.out)" }
  return $r.out
}

Write-Host '[1/6] 检查 wrangler...'
if (-not (Test-Path (Join-Path $here 'node_modules\wrangler'))) {
  Require-Ok (Run 'npm.cmd' @('install', '--no-audit', '--no-fund')) 'npm install' | Out-Null
}

Write-Host '[2/6] 检查 Cloudflare 登录...'
$who = Run 'npx.cmd' @('wrangler', 'whoami')
if ($who.code -ne 0) {
  Write-Host '  需要登录 Cloudflare：接下来会打开浏览器，用你的 Cloudflare 账号点 Allow。'
  $login = Run 'npx.cmd' @('wrangler', 'login')
  if ($login.code -ne 0) { throw "wrangler login 失败：`n$($login.out)" }
  $who = Run 'npx.cmd' @('wrangler', 'whoami')
  if ($who.code -ne 0) { throw "登录后 whoami 仍失败：`n$($who.out)" }
}
Write-Host ($who.out.Trim() -split "`n" | Select-Object -First 6 | ForEach-Object { "  $_" })

Write-Host '[3/6] 同步静态站到 gate\public ...'
$site = Join-Path $root 'public'
if (-not (Test-Path (Join-Path $site 'index.html'))) {
  Write-Host '  还没有构建产物，先跑 hexo generate ...'
  if (-not (Test-Path (Join-Path $root 'node_modules\hexo'))) {
    Require-Ok (Run 'npm.cmd' @('install', '--no-audit', '--no-fund')) '博客 npm install' | Out-Null
  }
  Push-Location $root
  Require-Ok (Run 'npx.cmd' @('hexo', 'generate')) 'hexo generate' | Out-Null
  Pop-Location
}
$dst = Join-Path $here 'public'
if (Test-Path $dst) { Remove-Item -LiteralPath $dst -Recurse -Force }
New-Item -ItemType Directory -Path $dst | Out-Null
Copy-Item -Path (Join-Path $site '*') -Destination $dst -Recurse -Force
Write-Host ("  已同步 {0} 个文件" -f (Get-ChildItem $dst -Recurse -File).Count)

Write-Host '[4/6] KV namespace ...'
$tomlPath = Join-Path $here 'wrangler.toml'
$toml = Get-Content -LiteralPath $tomlPath -Raw -Encoding UTF8
if ($toml -match '__GATE_KV_ID__') {
  $kv = Require-Ok (Run 'npx.cmd' @('wrangler', 'kv', 'namespace', 'create', 'GATE')) 'wrangler kv namespace create GATE'
  $m = [regex]::Match($kv, 'id\s*=\s*"([0-9a-f]{32})"')
  if (-not $m.Success) { throw "没从输出里解析到 KV id：`n$kv" }
  $id = $m.Groups[1].Value
  $toml = $toml -replace '__GATE_KV_ID__', $id
  Set-Content -LiteralPath $tomlPath -Value $toml -Encoding UTF8 -NoNewline
  Write-Host "  KV id = $id"
} else {
  Write-Host '  KV id 已在 wrangler.toml 里，跳过。'
}

Write-Host '[5/6] 部署 Worker ...'
$dep = Run 'npx.cmd' @('wrangler', 'deploy')
$depOut = Require-Ok $dep 'wrangler deploy'
$urlMatch = [regex]::Match($depOut, 'https://[A-Za-z0-9.-]+\.workers\.dev')
if (-not $urlMatch.Success) { throw "部署输出里没找到 workers.dev 地址：`n$depOut" }
$workerUrl = $urlMatch.Value.TrimEnd('/')
Write-Host "  URL = $workerUrl"

$cfgPath = Join-Path $here 'config.json'
$token = $null
if (Test-Path $cfgPath) {
  $old = Get-Content -LiteralPath $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($old.token) { $token = [string]$old.token }
}
if (-not $token) {
  $bytes = New-Object byte[] 32
  [System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
  $token = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

Write-Host '[6/6] 写管理密钥 + 本机 config.json ...'
$secOut = $token | & npx.cmd wrangler secret put GATE_TOKEN 2>&1 | Out-String
if ($LASTEXITCODE -ne 0) { throw "wrangler secret put GATE_TOKEN 失败：`n$secOut" }

$cfg = [ordered]@{ workerUrl = $workerUrl; token = $token; updatedAt = (Get-Date).ToString('o') }
$cfg | ConvertTo-Json | Set-Content -LiteralPath $cfgPath -Encoding UTF8
Write-Host "  config.json 已写好（不进 git）"

if (-not $SkipVerify) {
  try {
    $st = if ($proxy) { Invoke-RestMethod -Uri "$workerUrl/__gate/status" -Headers @{ 'X-Gate-Token' = $token } -TimeoutSec 20 -Proxy $proxy } else { Invoke-RestMethod -Uri "$workerUrl/__gate/status" -Headers @{ 'X-Gate-Token' = $token } -TimeoutSec 20 }
    if (-not $st.ok) { throw 'status 返回 ok=false' }
    Write-Host ("  自检通过：mode={0}, allowIp={1}, yourIp={2}" -f $st.mode, $st.allowIp, $st.yourIp)
  } catch {
    Write-Warning "部署成功，但从本机访问 $workerUrl/__gate/status 失败：$($_.Exception.Message)。可能只是网络访问 workers.dev 不通，换网络再试 switch.cmd。"
  }
}

Write-Host ''
Write-Host '完成。之后：' -ForegroundColor Green
Write-Host '  双击 switch.cmd（或桌面「博客门禁开关」）切换 公开 / 仅我的 IP'
Write-Host '  deploy.ps1 可本机重新生成并部署博客'
Write-Host ''
Write-Host '想让 push 后 GitHub Actions 自动部署：把 Cloudflare API Token 和 Account ID 配到仓库 Secrets：'
Write-Host '  CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID（Account ID 见 wrangler whoami 输出）'
