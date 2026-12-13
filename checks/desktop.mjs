// Windows 本地验收。node checks/desktop.mjs <解压后的 SquadCast 目录>
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { readFile, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

assert.ok(process.platform === 'win32' && process.argv[2], '用法：node checks/desktop.mjs <解压后的 SquadCast 目录>')
const executable = resolve(process.argv[2], '同频.exe')
const live = process.argv.includes('--numbers')
const binary = await readFile(executable)
assert.equal(binary.readUInt16LE(binary.readUInt32LE(0x3c) + 24 + 68), 2, '客户端必须是无控制台的 Windows GUI 程序')
const shell = script => execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
  windowsHide: true, encoding: 'utf8', timeout: 12_000,
}).trim()
assert.equal(shell('if (Get-Process -Name 同频 -ErrorAction Ignore) { "running" }'), '', '请先退出正在使用的同频')

async function listen(port) {
  const listener = createServer().listen(port, '127.0.0.1')
  await once(listener, 'listening')
  return listener
}

// 仅本次启动可调试，使用独立用户数据。开房期间不点击邀请、不访问公网 STUN。
const debug = await listen(0)
const port = debug.address().port
const endpoint = 'http://127.0.0.1:' + port
await mkdir('_work', { recursive: true })
const work = await realpath('_work')
const profile = await mkdtemp(join(work, 'desktop-qa-'))
const media = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio']
const busy = await listen(0)
const busyPort = busy.address().port
debug.close()
const launch = () => spawn(executable, [], {
  windowsHide: true, stdio: 'ignore',
  env: {
    ...process.env, PORT: String(busyPort), GUEST_PORT: '0', PUBLIC_URL: '', ICE_SERVERS: '[]',
    SQUADCAST_NUMBERS: live ? '1' : '0', SQUADCAST_DATA: profile,
    WEBVIEW2_USER_DATA_FOLDER: profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [...media, '--remote-debugging-port=' + port].join(' '),
  },
})

// 保留应用内的采集、处理、发布、编解码和播放流程。用合成信号替代物理设备和系统选屏。
function syntheticMedia() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia ||
      !navigator.mediaDevices.getDisplayMedia || !window.RTCPeerConnection) {
    throw new Error('WebView2 缺少语音、共享或 WebRTC 接口')
  }
  navigator.mediaDevices.getUserMedia = async () => {
    const audio = new AudioContext()
    const tone = audio.createOscillator()
    const output = audio.createMediaStreamDestination()
    tone.connect(output)
    tone.start()
    return output.stream
  }
  navigator.mediaDevices.getDisplayMedia = async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 360
    const ctx = canvas.getContext('2d')
    const stream = canvas.captureStream(24)
    const [track] = stream.getVideoTracks()
    let index = 0
    const timer = setInterval(() => {
      if (track.readyState === 'ended') return clearInterval(timer)
      ctx.fillStyle = index++ % 12 < 6 ? 'blue' : 'red'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }, 50)
    return stream
  }
}

