#requires -Version 7.0
param(
    [string] $OutputDirectory = (Join-Path $PSScriptRoot '../dist')
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw '请在 Windows 上打包。' }
$root = Split-Path -Parent $PSScriptRoot
$manifest = Get-Content -LiteralPath "$root/package.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $manifest.version
if ($version -notmatch '^\d+\.\d+\.\d+([-+][\w.-]+)?$') { throw 'package.json 中的版本号无效。' }
$output = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($OutputDirectory, $PWD.Path))
$target = Join-Path $output "同频-SquadCast-$version-Windows-x64.zip"
if (Test-Path -LiteralPath $target) { throw "保留已有文件，请更换输出目录或版本号。$target" }

function Assert-SignedProgram([string] $Path, [string] $Publisher) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -ne $Publisher) {
        throw "无法验证 $Publisher 的签名。$Path"
    }
}

$ws = Join-Path $root 'node_modules/ws'
if (-not (Test-Path -LiteralPath "$ws/package.json") -or
    (Get-Content -LiteralPath "$ws/package.json" -Raw -Encoding UTF8 | ConvertFrom-Json).version -ne $manifest.dependencies.ws) {
    throw '请先在仓库根目录运行 npm ci。'
}
$csc = "$env:WINDIR/Microsoft.NET/Framework64/v4.0.30319/csc.exe"
if (-not (Test-Path -LiteralPath $csc)) { throw '缺少 .NET Framework 4.x 的 csc.exe。' }

# 在输出目录下独立暂存，成功后才把完整 ZIP 移到最终位置。
$stage = Join-Path $output ("squadcast-build-" + [guid]::NewGuid().ToString('N'))
$package = Join-Path $stage 'SquadCast'
$bin = Join-Path $package 'bin'
$tunnelVersion = '2026.12.0'
$null = New-Item -ItemType Directory -Path $bin
try {
    Copy-Item -LiteralPath (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source -Destination "$bin/node.exe"
    Assert-SignedProgram "$bin/node.exe" 'OpenJS Foundation'
    $runtime = & "$bin/node.exe" -p "process.versions.node + ' ' + process.arch"
    if ($LASTEXITCODE -ne 0 -or $runtime -notmatch '^(22\.\d+\.\d+) x64$') { throw '需要 Node.js 22 x64。' }
    $nodeVersion = $Matches[1]
    Invoke-WebRequest "https://raw.githubusercontent.com/nodejs/node/v$nodeVersion/LICENSE" -OutFile "$bin/node-LICENSE.txt"

    $tunnel = Join-Path $bin 'cloudflared.exe'
    if (Test-Path -LiteralPath "$root/bin/cloudflared.exe") {
        Copy-Item -LiteralPath "$root/bin/cloudflared.exe" -Destination $tunnel
    } else {
        Invoke-WebRequest "https://github.com/cloudflare/cloudflared/releases/download/$tunnelVersion/cloudflared-windows-amd64.exe" -OutFile $tunnel
    }
    Assert-SignedProgram $tunnel 'Cloudflare, Inc.'
    $release = & $tunnel --version
    if ($LASTEXITCODE -ne 0 -or $release -notlike "cloudflared version $tunnelVersion *") {
        throw "需要 cloudflared $tunnelVersion。可移走 bin/cloudflared.exe 后重新打包以自动下载。"
    }
    Invoke-WebRequest "https://raw.githubusercontent.com/cloudflare/cloudflared/$tunnelVersion/LICENSE" -OutFile "$bin/cloudflared-LICENSE.txt"

    $helper = Join-Path $bin 'TalkKey.exe'
    & $csc /nologo /target:exe /optimize+ /codepage:65001 /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll "/out:$helper" (Join-Path $root 'TalkKey.cs')
    if ($LASTEXITCODE -ne 0) { throw 'TalkKey 编译失败。' }
    Copy-Item -LiteralPath "$root/server.mjs", "$root/tunnel.mjs", "$root/TalkKey.cs" -Destination $package
    $null = New-Item -ItemType Directory -Path "$package/public", "$package/node_modules"
    foreach ($file in 'index.html', 'camp.svg', 'mark.svg', 'style.css', 'client.js', 'icons.js', 'rtc.js', 'quality.js', 'voice.js', 'shortcuts.js', 'preferences.js') {
        Copy-Item -LiteralPath "$root/public/$file" -Destination "$package/public"
    }
    Copy-Item -LiteralPath $ws -Destination "$package/node_modules/ws" -Recurse

    $launcher = @'
@echo off
setlocal
pushd "%~dp0"
title SquadCast
"bin\node.exe" server.mjs --open
if errorlevel 1 pause
popd
endlocal
'@
    Set-Content -LiteralPath "$package/启动同频.cmd" -Value ($launcher -replace '\r?\n', "`r`n") -Encoding ascii
    $readme = Get-Content -LiteralPath "$root/README.md" -Raw -Encoding UTF8
    if ($readme -notmatch '(?ms)^## 第一次开房\s.*?(?=^## 配置与维护\s)') { throw '找不到 README 中的使用说明。' }
    $guide = $Matches[0].Trim() -replace '(?m)^## ', ''
    $guide = $guide.Replace('[启动同频.cmd](./启动同频.cmd)', '「启动同频.cmd」').Replace('[本机开房页](http://127.0.0.1:4173/)', 'http://127.0.0.1:4173/')
    $intro = "同频 SquadCast $version Windows 64 位便携版`n请完整解压，再双击「启动同频.cmd」。已自带运行环境，无需另装 Node.js。`n`n"
    Set-Content -LiteralPath "$package/使用说明.txt" -Encoding utf8BOM -Value (($intro + $guide) -replace '\r?\n', "`r`n")

    $archive = Join-Path $stage 'portable.zip'
    [IO.Compression.ZipFile]::CreateFromDirectory($package, $archive, 'Optimal', $true, [Text.Encoding]::UTF8)
    [IO.File]::Move($archive, $target)
    Write-Output $target
} finally {
    $resolved = (Resolve-Path -LiteralPath $stage).Path
    if ($resolved -eq $stage -and (Split-Path -Parent $resolved) -eq $output) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
