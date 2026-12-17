# Build a sing-box core with with_v2ray_api on Windows.
# Usage: powershell -ExecutionPolicy Bypass -File scripts\build-core.ps1 [-Version 1.14.4] [-Out data\bin\sing-box.exe]
param(
  [string]$Version = "1.14.4",
  [string]$Out = ""
)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
if (-not $Out) { $Out = Join-Path $Root "data\bin\sing-box.exe" }
$Tags = "with_v2ray_api,with_quic,with_clash_api,with_acme,with_utls"

if (-not (Get-Command go -ErrorAction SilentlyContinue)) {
  Write-Error "未找到 Go。请安装 Go 1.24+：https://go.dev/dl/"
}
Write-Host "→ Go $(& go env GOVERSION), sing-box v$Version"

$Tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("orbit-core-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $Tmp | Out-Null
try {
  $Src = Join-Path $Tmp "src"
  if (Get-Command git -ErrorAction SilentlyContinue) {
    git clone --depth 1 --branch "v$Version" https://github.com/SagerNet/sing-box $Src
  } else {
    $Tar = Join-Path $Tmp "src.tar.gz"
    Invoke-WebRequest -Uri "https://github.com/SagerNet/sing-box/archive/refs/tags/v$Version.tar.gz" -OutFile $Tar
    New-Item -ItemType Directory -Force -Path $Src | Out-Null
    tar -xzf $Tar -C $Src --strip-components=1
  }
  $Patch = Join-Path $Root "scripts\\patches\\clash-user-metadata.patch"
  if ((Test-Path $Patch) -and (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host "→ 应用 Clash 连接用户元数据补丁"
    git -C $Src apply $Patch
    if ($LASTEXITCODE -ne 0) { throw "应用补丁失败" }
  }
  Write-Host "→ 编译（$Tags）"
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Out) | Out-Null
  Push-Location $Src
  try {
    $env:CGO_ENABLED = "0"
    & go build -tags $Tags -trimpath -ldflags "-s -w -X github.com/sagernet/sing-box/constant.Version=$Version" -o $Out ./cmd/sing-box
    if ($LASTEXITCODE -ne 0) { throw "go build 失败" }
  } finally { Pop-Location }
  & $Out version
  Write-Host "✔ 已生成: $Out"
} finally {
  Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue
}
