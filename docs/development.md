# 同频开发与部署

## 配置与维护

桌面版通过 WinForms 和 WebView2 显示本机界面，自带 Node.js。桌面模式优先监听 4173，若已占用则自动换到空闲端口。关窗时停止服务和子进程。开发者可用 Node.js 22 在仓库目录启动本机服务。

```sh
npm ci
npm start
```

打开 [本机开房页](http://127.0.0.1:4173/)。开发模式支持网页快捷键，使用 Windows 全局快捷键需要编译按键助手。桌面端默认启用固定房间号。开发模式下可在启动前设置 `SQUADCAST_NUMBERS=1` 启用，设为 0 则关闭。房主身份默认存放在 `%LOCALAPPDATA%\SquadCast\rooms`。测试可用 `SQUADCAST_DATA` 指向独立目录。

- 端口默认 4173。使用 PowerShell 运行 `$env:PORT='4178'` 再执行 `node server.mjs --open` 可更改本机端口。
- 自有 HTTPS 域名可选配 `PUBLIC_URL` 和 `GUEST_PORT`。例如设置前者为 `https://room.example.com`，后者为 `4180`，让 HTTPS 反向代理将根路径和 WebSocket 的 `/room` 转发到本机 4180。仅代理访客端口，勿代理房主端口。此模式无需临时隧道。
- `ICE_SERVERS` 可设为 WebRTC 的 RTCIceServer JSON 数组，会替换默认的 Cloudflare 和 Google STUN 配置。保持 STUN 并按需加入 TURN。配置会发送给已入房成员，只使用限时凭据，切勿放入服务商主密钥。
- 在 Windows 源码目录运行 `New-Item -ItemType Directory -Force bin`，再用 PowerShell 执行 `& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /optimize+ /codepage:65001 /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll /out:bin/TalkKey.exe TalkKey.cs` 编译悬浮窗与全局快捷键助手。编译后重启服务。
- 隧道程序来自 [Cloudflare 官方发布页](https://github.com/cloudflare/cloudflared/releases)。可通过 `CLOUDFLARED` 指定其他安装路径。参阅 [Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) 和 [WebRTC TURN](https://webrtc.org/getting-started/turn-server)。

## 测试与打包

首次测试先运行 `npx playwright install --only-shell chromium`，再执行 `npm test`。测试使用临时回环端口、合成画面、合成游戏声和虚拟麦克风，检查锁房重连、独立观看、码率分配、语音、进房提示、退房回收和取消临时入口。不会创建公网隧道或注册全局快捷键。

测试还覆盖语音门限和增益、设备恢复、房间历史、试听和改键。在 Windows 桌面可单独运行 `pwsh -NoProfile -File ./checks/native.ps1 -HelperPath ./bin/TalkKey.exe` 测试悬浮窗和快捷键助手，期间会临时显示测试窗口和注册按键。

在 Windows x64 上安装官方 Node.js 22、PowerShell 7 和 .NET Framework 4.x 后，运行 `npm ci`，再执行以下命令。

```powershell
pwsh -NoProfile -File ./scripts/package.ps1
```

构建脚本下载 WebView2 SDK 和运行时许可文件，检查微软组件、Node.js 和 cloudflared 的签名，编译窗口和按键助手，再生成 `dist` 下带版本的 ZIP。可用 `-OutputDirectory` 指定其他输出目录。

在已安装 WebView2 的 Windows 桌面上退出同频，解压后运行 `node checks/desktop.mjs "解压路径/SquadCast"`。测试使用临时用户目录和模拟音视频，验证端口避让、重复启动、创建、粘贴加入、共享传输与关闭回收。桌面测试仅在本机运行。

安装包构建需要 NSIS 3。生成 ZIP 后执行以下命令，安装回归在隔离目录模拟下载标记、安装、覆盖修复、打开和卸载。

```powershell
$version = (Get-Content package.json -Raw -Encoding utf8 | ConvertFrom-Json).version
./scripts/installer.ps1 -Version $version -Archive "dist/同频-SquadCast-$version-Windows-x64.zip" -Target "dist/SquadCast-$version-Setup-x64.exe"
./checks/installer.ps1 -Installer "dist/SquadCast-$version-Setup-x64.exe"
```

运行 `node checks/number-live.mjs` 或为安装测试添加 `-TestNumbers` 会使用临时测试身份连接真实 PeerJS 服务。运行 `node scripts/guest-site.mjs` 可构建静态访客页面。主分支更新后由 Guest site 工作流发布到 GitHub Pages。

每次改动邀请、信令或媒体协议，都要保留旧版入房与通话能力。新增字段应允许旧客户端省略，锁房、房间凭证和权限校验保持有效。`npm test` 覆盖旧版握手、断线处理及错误应答。发布前用 `node checks/number-live.mjs "房主的 SquadCast 目录" "访客的 SquadCast 目录"` 交叉验证新旧两版，再交换目录复测。对不支持固定房间号的版本，使用 HTTPS 临时邀请验证双方通话和轮流共享。

## 维护

主分支为 `main`。建议从短期分支提交 PR，说明改动目的、实际验证环境和影响范围。发版时同步更新版本号、[更新记录](../CHANGELOG.md) 与 [首页下载链接](../README.md)。检查通过后，用对应的 `vX.Y.Z` 标签发布安装包，确认未登录也能下载。安装包只放在 Releases。

打包脚本从 [使用指南](guide.md) 生成随附的「使用说明.txt」。修改指南后请检查纯文本内容。

反馈问题请省略邀请链接、房间凭证、TURN 密钥和私人截图。
