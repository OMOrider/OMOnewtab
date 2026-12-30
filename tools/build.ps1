# 打包 OMOnewtab：生成商店上传 / 分发给别人用的 zip
#
# 用法（在仓库根目录或任意位置）：
#   powershell -ExecutionPolicy Bypass -File tools\build.ps1
#   powershell -ExecutionPolicy Bypass -File tools\build.ps1 -Version 1.0.2
#
#   带 -ExecutionPolicy Bypass 是因为 Windows 默认执行策略为 Restricted；
#   装过 PowerShell 7 的话把 powershell 换成 pwsh 即可。
#
# 产物（dist/，已被 .gitignore 忽略）：
#   OMOnewtab-<版本>/            仅含运行时文件的暂存目录，可直接「加载解压的扩展」
#   OMOnewtab-<版本>.zip         Edge 加载项商店上传 / 发给别人解压后加载（manifest 位于 zip 根目录）
#
# 说明：不再生成 .crx。Chromium 137 起（对应 Edge 137+）禁止安装非商店来源的本地 crx，
#       拖进扩展页只会提示「此扩展不是来自任何已知来源」并且无法启用。
#       自用与换电脑统一走「加载解压的扩展」：edge://extensions → 开发人员模式 → 加载解压的扩展。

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

Write-Host "== 打包 OMOnewtab $Version ==" -ForegroundColor Cyan

# 1. 清空暂存目录（只清自己，不碰上级）
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage -Force | Out-Null

# 2. 只复制运行时需要的文件（README/docs/tools/.git* 不进包）
$items = @('manifest.json', 'newtab.html', 'newtab.js', 'style.css', 'options.html', 'options.js', 'options.css', 'src', 'icons', 'fonts')
foreach ($item in $items) {
    $src = Join-Path $root $item
    if (-not (Test-Path $src)) { throw "缺少文件：$item" }
    Copy-Item $src -Destination $stage -Recurse -Force
}
Write-Host ("   已复制 {0} 项运行时文件" -f $items.Count)

# 3. zip（商店上传 / 分发给别人）
#    用 .NET 的 ZipFile 而不是 Compress-Archive：后者会写进度条，在部分受限终端里
#    抛「读取控制台输出缓冲区时出现 Win32 内部错误」，且失败时不留提示。
if (Test-Path $zip) { Remove-Item $zip -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory(
    $stage,
    $zip,
    [System.IO.Compression.CompressionLevel]::Optimal,
    $false)   # $false = 不把版本目录本身打进 zip，manifest.json 位于 zip 根目录

$zipKb = [math]::Round((Get-Item $zip).Length / 1KB, 1)
Write-Host "   zip : $zip ($zipKb KB)" -ForegroundColor Green

Write-Host ''
Write-Host "打包完成：$dist" -ForegroundColor Cyan
Write-Host ("本地安装：edge://extensions → 开发人员模式 → 加载解压的扩展 → 选 {0}" -f $stage) -ForegroundColor DarkGray
