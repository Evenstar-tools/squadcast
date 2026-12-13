#requires -Version 7.0
param([Parameter(Mandatory)] [string] $Installer, [switch] $TestNumbers)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw '安装程序回归需要 Windows。' }
$exe = Get-Item -LiteralPath $Installer
if (Get-Process -Name '同频' -ErrorAction Ignore) { throw '请先退出正在使用的同频。' }
$work = [IO.Directory]::CreateDirectory((Join-Path $PSScriptRoot '../_work/installer041')).FullName
$stage = Join-Path $work ('setup-test-' + [guid]::NewGuid().ToString('N'))
$target = Join-Path $stage '安装测试 目录'
$null = New-Item -ItemType Directory -Path $stage

function Install-SquadCastTest {
    # NSIS 的 /D 必须放在最后，含空格时也不加双引号。隔离目录不创建系统快捷方式及卸载条目。
    $proc = Start-Process -FilePath $exe.FullName -ArgumentList "/S /D=$target" -WindowStyle Hidden -Wait -PassThru
    if ($proc.ExitCode -ne 0) { throw "安装失败，退出码 $($proc.ExitCode)" }
    foreach ($name in '同频.exe', '同频.exe.config', '卸载同频.exe', 'app/bin/node.exe', 'app/server.mjs',
        'app/Microsoft.Web.WebView2.Core.dll', 'app/Microsoft.Web.WebView2.WinForms.dll', 'app/WebView2Loader.dll') {
        if (!(Test-Path -LiteralPath "$target/$name" -PathType Leaf)) { throw "安装后找不到 $name" }
    }
    if ((Get-Item -LiteralPath "$target/同频.exe").VersionInfo.ProductVersion -ne $exe.VersionInfo.ProductVersion) {
        throw '程序和安装包的版本号不一致。'
    }
}

try {
    Install-SquadCastTest
    Set-Content -LiteralPath "$target/app/用户文件.txt" -Value '保留' -Encoding utf8
    Set-Content -LiteralPath "$target/同频.exe.config" -Value '损坏的配置' -Encoding utf8
    Install-SquadCastTest
    $config = [xml](Get-Content -LiteralPath "$target/同频.exe.config" -Raw -Encoding utf8)
    if ($config.configuration.runtime.assemblyBinding.probing.privatePath -ne 'app') { throw '重新安装未能恢复配置。' }
    # 模拟 Windows 从下载的 ZIP 解压 DLL 后的来源标记，确认 .NET Framework 实际能解析私有依赖。
    foreach ($file in Get-ChildItem -LiteralPath "$target/app" -Filter '*.dll') {
        Set-Content -LiteralPath $file.FullName -Stream Zone.Identifier -Value "[ZoneTransfer]`r`nZoneId=3" -Encoding ascii
    }
    $options = @(if ($TestNumbers) { '--numbers' })
    & node (Join-Path $PSScriptRoot 'desktop.mjs') $target @options
    if ($LASTEXITCODE -ne 0) { throw '带下载标记的客户端无法正常启动。' }
    $proc = Start-Process -FilePath "$target/卸载同频.exe" -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru
    if ($proc.ExitCode -ne 0) { throw "卸载失败，退出码 $($proc.ExitCode)" }
    $remaining = @(Get-ChildItem -LiteralPath $target -Recurse -File -Force)
    if ($remaining.Count -ne 1 -or $remaining[0].Name -ne '用户文件.txt' -or
        (Get-Content -LiteralPath $remaining[0].FullName -Raw -Encoding utf8).Trim() -ne '保留') { throw '卸载保留范围异常。' }
    Write-Output '单文件安装、覆盖修复、下载标记启动、卸载及保留额外文件通过。'
} finally {
    $resolved = (Resolve-Path -LiteralPath $stage).Path
    if ($resolved -ne $stage -or (Split-Path -Parent $resolved) -ne $work) { throw '安装测试目录与预期不符。' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
