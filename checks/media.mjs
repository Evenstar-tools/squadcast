import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const base = process.env.BASE_URL || 'http://127.0.0.1:4173'
const errors = []
const browser = await chromium.launch({
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
})

// 只替换系统选屏。传输、编解码、麦克风开关和远端播放均走产品实际逻辑。
function installDisplay() {
  window.activeMeters = 0
  const createSource = AudioContext.prototype.createMediaStreamSource
  AudioContext.prototype.createMediaStreamSource = function (stream) {
    const node = createSource.call(this, stream)
    if (this !== window.testContext) {
      const disconnect = node.disconnect.bind(node)
      window.activeMeters++
      node.disconnect = (...args) => { window.activeMeters--; return disconnect(...args) }
    }
    return node
  }
  // 回收测试只保存弱引用，避免测试代码延长连接的生命周期。
  window.peerRefs = []
  const Peer = window.RTCPeerConnection
  window.RTCPeerConnection = class extends Peer {
    constructor(...args) {
      super(...args)
      window.peerRefs.push(new WeakRef(this))
    }
  }
  // 记录浏览器实际排程的两个主音，检查进房只响一次。
  window.bells = []
  const start = OscillatorNode.prototype.start
  OscillatorNode.prototype.start = function (...args) {
    if (this.frequency.value < 1000) window.bells.push(this.frequency.value)
    return start.apply(this, args)
  }
  navigator.mediaDevices.getDisplayMedia = async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 1280
    canvas.height = 720
    const ctx = canvas.getContext('2d')
    const stream = canvas.captureStream(30)
    const track = stream.getVideoTracks()[0]
    let frame = 0
    const timer = setInterval(() => {
      if (track.readyState === 'ended') return clearInterval(timer)
      ctx.fillStyle = frame++ % 12 < 6 ? 'red' : 'blue'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }, 40)
    return stream
  }
}

async function enter(name, url) {
  const page = await browser.newPage()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', error => errors.push(name + ' ' + error.message))
  await page.addInitScript(installDisplay)
  await page.goto(url)
  await page.locator('#nickname').fill(name)
  await page.locator('#enter').click()
  await page.locator('#leave').waitFor()
  return page
}

async function members(count, ...pages) {
  await Promise.all(pages.map(page => page.waitForFunction(
    n => document.querySelectorAll('.member').length === n, count,
  )))
}

async function video(page) {
  // 只有动态画面还不够，默认档位曾在本机直连被降到 320 × 180。
  await page.waitForFunction(() => document.querySelector('#screen')?.videoWidth >= 1280)
  // 连续看到两种测试色才算通过，避免把收到空轨或冻帧当作正在播放。
  for (const channel of [0, 2]) {
    await page.waitForFunction(c => {
      const video = document.querySelector('#screen')
      if (!video?.offsetWidth || video.readyState < 2 || video.paused) return false
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(video, 0, 0, 1, 1)
      return ctx.getImageData(0, 0, 1, 1).data[c] > 180
    }, channel, { polling: 60 })
  }
}

async function voice(page, audible) {
  // Chromium 虚拟麦克风每半秒产生一次信号，静音需跨过多个周期。
  await page.waitForFunction(wanted => {
    const ctx = window.testContext ??= new AudioContext()
    const meters = window.testMeters ??= new WeakMap()
    for (const el of document.querySelectorAll('audio')) {
      const stream = el.srcObject
      if (!stream?.getAudioTracks().length || el.muted || el.paused || !el.volume) continue
      if (!meters.has(stream)) {
        const meter = ctx.createAnalyser()
        meter.fftSize = 8192
        ctx.createMediaStreamSource(stream).connect(meter)
        meters.set(stream, meter)
      }
      const samples = new Float32Array(8192)
      meters.get(stream).getFloatTimeDomainData(samples)
      if (samples.some(x => Math.abs(x) > 0.015)) {
        window.silenceSince = null
        return wanted
      }
    }
    window.silenceSince ??= performance.now()
    return !wanted && performance.now() - window.silenceSince > 1600
  }, audible, { polling: 60 })
}

try {
  const host = await enter('房主', base)
  const invite = host.url()
  assert.notEqual(invite, new URL(base).href, '开房后未生成邀请地址')
  const guest = await enter('队友甲', invite)
  await members(2, host, guest)
  await Promise.all([voice(host, true), voice(guest, true)])
  await host.locator('.member.speaking').filter({ hasText: '队友甲' }).waitFor()
  console.log('房主和队友进房默认双向通话通过')
  await host.locator('#share').click()
  await video(guest)
  console.log('一对一画面通过')

  await host.locator('#mic').click()
  await Promise.all([voice(host, true), voice(guest, false)])
  assert.equal(await host.evaluate(() => activeMeters), 0, '关麦后音量检测器未释放')
  await host.keyboard.press('m')
  await voice(guest, true)
  await guest.keyboard.press('m')
  await voice(host, false)
  await guest.locator('#mic').click()
  await voice(host, true)
  console.log('按钮及 M 键关麦、恢复通过')

  const late = await enter('队友乙', invite)
  await members(3, host, guest, late)
  await Promise.all([video(guest), video(late), voice(late, true)])
  await late.locator('#mic.active').waitFor()
  for (const [page, count] of [[host, 3], [guest, 2], [late, 1]]) {
    assert.deepEqual(await page.evaluate(() => window.bells), Array(count).fill([880, 659.25]).flat())
  }
  console.log('自己入房及队友加入提示音通过')
  console.log('中途加入及一对多画面、语音通过')

  await host.locator('#share').click()
  await Promise.all([guest, late].map(page => page.waitForFunction(() => {
    const video = document.querySelector('#screen')
    return !video?.offsetWidth || !video.srcObject
  })))
  await host.locator('#share').click()
  await Promise.all([video(guest), video(late)])
  await late.locator('#leave').click()
  await members(2, host, guest)
  await video(guest)
  await guest.locator('#leave').click()
  await members(1, host)
  const cdp = await host.context().newCDPSession(host)
  try {
    await host.waitForFunction(() => document.querySelectorAll('audio').length === 0)
    for (let i = 0; i < 10; i++) {
      await cdp.send('HeapProfiler.collectGarbage')
      if (await host.evaluate(() => peerRefs.every(ref => !ref.deref()))) break
      await new Promise(resolve => setTimeout(resolve, 150))
    }
    assert.equal(await host.evaluate(() => peerRefs.filter(ref => ref.deref()).length), 0, '队友退出后房主仍持有旧连接')
  } finally {
    await cdp.detach()
  }
  await host.locator('#leave').click()
  await host.locator('#leave').waitFor({ state: 'hidden' })
  assert.deepEqual(errors, [])
  console.log('停止、重新共享和逐人退房通过')
} finally {
  await browser.close()
}
