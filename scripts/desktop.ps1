#requires -Version 7.0
param(
    [Parameter(Mandatory)] [string] $Package,
    [Parameter(Mandatory)] [ValidatePattern('^\d+\.\d+\.\d+([-+][\w.-]+)?$')] [string] $Version
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw '请在 Windows 上构建桌面端。' }
$app = Join-Path $Package 'app'
$exe = Join-Path $Package '同频.exe'
if (Test-Path -LiteralPath $exe) { throw "保留已有文件 $exe" }
$null = New-Item -ItemType Directory -Path $app -Force
$compiler = "$env:WINDIR/Microsoft.NET/Framework64/v4.0.30319/csc.exe"
$source = (Resolve-Path -LiteralPath "$PSScriptRoot/../Desktop.cs").Path
$sdkVersion = '1.0.4258.31'
$sdkUrl = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$sdkVersion/microsoft.web.webview2.$sdkVersion.nupkg"

# 按 public/mark.svg 的 40 × 40 坐标生成桌面与任务栏所需的多分辨率图标。
function New-SquadCastIcon([string] $Path) {
    Add-Type -AssemblyName System.Drawing
    $sizes = 16, 24, 32, 48, 64, 128, 256
    $out = [IO.BinaryWriter]::new([IO.File]::Create($Path))
    $shape = [Drawing.Drawing2D.GraphicsPath]::new()
    $fill = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(192, 249, 135))
    $pen = [Drawing.Pen]::new([Drawing.Color]::FromArgb(16, 28, 32), 3.5)
    try {
        $shape.AddArc(0, 0, 24, 24, 180, 90)
        $shape.AddArc(16, 0, 24, 24, 270, 90)
        $shape.AddArc(16, 16, 24, 24, 0, 90)
        $shape.AddArc(0, 16, 24, 24, 90, 90)
        $shape.CloseFigure()
        $pen.StartCap = $pen.EndCap = 'Round'
        $out.Write([uint16]0)
        $out.Write([uint16]1)
        $out.Write([uint16]$sizes.Count)
        $offset = 6 + 16 * $sizes.Count
        foreach ($size in $sizes) {
            $bitmap = [Drawing.Bitmap]::new($size, $size)
            $g = [Drawing.Graphics]::FromImage($bitmap)
            $png = [IO.MemoryStream]::new()
            try {
                $g.SmoothingMode = 'AntiAlias'
                $g.PixelOffsetMode = 'Half'
                $g.ScaleTransform($size / 40, $size / 40)
                $g.FillPath($fill, $shape)
                foreach ($line in (8, 20, 23), (14, 14, 26), (20, 8, 32), (26, 13, 26), (32, 17, 21)) {
                    $g.DrawLine($pen, $line[0], $line[1], $line[0], $line[2])
                }
                $bitmap.Save($png, [Drawing.Imaging.ImageFormat]::Png)
                $out.Write([byte]($size % 256))
                $out.Write([byte]($size % 256))
                $out.Write([uint16]0)
                $out.Write([uint16]1)
                $out.Write([uint16]32)
                $out.Write([uint32]$png.Length)
                $out.Write([uint32]$offset)
                $next = $out.BaseStream.Position
                $out.BaseStream.Position = $offset
                $out.Write($png.ToArray())
                $offset = $out.BaseStream.Position
                $out.BaseStream.Position = $next
            } finally {
                $png.Dispose()
                $g.Dispose()
                $bitmap.Dispose()
            }
        }
    } finally {
        $pen.Dispose()
        $fill.Dispose()
        $shape.Dispose()
        $out.Dispose()
    }
}

$parent = (Resolve-Path -LiteralPath $Package).Path
$tmp = Join-Path $parent ('desktop-build-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $tmp
try {
    Invoke-WebRequest $sdkUrl -OutFile "$tmp/sdk.nupkg"
    $zip = [IO.Compression.ZipFile]::OpenRead("$tmp/sdk.nupkg")
    try {
        foreach ($file in 'lib/net462/Microsoft.Web.WebView2.Core.dll', 'lib/net462/Microsoft.Web.WebView2.WinForms.dll',
                'runtimes/win-x64/native/WebView2Loader.dll', 'LICENSE.txt', 'NOTICE.txt') {
            $item = $zip.GetEntry($file)
            if (-not $item) { throw "WebView2 SDK 缺少 $file" }
            $name = if ($file.EndsWith('.dll')) { $item.Name } else { 'WebView2-' + $item.Name }
            $path = Join-Path $app $name
            [IO.Compression.ZipFileExtensions]::ExtractToFile($item, $path)
            if ($file.EndsWith('.dll')) {
                $signature = Get-AuthenticodeSignature -LiteralPath $path
                if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -ne 'Microsoft Corporation') {
                    throw "无法验证微软签名 $name"
                }
            }
        }
    } finally { $zip.Dispose() }
    New-SquadCastIcon "$tmp/desktop.ico"
    $fileVersion = ($Version -split '[-+]')[0] + '.0'
    Set-Content -LiteralPath "$tmp/Version.cs" -Encoding utf8 -Value @"
[assembly: System.Reflection.AssemblyFileVersion("$fileVersion")]
[assembly: System.Reflection.AssemblyInformationalVersion("$Version")]
"@
    & $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /r:System.Windows.Forms.dll /r:System.Drawing.dll `
        "/r:$app\Microsoft.Web.WebView2.Core.dll" "/r:$app\Microsoft.Web.WebView2.WinForms.dll" `
        "/win32icon:$tmp\desktop.ico" "/out:$exe" $source "$tmp\Version.cs"
    if ($LASTEXITCODE -ne 0) { throw '同频.exe 编译失败。' }
    # 使用应用私有路径解析微软组件。带下载标记的程序集经 Assembly.LoadFrom 会报 0x80131515。
    Set-Content -LiteralPath "$exe.config" -Encoding utf8 -Value @'
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <runtime>
    <assemblyBinding xmlns="urn:schemas-microsoft-com:asm.v1">
      <probing privatePath="app"/>
    </assemblyBinding>
  </runtime>
</configuration>
'@
} finally {
    $resolved = (Resolve-Path -LiteralPath $tmp).Path
    if ($resolved -ne $tmp -or (Split-Path -Parent $resolved) -ne $parent) { throw '构建目录与预期不符。' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
