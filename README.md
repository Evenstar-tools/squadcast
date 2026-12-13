# 同频 SquadCast

给 2～6 人游戏小队用的 Windows 开房工具。每次一个人共享游戏画面，所有人可以同时语音。队友用浏览器加入，无需安装。

**[下载 Windows x64 便携版](https://github.com/Evenstar-tools/squadcast/releases/latest)** · [更新记录](CHANGELOG.md) · [反馈问题](https://github.com/Evenstar-tools/squadcast/issues)

下载名称以 `同频-SquadCast` 开头的 ZIP，完整解压后运行。GitHub 自动生成的 Source code 压缩包供开发使用。

## 第一次开房

1. 双击 [启动同频.cmd](./启动同频.cmd)。保留命令窗口。如果没有自动打开，请用 Chrome 或 Edge 访问 [本机开房页](http://127.0.0.1:4173/)。
2. 输入昵称，点「创建房间」。房主和队友进房后默认持续开麦，首次使用需允许麦克风权限。屏幕仍需手动共享。
3. 点「邀请队友」→「生成异地链接」→「复制链接」。只发给信任的队友。对方打开完整链接，填昵称后加入。请勿直接复制房主地址栏里的 127.0.0.1 地址给异地好友。
4. 点「共享屏幕」，在浏览器中选择游戏窗口。想分享游戏声音时，在选框中勾选共享音频（如有）。可先试浏览器标签页。共享整个系统的声音时，队友可能听到自己的回声。
5. 自己进房或有队友加入时会听到一声「叮咚」，可在「设置」关闭进房提示音。说话时头像会亮起。队友可分别调节每个人和游戏的音量。停止共享后仍可继续聊天。
6. 房主点「结束房间」会断开所有人，旧链接失效。命令窗口中按 Ctrl+C 关闭程序。直接关掉房主页面会保留约 30 秒的重连时间。

只想在本机试用，可点「仅复制本机测试链接」，在另一个浏览器窗口粘贴打开。测试时请戴耳机或只开一个麦克风。

## 玩游戏时说话

- 点「关麦」或在页面内按 M 关麦，再点「开麦」或按 M 恢复。自动重连保留开关麦状态。主动离开再进房时默认开麦。「静音收听」只关闭自己听到的声音和提示音。
- Windows 房主可在游戏中按 Ctrl + Alt + M 开关麦。若已被占用，则自动尝试 Ctrl + Alt + K。以自己昵称下方显示的快捷键为准。两组都不可用时，仍可切回网页按 M。
- Windows 房主在「设置」勾选「按住右 Ctrl 说话」并开麦后，可以切回游戏。按住右 Ctrl 发送语音，松开静音。请避开游戏内已有的按键绑定。仅在启用此功能且开麦时，TalkKey 助手检查右 Ctrl 的按下状态，不保存记录。
- 浏览器访客可在页面获得焦点时按住 V 说话。切到游戏后想继续发言，请使用持续开麦。
- 页面快捷键为 M 开关麦、D 关闭或恢复收听、F 全屏。设置中可以更换麦克风，浏览器授权后才会显示设备名称。

## 画质和延迟

选档是采集目标和单个观众的视频码率上限，实际分辨率与帧率以画面上方的接收数据为准。将鼠标移入画面可显示控制栏。成员旁的毫秒数是网络往返时间，不含游戏渲染、采集、编解码和显示。

| 档位 | 目标画面 | 每名观众视频上行上限 | 5 名观众合计 |
| --- | --- | --- | --- |
| 流畅 | 720p / 30 帧 | 2.2 Mbps | 11 Mbps |
| 游戏（默认） | 720p / 60 帧 | 4.2 Mbps | 21 Mbps |
| 高清 | 1080p / 60 帧 | 8 Mbps | 40 Mbps |

画面和语音使用 WebRTC，每个观看者单独连接分享者。上表未计语音和协议开销。人数增加时上行带宽和编码负荷一起增加。卡顿时先切「流畅」，将游戏切换到无边框窗口，暂停其他上传。若游戏影响浏览器性能，给显卡留些余量。

## 异地连接

本机服务只监听回环地址。首次生成异地链接时启动随附的 Cloudflare Quick Tunnel，只开放访客网页和房间信令。房主控制入口保留在本机。访客链接含随机房间凭证，拿到链接的人可以加入未锁定的房间。人齐后可点锁形按钮。锁房期间断线的队友可能需要房主解锁后再加入。

- 临时公网入口用于试用，依赖 Cloudflare 可达性。生成失败时可检查网络后重试。手机或内置浏览器加入遇到权限问题，请改用桌面 Chrome 或 Edge。
- 能进房但没有声音和画面时，检查成员连接状态、麦克风状态和「点此播放声音」。媒体直连失败时可点重连，或换网络。直连会让队友获知网络地址。
- 此版本未附带商业 TURN 服务。临时隧道不转发音视频。严格 NAT、公司网络等环境下可能需要配置 TURN 中继。要长期稳定开房，可用固定 HTTPS 入口和自有 TURN。
- 屏幕和语音不在本机房间服务中录制或落盘。请注意游戏以外的通知和私人窗口。

## 配置与维护

便携版已包含运行环境。开发者可用 Node.js 22 在仓库目录启动本机服务。

```sh
npm ci
npm start
```

打开 [本机开房页](http://127.0.0.1:4173/)。开发模式支持网页快捷键，使用 Windows 全局快捷键需要编译按键助手。异地邀请需要可用的 cloudflared 或下方的自有入口。

- 端口默认 4173。使用 PowerShell 运行 `$env:PORT='4178'` 再执行 `node server.mjs --open` 可更改本机端口。
- 自有 HTTPS 域名可选配 `PUBLIC_URL` 和 `GUEST_PORT`。例如设置前者为 `https://room.example.com`，后者为 `4180`，让 HTTPS 反向代理将根路径和 WebSocket 的 `/room` 转发到本机 4180。仅代理访客端口，勿代理房主端口。此模式无需临时隧道。
- `ICE_SERVERS` 可设为 WebRTC 的 RTCIceServer JSON 数组，会替换默认的 Cloudflare 和 Google STUN 配置。保持 STUN 并按需加入 TURN。配置会发送给已入房成员，只使用限时凭据，切勿放入服务商主密钥。
- 在 Windows 源码目录运行 `New-Item -ItemType Directory -Force bin`，再用 PowerShell 执行 `& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /optimize+ /out:bin/TalkKey.exe TalkKey.cs` 可单独编译全局快捷键助手。编译后重启服务。
- 隧道程序来自 [Cloudflare 官方发布页](https://github.com/cloudflare/cloudflared/releases)。可通过 `CLOUDFLARED` 指定其他安装路径。参阅 [Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) 和 [WebRTC TURN](https://webrtc.org/getting-started/turn-server)。

## 测试与打包

首次测试先运行 `npx playwright install --only-shell chromium`，再执行 `npm test`。测试会临时占用本机 43129 端口，使用合成画面和虚拟麦克风检查三人房、语音、进房提示、退房回收和取消临时入口，不会创建公网隧道。

在 Windows x64 上安装官方 Node.js 22、PowerShell 7 和 .NET Framework 4.x 后，运行 `npm ci`，再执行以下命令。

```powershell
pwsh -NoProfile -File ./scripts/package.ps1
```

构建脚本下载运行时许可文件，检查 Node.js 和 cloudflared 的签名，编译按键助手，再生成 `dist` 下带版本的 ZIP。可用 `-OutputDirectory` 指定其他输出目录。

## 维护

主分支为 `main`。建议从短期分支提交 PR，说明改动目的、实际验证环境和影响范围。检查通过后更新版本号与 [更新记录](CHANGELOG.md)，使用对应的 `vX.Y.Z` 标签发布便携包。仓库只跟踪源码和构建脚本。

反馈问题请省略邀请链接、房间凭证、TURN 密钥和私人截图。
