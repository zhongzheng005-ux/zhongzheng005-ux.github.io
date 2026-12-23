param([switch]$SkipBuild)
# 本机一键重新部署：hexo generate -> 同步 gate/public -> wrangler deploy
# 需要本机已跑过 setup.ps1（wrangler login 还在有效期内）。
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$gate = $PSScriptRoot
$root = Split-Path -Parent $gate
Set-Location $root

# 系统开着代理时，让 wrangler/Node 也走它
try { $reg = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction Stop } catch { $reg = $null }
if ($reg -and $reg.ProxyEnable -eq 1 -and $reg.ProxyServer) {
  $uri = if ($reg.ProxyServer -match '^[a-z]+://') { $reg.ProxyServer } else { "http://$($reg.ProxyServer)" }
  if (-not $env:HTTPS_PROXY) { $env:HTTPS_PROXY = $uri }
  if (-not $env:HTTP_PROXY) { $env:HTTP_PROXY = $uri }
  if (-not $env:NO_PROXY) { $env:NO_PROXY = 'localhost,127.0.0.1,::1' }
  $env:NODE_USE_ENV_PROXY = '1'
  Write-Host "使用系统代理：$uri"
}

if (-not $SkipBuild) {
  if (-not (Test-Path (Join-Path $root 'node_modules\hexo'))) {
    & npm.cmd install --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw '博客依赖安装失败' }
  }
  & npx.cmd hexo clean
  if ($LASTEXITCODE -ne 0) { throw 'hexo clean 失败' }
  & npx.cmd hexo generate
  if ($LASTEXITCODE -ne 0) { throw 'hexo generate 失败' }
}

$src = Join-Path $root 'public'
$dst = Join-Path $gate 'public'
if (-not (Test-Path (Join-Path $src 'index.html'))) { throw "没有生成物：$src\index.html" }
if (Test-Path $dst) { Remove-Item -LiteralPath $dst -Recurse -Force }
New-Item -ItemType Directory -Path $dst | Out-Null
Copy-Item -Path (Join-Path $src '*') -Destination $dst -Recurse -Force

Set-Location $gate
if (-not (Test-Path (Join-Path $gate 'node_modules\wrangler'))) {
  & npm.cmd install --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw 'gate 依赖安装失败' }
}
$out = & npx.cmd wrangler deploy 2>&1 | Out-String
Write-Host $out
if ($LASTEXITCODE -ne 0) { throw 'wrangler deploy 失败' }
Write-Host '部署完成。' -ForegroundColor Green
