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
$app = Join-Path $package 'app'
$bin = Join-Path $app 'bin'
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
    Copy-Item -LiteralPath "$root/server.mjs", "$root/tunnel.mjs", "$root/guest.mjs", "$root/room-id.mjs", "$root/package.json" -Destination $app
    $null = New-Item -ItemType Directory -Path "$app/public", "$app/node_modules"
    foreach ($file in 'index.html', 'camp.svg', 'mark.svg', 'style.css', 'client.js', 'icons.js', 'rtc.js', 'quality.js', 'voice.js', 'shortcuts.js', 'preferences.js', 'invitation.js', 'numbers.js', 'verify-room.js') {
        Copy-Item -LiteralPath "$root/public/$file" -Destination "$app/public"
    }
    Copy-Item -LiteralPath $ws -Destination "$app/node_modules/ws" -Recurse
    $null = New-Item -ItemType Directory -Path "$app/node_modules/peerjs/dist"
    Copy-Item -LiteralPath "$root/node_modules/peerjs/dist/peerjs.min.js" -Destination "$app/node_modules/peerjs/dist/"
    Copy-Item -LiteralPath "$root/node_modules/peerjs/LICENSE" -Destination "$app/node_modules/peerjs/"

    & "$PSScriptRoot/desktop.ps1" -Package $package -Version $version
    $readme = Get-Content -LiteralPath "$root/README.md" -Raw -Encoding UTF8
    if ($readme -notmatch '(?ms)^## 第一次开房\s.*?(?=^## 配置与维护\s)') { throw '找不到 README 中的使用说明。' }
    $guide = $Matches[0].Trim() -replace '(?m)^## ', ''
    $intro = "同频 SquadCast $version Windows x64 桌面版`n从桌面快捷方式打开同频，队友也可以访问 https://evenstar-tools.github.io/squadcast/ 输入房间号。`n`n"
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
