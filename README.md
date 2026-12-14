# <img src="public/mark.svg" width="36" height="36" align="absmiddle" alt=""> 同频 SquadCast

同频支持 **2～6 人** 实时语音。一人用 Windows 客户端共享游戏画面，队友输入 12 位房间号就能边看边聊。

**[下载 Windows x64 安装包](https://github.com/Evenstar-tools/squadcast/releases/download/v0.4.3/SquadCast-0.4.3-Setup-x64.exe)**　·　**[在网页加入房间](https://evenstar-tools.github.io/squadcast/)**　·　[使用指南](docs/guide.md)　·　[更新记录](CHANGELOG.md)

![同频三人房间，房主共享营地画面，两名队友正在观看，右侧显示说话和关麦状态](docs/images/room.png)

*本机三人演示，分享的是同频内置营地图。图中 Ping 为本机回环值，实际联机时显示与队友的网络往返时间。*

## 第一局怎么开

1. **房主开房**　退出旧版，双击安装包。打开同频，点「创建房间」，首次使用时允许麦克风权限。进房默认开麦。
2. **队友加入**　把顶部的 12 位房间号告诉队友。队友在客户端点「加入房间」或用网页输入号码。双方都装了客户端时，直接报号码就行，无需打开 GitHub。
3. **共享游戏**　点「共享屏幕」，**点一下游戏窗口或整个屏幕的缩略图**，再点「共享」。即使只有一块屏幕，也要选中缩略图，灰色按钮才会亮起。停止共享后仍可语音。

下次在原电脑、同一 Windows 用户下用相同房间名开房，号码不变。队友可勾选「在此设备记住房间号」。只把号码发给信任的人，人齐后可在「设置 → 房间」锁房。

## 游戏中怎么用

| 想做什么 | 怎么操作 |
| --- | --- |
| 切换麦克风 | 在同频窗口按 `M`。Windows 房主切回游戏后可用全局快捷键，默认 `Ctrl + Alt + M`，以昵称下方显示为准。 |
| 听声辨认麦克风状态 | **v0.4.3** 开麦响上行短音，关麦响下行短音。「设置 → 语音」里可以单独关闭开关麦提示音，保留进房「叮咚」。 |
| 查看谁在说话 | Windows 房主在「设置 → 悬浮窗」开启游戏悬浮窗。默认按 `Ctrl + Alt + H` 隐藏或恢复。 |
| 减少游戏卡顿 | 在「设置 → 画面」切到「流畅」或「仅语音」。点成员列表旁的信号图标查看 Ping、丢包和连接方式。 |

## 安装和联机问题

- **安装后提示缺少运行时**　安装 [Microsoft Edge WebView2 常青版](https://developer.microsoft.com/microsoft-edge/webview2/) 后重试。需要其他版本可到 [发布页](https://github.com/Evenstar-tools/squadcast/releases) 下载。
- **队友还在用旧版**　0.4.1 起可用固定房间号。旧版没有号码输入框时，可用浏览器打开房主发来的固定链接。更多组合见[跨版本加入说明](docs/guide.md#和不同版本的队友一起玩)。
- **能进房却听不到或看不到**　先检查麦克风和「点此播放声音」，再查看成员连接状态。音视频优先用 WebRTC 直连，部分网络需要自行配置 TURN 中继。详见[异地连接](docs/guide.md#异地连接)。

[开发、部署与打包](docs/development.md) · [反馈问题](https://github.com/Evenstar-tools/squadcast/issues)（请隐去房间号、邀请链接和私人画面）
