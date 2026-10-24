# 打包 OMOnewtab：生成商店上传用的 zip，以及本地/企业分发用的自签名 crx
#
# 用法（在仓库根目录或任意位置）：
#   pwsh -File tools\build.ps1
#   pwsh -File tools\build.ps1 -Version 1.0.2
#
# 产物（dist/）：
#   OMOnewtab-<版本>/            仅含运行时文件的暂存目录
#   OMOnewtab-<版本>.zip         Edge 加载项商店上传用（manifest 位于 zip 根目录）
#   OMOnewtab-<版本>.crx         自签名包，本地/企业策略分发用
#   OMOnewtab.pem                签名私钥（可选）：留着下次打包复用它以保持同一扩展 ID；删掉则每次生成新 pem（新 ID）
#
# 注意：dist/ 与 *.pem 已在 .gitignore 中忽略，不要提交私钥。
#       pem 变了（换电脑 / 删了 pem）就换了扩展 ID，更新时需先卸载旧版再装。

param(
    [string]$Version = ''
)

$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..')

if (-not $Version) {
    $Version = (Get-Content (Join-Path $root 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
}

$dist  = Join-Path $root 'dist'
$name  = "OMOnewtab-$Version"
$stage = Join-Path $dist $name
$zip   = Join-Path $dist "$name.zip"
$pem   = Join-Path $dist 'OMOnewtab.pem'

Write-Host "== 打包 OMOnewtab $Version ==" -ForegroundColor Cyan

# 1. 清空暂存目录（只清自己，不碰上级）
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage -Force | Out-Null

# 2. 只复制运行时需要的文件（README/docs/tools/.git* 不进包）
$items = @('manifest.json', 'newtab.html', 'newtab.js', 'style.css', 'icons', 'fonts')
foreach ($item in $items) {
    $src = Join-Path $root $item
    if (-not (Test-Path $src)) { throw "缺少文件：$item" }
    Copy-Item $src -Destination $stage -Recurse -Force
}
Write-Host ("   已复制 {0} 项运行时文件" -f $items.Count)

# 3. zip（商店上传用）
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -CompressionLevel Optimal
$zipKb = [math]::Round((Get-Item $zip).Length / 1KB, 1)
Write-Host "   zip : $zip ($zipKb KB)" -ForegroundColor Green

# 4. crx（自签名，用本机 Edge 打包）
$edge = @(
    'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
    'C:\Program Files\Microsoft\Edge\Application\msedge.exe'
) | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $edge) {
    Write-Warning '没找到 msedge.exe，跳过 crx（zip 仍然可用）'
} else {
    $packArgs = @("--pack-extension=$stage", '--no-message-box')
    if (Test-Path $pem) {
        $packArgs += "--pack-extension-key=$pem"
        Write-Host '   复用已有签名私钥（扩展 ID 保持不变）'
    } else {
        Write-Host '   首次打包：将生成新的签名私钥 OMOnewtab.pem'
    }
    & $edge @packArgs | Out-Null
    Start-Sleep -Milliseconds 500

    $crxSrc = "$stage.crx"
    $pemSrc = "$stage.pem"
    if (Test-Path $crxSrc) {
        Move-Item $crxSrc (Join-Path $dist "$name.crx") -Force
        Write-Host "   crx : $(Join-Path $dist "$name.crx")" -ForegroundColor Green
    } else {
        Write-Warning "Edge 没有产出 crx（$crxSrc 不存在）"
    }
    if (Test-Path $pemSrc) {
        if (Test-Path $pem) { Remove-Item $pemSrc -Force }
        else { Move-Item $pemSrc $pem -Force; Write-Host "   pem : $pem（请备份，勿提交）" -ForegroundColor Yellow }
    }
}

# 5. 入库副本：release/ 下保留可直接下载的 crx（dist/ 本身不入库）
$release = Join-Path $root 'release'
$crx = Join-Path $dist "$name.crx"
if (Test-Path $crx) {
    New-Item -ItemType Directory -Path $release -Force | Out-Null
    Copy-Item $crx (Join-Path $release "$name.crx") -Force
    Write-Host "   release: $(Join-Path $release "$name.crx")" -ForegroundColor Green
}

Write-Host ''
Write-Host "打包完成：$dist" -ForegroundColor Cyan
