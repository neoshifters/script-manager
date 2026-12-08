# 一键构建/验证脚本：改完源码后运行本脚本，产出 Dockerfile.bin 需要的 linux 二进制。
# 用法:  powershell -ExecutionPolicy Bypass -File work\build.ps1          (快速: 编译+linux二进制)
#        powershell -ExecutionPolicy Bypass -File work\build.ps1 -Test    (额外跑 go test)
# 说明:  Go 工具链在仓库外的 ..\.toolchain\go，不进 git。

param(
  [switch]$Test,
  [switch]$SkipLinux
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot          # script-manager 目录
$go = Join-Path (Split-Path -Parent $root) '.toolchain\go\bin\go.exe'

if (-not (Test-Path $go)) { throw "未找到 Go 工具链: $go（请先把 go.zip 解压到 .toolchain\go）" }

$env:CGO_ENABLED = '0'
$env:GOPROXY = 'off'          # 纯标准库，无需联网
$env:GOFLAGS = '-mod=mod'

Set-Location $root
& $go version
if ($LASTEXITCODE -ne 0) { throw 'go version 失败' }

if ($Test) {
  Write-Host '== go test ./... ==' -ForegroundColor Cyan
  & $go test ./... ; if ($LASTEXITCODE -ne 0) { throw '测试未通过，已中止' }
}

Write-Host '== 本机 Windows exe (真机联调用) ==' -ForegroundColor Cyan
$env:GOOS = 'windows'; $env:GOARCH = 'amd64'
& $go build -o script-manager.exe . ; if ($LASTEXITCODE -ne 0) { throw 'Windows 编译失败' }

if (-not $SkipLinux) {
  Write-Host '== 交叉编译 linux-amd64 (Dockerfile.bin 用) ==' -ForegroundColor Cyan
  $env:GOOS = 'linux'; $env:GOARCH = 'amd64'
  & $go build -trimpath -ldflags='-s -w' -o script-manager-linux-amd64 . ; if ($LASTEXITCODE -ne 0) { throw 'linux 编译失败' }
}

Write-Host '== 产物 ==' -ForegroundColor Cyan
Get-Item script-manager.exe, script-manager-linux-amd64 -ErrorAction SilentlyContinue |
  Select-Object Name, @{N = 'MB'; E = { [math]::Round($_.Length / 1MB, 2) } }, LastWriteTime |
  Format-Table -AutoSize

Write-Host ""
Write-Host '完成。上 Docker 步骤（在 NAS 上）:' -ForegroundColor Green
Write-Host '  1) 把 script-manager-linux-amd64 与 web/ 、*.go 同步到 NAS 项目目录'
Write-Host '  2) sudo env DOCKER_BUILDKIT=0 COMPOSE_DOCKER_CLI_BUILD=0 docker build -f Dockerfile.bin -t script-manager:2.0 .'
Write-Host '  3) sudo docker compose up -d --force-recreate'