const app = launch()
// 测试进程以隐藏窗口运行，不能依赖 MainWindowHandle；只向本次启动的同频窗口发送 WM_CLOSE。
function closeWindow() {
  return shell(`
    Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class RoomTestWindow {
    delegate bool Visit(IntPtr window, IntPtr data);
    [DllImport("user32")] static extern bool EnumWindows(Visit visit, IntPtr data);
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder title, int count);
    [DllImport("user32")] static extern bool PostMessage(IntPtr window, int code, IntPtr w, IntPtr l);
    public static int Close(uint processId) {
        int found = 0;
        EnumWindows(delegate(IntPtr window, IntPtr data) {
            uint pid;
            GetWindowThreadProcessId(window, out pid);
            if (pid != processId) return true;
            var title = new StringBuilder(256);
            GetWindowText(window, title, title.Capacity);
            if (title.ToString() == "同频" && PostMessage(window, 0x10, IntPtr.Zero, IntPtr.Zero)) found++;
            return true;
        }, IntPtr.Zero);
        return found;
    }
}
'@
    [RoomTestWindow]::Close(${app.pid})
  `)
}
let desktop, browser, duplicate, roomPort
const errors = []
try {
  for (let attempt = 0; attempt < 150; attempt++) {
    assert.equal(app.exitCode, null, '客户端启动失败')
    const targets = await fetch(endpoint + '/json/list', { signal: AbortSignal.timeout(500) })
      .then(r => r.json()).catch(() => [])
    if (targets.some(t => /^http:\/\/127\.0\.0\.1:\d+\//.test(t.url))) break
    await delay(150)
  }
  desktop = await chromium.connectOverCDP(endpoint, { timeout: 5000 })
  const [context] = desktop.contexts()
  const [host] = context.pages()
  host.setDefaultTimeout(15_000)
  host.on('pageerror', err => errors.push(err.message))
  await host.locator('#enter').waitFor()
  const origin = new URL(host.url())
  assert.equal(origin.hostname, '127.0.0.1')
  roomPort = Number(origin.port)
  assert.notEqual(roomPort, busyPort, '未处理本机端口占用')
  duplicate = launch()
  await Promise.race([once(duplicate, 'exit'), delay(6000, null, { ref: false })])
  assert.equal(duplicate.exitCode, 0, '再次启动应转到原窗口并正常退出')
  assert.equal(context.pages().length, 1)
  const tree = JSON.parse(shell(`
    $children = Get-CimInstance Win32_Process -Filter 'ParentProcessId = ${app.pid}'
    $runtime = @($children | Where-Object Name -eq 'node.exe')
    $helpers = Get-CimInstance Win32_Process -Filter "ParentProcessId = $($runtime[0].ProcessId)"
    [pscustomobject]@{
      servers = $runtime.Count
      unwanted = @(($children + @($helpers)) | Where-Object Name -in 'cmd.exe','msedge.exe','chrome.exe','rundll32.exe').Count
    } | ConvertTo-Json
  `))
  assert.deepEqual(tree, { servers: 1, unwanted: 0 })
  console.log('桌面单实例、独立窗口、端口冲突自动恢复与后台服务通过')

  await host.evaluate(syntheticMedia)
  await host.locator('#enter').click()
  await host.locator('#mic.active').waitFor()
  assert.match(new URL(host.url()).hash, /^#[\w-]{32}$/)
  browser = await chromium.launch({ args: media })
  const guest = await browser.newPage()
  guest.setDefaultTimeout(15_000)
  guest.on('pageerror', err => errors.push(err.message))
  if (live) {
    await host.waitForSelector('#roomCode:not(.pending)')
    const number = (await host.innerText('#roomCode')).replace(/\s/g, '')
    assert.match(number, /^\d{12}$/)
    await guest.goto(origin.origin)
    await guest.click('#join')
    await guest.fill('#joinLink', number)
  } else await guest.goto(host.url())
  await guest.locator('#enter').click()
  await guest.locator('#mic.active').waitFor()
  await guest.locator('.member:first-child.speaking').waitFor()
  await host.waitForFunction(() => /Ping \d+ ms/.test(document.querySelector('#ping').textContent))
  if (live) console.log('已安装桌面窗口真实注册房间号、访客填号和 Ping 通过')
  await host.locator('#share').click()
  for (const channel of [0, 2]) {
    await guest.waitForFunction(c => {
      const video = document.querySelector('#screen')
      if (video.hidden || video.readyState < 2) return false
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(video, 0, 0, 1, 1)
      return ctx.getImageData(0, 0, 1, 1).data[c] > 180
    }, channel, { polling: 75 })
  }
  await host.locator('#share').click()
  await guest.locator('#screen').waitFor({ state: 'hidden' })
  console.log('桌面端一键开房、默认开麦、向浏览器队友共享和停止通过')
  await guest.locator('#leave').click()
  await host.locator('#leave').click()
  await guest.locator('#enter').click()
  await guest.locator('#mic.active').waitFor()
  await host.locator('#profileButton').click()
  await host.locator('#nickname').fill('桌面队友')
  await host.locator('#editProfile button[type=submit]').click()
  await host.locator('#join').click()
  await host.locator('#joinLink').fill(guest.url())
  await host.locator('#enter').click()
  await host.locator('#mic.active').waitFor()
  await guest.locator('.member.speaking').filter({ hasText: '桌面队友' }).waitFor()
  assert.equal(await guest.locator('.member').count(), 2)
  assert.deepEqual(errors, [])
  console.log('桌面端改名、粘贴邀请加入已有房间及语音通过')
} finally {
  busy.close()
  if (duplicate?.exitCode === null) duplicate.kill()
  await browser?.close()
  if (app.exitCode === null) {
    closeWindow()
    await Promise.race([once(app, 'exit'), delay(8000, null, { ref: false })])
    if (app.exitCode === null) app.kill()
  }
  await desktop?.close().catch(() => {})
  if (dirname(profile) === work && await realpath(profile) === profile) {
    await rm(profile, { recursive: true, maxRetries: 7, retryDelay: 200 })
  }
}
assert.equal(app.exitCode, 0, '桌面窗口未正常退出')
const released = await listen(roomPort)
released.close()
console.log('退出后本机端口已释放')
