#requires -Version 7.0
param(
    [Parameter(Mandatory)] [string] $Archive,
    [Parameter(Mandatory)] [string] $Target,
    [Parameter(Mandatory)] [ValidatePattern('^\d+\.\d+\.\d+$')] [string] $Version
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw '请在 Windows 上构建安装程序。' }
$source = (Resolve-Path -LiteralPath $Archive).Path
$exe = [IO.Path]::GetFullPath($Target, $PWD.Path)
if ([IO.Path]::GetExtension($exe) -ne '.exe' -or (Test-Path -LiteralPath $exe)) { throw "请指定尚不存在的安装程序路径。$exe" }
$compiler = (Get-Command makensis.exe -ErrorAction Ignore | Select-Object -First 1).Source
if (!$compiler) {
    $compiler = Get-Item -Path "${env:ProgramFiles(x86)}/NSIS/makensis.exe", "$env:ProgramFiles/NSIS/makensis.exe",
        "$env:LOCALAPPDATA/electron-builder/Cache/nsis-*/nsis-*/Bin/makensis.exe" -ErrorAction Ignore |
        Select-Object -First 1 -ExpandProperty FullName
}
if (!$compiler) { throw '请安装 NSIS 3，或将 makensis.exe 所在目录添加到 PATH。' }

$out = Split-Path -Parent $exe
$stage = Join-Path $out ('squadcast-installer-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $stage
try {
    [IO.Compression.ZipFile]::ExtractToDirectory($source, $stage, [Text.Encoding]::UTF8)
    $package = Join-Path $stage 'SquadCast'
    $desktop = Join-Path $package '同频.exe'
    if ((Get-Item -LiteralPath $desktop).VersionInfo.ProductVersion -ne $Version -or
        !(Test-Path -LiteralPath "$desktop.config") -or !(Test-Path -LiteralPath "$package/app/bin/node.exe")) {
        throw '压缩包版本或结构不匹配。'
    }
    Add-Type -AssemblyName System.Drawing
    $icon = [Drawing.Icon]::ExtractAssociatedIcon($desktop)
    $stream = [IO.File]::Create("$stage/setup.ico")
    try { $icon.Save($stream) } finally { $stream.Dispose(); $icon.Dispose() }

    # 只移除本次打包的文件。用户后加的文件和应用偏好均保留。
    $uninstall = foreach ($item in (Get-ChildItem -LiteralPath $package -Recurse -Force | Sort-Object FullName -Descending)) {
        $path = [IO.Path]::GetRelativePath($package, $item.FullName)
        if ($path -match '[$"]') { throw "不支持的安装文件名 $path" }
        $command = if ($item.PSIsContainer) { 'RMDir' } else { 'Delete' }
        $command + ' "$INSTDIR\' + $path + '"'
    }
    Set-Content -LiteralPath "$stage/remove.nsh" -Value $uninstall -Encoding utf8BOM
    Set-Content -LiteralPath "$stage/setup.nsi" -Encoding utf8BOM -Value @'
Unicode true
RequestExecutionLevel user
Name "同频 SquadCast"
OutFile "SquadCast-Windows-x64.exe"
Icon "setup.ico"
UninstallIcon "setup.ico"
InstallDir "$LOCALAPPDATA\Programs\SquadCast"
AutoCloseWindow true
ShowInstDetails nevershow
ShowUninstDetails nevershow
BrandingText "同频 SquadCast"
SetCompressor zlib
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "同频 SquadCast"
VIAddVersionKey "FileDescription" "同频安装程序"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Evenstar-tools"

!include x64.nsh
!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\Evenstar.SquadCast"
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles
LoadLanguageFile "${NSISDIR}\Contrib\Language files\SimpChinese.nlf"

!macro CheckRunning
    System::Call 'kernel32::OpenEventW(i 0x100000, i 0, w "Local\SquadCast.Desktop") p .r0'
    StrCmp $0 0 idle
        System::Call 'kernel32::CloseHandle(p r0)'
        MessageBox MB_ICONEXCLAMATION|MB_OK "请先退出同频，再重试。" /SD IDOK
        SetErrorLevel 2
        Abort
    idle:
!macroend

Function .onInit
    ${IfNot} ${RunningX64}
        MessageBox MB_ICONEXCLAMATION|MB_OK "请使用 64 位 Windows。" /SD IDOK
        SetErrorLevel 3
        Abort
    ${EndIf}
    !insertmacro CheckRunning
FunctionEnd

Function un.onInit
    !insertmacro CheckRunning
FunctionEnd

Section
    SetShellVarContext current
    IfFileExists "$INSTDIR\*.*" 0 ready
    IfFileExists "$INSTDIR\卸载同频.exe" ready
        MessageBox MB_ICONEXCLAMATION|MB_OK "安装目录中有其他文件。请选择空目录，或先将原文件移至其他位置。" /SD IDOK
        SetErrorLevel 4
        Abort
    ready:
    SetOutPath "$INSTDIR"
    WriteUninstaller "$INSTDIR\卸载同频.exe"
    File /r "SquadCast\*"
    ; 非默认目录供便携安装验收使用，不改快捷方式、注册表或自启动。
    StrCmp "$INSTDIR" "$LOCALAPPDATA\Programs\SquadCast" 0 done
    CreateShortcut "$DESKTOP\同频.lnk" "$INSTDIR\同频.exe"
    CreateShortcut "$SMPROGRAMS\同频.lnk" "$INSTDIR\同频.exe"
    WriteRegStr HKCU "${UNINSTALL}" "DisplayName" "同频 SquadCast"
    WriteRegStr HKCU "${UNINSTALL}" "DisplayVersion" "${VERSION}"
    WriteRegStr HKCU "${UNINSTALL}" "Publisher" "Evenstar-tools"
    WriteRegStr HKCU "${UNINSTALL}" "DisplayIcon" "$INSTDIR\同频.exe"
    WriteRegStr HKCU "${UNINSTALL}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${UNINSTALL}" "UninstallString" '"$INSTDIR\卸载同频.exe"'
    WriteRegDWORD HKCU "${UNINSTALL}" "NoModify" 1
    WriteRegDWORD HKCU "${UNINSTALL}" "NoRepair" 1
    IfSilent done
    Exec '"$INSTDIR\同频.exe"'
    done:
SectionEnd

Section "Uninstall"
    SetShellVarContext current
    StrCmp "$INSTDIR" "$LOCALAPPDATA\Programs\SquadCast" 0 files
    Delete "$DESKTOP\同频.lnk"
    Delete "$SMPROGRAMS\同频.lnk"
    DeleteRegKey HKCU "${UNINSTALL}"
    files:
    !include "remove.nsh"
    Delete "$INSTDIR\卸载同频.exe"
    RMDir "$INSTDIR"
SectionEnd
'@
    & $compiler /V2 "/DVERSION=$Version" "$stage\setup.nsi"
    if ($LASTEXITCODE -ne 0) { throw 'NSIS 打包失败。' }
    [IO.File]::Move("$stage/SquadCast-Windows-x64.exe", $exe)
    Write-Output $exe
} finally {
    $resolved = (Resolve-Path -LiteralPath $stage).Path
    if ($resolved -ne $stage -or (Split-Path -Parent $resolved) -ne $out) { throw '构建目录与预期不符。' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
