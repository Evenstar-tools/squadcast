#requires -Version 7.0
# 在 Windows 桌面运行，使用两个不常用的功能键。热键消息仅发给本次启动的助手窗口。
param([string] $HelperPath = (Join-Path $PSScriptRoot '../bin/TalkKey.exe'))
$ErrorActionPreference = 'Stop'
$helper = (Resolve-Path -LiteralPath $HelperPath).Path
$children = [Collections.Generic.List[Diagnostics.Process]]::new()

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class SquadWindowTest {
    [DllImport("user32")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32")] public static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("user32")] public static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr id, IntPtr arg);
    [DllImport("user32")] static extern bool EnumWindows(Visit callback, IntPtr param);
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    delegate bool Visit(IntPtr hwnd, IntPtr param);
    public static IntPtr Find(uint id) {
        IntPtr result = IntPtr.Zero;
        EnumWindows(delegate(IntPtr hwnd, IntPtr param) {
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid != id || !IsWindowVisible(hwnd)) return true;
            result = hwnd;
            return false;
        }, IntPtr.Zero);
        return result;
    }
}
'@

function Start-SquadHelper([string] $Flags, [int] $ParentId = $PID) {
    $config = [Diagnostics.ProcessStartInfo]::new($helper, "$ParentId $Flags")
    $config.UseShellExecute = $false
    $config.WindowStyle = 'Hidden'
    $config.CreateNoWindow = $true
    $config.RedirectStandardInput = $true
    $config.RedirectStandardOutput = $true
    $config.StandardInputEncoding = [Text.UTF8Encoding]::new($false)
    $child = [Diagnostics.Process]::Start($config)
    $children.Add($child)
    return $child
}

function Read-SquadEvent($Child, [string[]] $Expected) {
    $line = $Child.StandardOutput.ReadLineAsync()
    if (!$line.Wait(4000)) { throw "等待助手响应超时，预期 $Expected" }
    if ($line.Result -notin $Expected) { throw "预期 $Expected，收到 $($line.Result)" }
    return $line.Result
}

try {
    $ptt = Start-SquadHelper '--ptt 135'
    $null = Read-SquadEvent $ptt @('0', '1')
    $toggle = Start-SquadHelper '--toggle 7 134' $ptt.Id
    $null = Read-SquadEvent $toggle 'ready'
    $conflict = Start-SquadHelper '--toggle 7 134'
    $null = Read-SquadEvent $conflict 'unavailable'
    if (!$conflict.WaitForExit(2000)) { throw '冲突的助手未退出' }

    $hud = Start-SquadHelper '--overlay' $ptt.Id
    $null = Read-SquadEvent $hud 'ready'
    $hide = Read-SquadEvent $hud @('hide-ready', 'hide-unavailable')
    $frame = '{"corner":"tr","opacity":88,"mic":true,"rtt":30,"members":[{"name":"测试","self":true,"speaking":true}]}'
    $hud.StandardInput.WriteLine($frame)
    for ($i = 0; $i -lt 60; $i++) {
        $window = [SquadWindowTest]::Find($hud.Id)
        if ($window) {
            $style = [SquadWindowTest]::GetWindowLong($window, -20)
            if (($style -band 0x080800a8) -eq 0x080800a8) { break }
        }
        Start-Sleep -Milliseconds 50
    }
    if (!$window -or [SquadWindowTest]::GetForegroundWindow() -eq $window) { throw '窗口未显示或抢占焦点' }
    if (($style -band 0x080800a8) -ne 0x080800a8) { throw '悬浮窗缺少置顶、穿透或非激活样式' }
    if ($hide -eq 'hide-ready') {
        foreach ($state in 'hidden', 'visible') {
            if (![SquadWindowTest]::PostMessage($window, 0x0312, 2, 0)) { throw '无法发送悬浮窗测试消息' }
            $null = Read-SquadEvent $hud $state
            $hud.StandardInput.WriteLine($frame)
            Start-Sleep -Milliseconds 180
            if ([SquadWindowTest]::IsWindowVisible($window) -ne ($state -eq 'visible')) { throw '显示状态错误' }
            if ($state -eq 'visible' -and (([SquadWindowTest]::GetWindowLong($window, -20) -band 0x080800a8) -ne 0x080800a8 -or
                [SquadWindowTest]::GetForegroundWindow() -eq $window)) { throw '恢复显示后悬浮窗未保持置顶、穿透或焦点' }
        }
    }
    $hud.StandardInput.Close()
    if (!$hud.WaitForExit(3000) -or $hud.ExitCode) { throw '关闭输入后悬浮窗未正常退出' }
    $ptt.Kill()
    if (!$toggle.WaitForExit(3000) -or $toggle.ExitCode) { throw '父进程退出后快捷键助手未正常退出' }
    Write-Output "Windows 悬浮窗、按键助手、冲突与回收通过。隐藏热键状态 $hide"
} finally {
    foreach ($child in $children) {
        if (!$child.HasExited) { $child.Kill(); $child.WaitForExit(2000) | Out-Null }
        $child.Dispose()
    }
}
