import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { installDisplay, video } from './display.mjs'

const base = process.env.BASE_URL || 'http://127.0.0.1:4173'
const errors = []
const browser = await chromium.launch({
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
})

// 只替换系统选屏。传输、编解码、麦克风开关和远端播放均走产品实际逻辑。
function observeRoom() {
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
  // 不关闭网页和媒体链路，仅断开信令。只保留断线前后比对需要的字段。
  const Socket = window.WebSocket
  window.WebSocket = class extends Socket {
    constructor(...args) {
      super(...args)
      window.signalRef = new WeakRef(this)
      this.addEventListener('message', e => {
        const message = JSON.parse(e.data)
        if (message.type === 'ready') window.session = { id: message.id, resumed: message.resumed }
        if (message.type === 'roster') window.lockedRoom = message.locked
      })
    }
  }
  // 只记录提示音主音，忽略泛音和模拟游戏声。
  window.bells = []
  const start = OscillatorNode.prototype.start
  OscillatorNode.prototype.start = function (...args) {
    if (this.frequency.value < 1000) window.bells.push(this.frequency.value)
    return start.apply(this, args)
  }
}

const joined = [880, 659.25], micOff = [784, 523.25], micOn = [523.25, 784]
async function checkBells(page, ...expected) {
  assert.deepEqual(await page.evaluate(() => window.bells.splice(0)), expected.flat())
}

async function enter(name, url, roomName) {
  const page = await browser.newPage()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', error => errors.push(name + ' ' + error.message))
  await page.addInitScript(observeRoom)
  await page.addInitScript(installDisplay)
  await page.goto(url)
  await page.locator('#profileButton').click()
  await page.locator('#nickname').fill(name)
  if (roomName) await page.locator('#roomName').fill(roomName)
  await page.locator('#editProfile button[type=submit]').click()
  await page.locator('#enter').click()
  await page.locator('#leave').waitFor()
  return page
}

async function watch(page, mode) {
  await page.locator('#settings').click()
  await page.locator('[data-tab="videoPage"]').click()
  await page.locator('#watchMode').selectOption(mode)
  await page.keyboard.press('Escape')
}

async function members(count, ...pages) {
  await Promise.all(pages.map(page => page.waitForFunction(
    n => document.querySelectorAll('.member').length === n, count,
  )))
}

async function resume(page) {
  const id = await page.evaluate(() => {
    window.signalRef.deref().close()
    const id = window.session.id
    window.session = null
    return id
  })
  await page.waitForFunction(id => window.session?.resumed && window.session.id === id, id)
}

async function viewers(host, count) {
  // 发送端也必须摘掉该观众的视频和游戏声，单纯隐藏播放器仍会消耗上行带宽。
  await host.waitForFunction(expected => {
    const peers = window.peerRefs.map(ref => ref.deref()).filter(pc => pc?.connectionState === 'connected')
    const tracks = peers.map(pc => pc.getSenders().map(s => s.track).filter(t => t?.readyState === 'live'))
    return peers.length === 2 &&
      tracks.filter(ts => ts.some(t => t.kind === 'video')).length === expected &&
      tracks.every(ts => ts.filter(t => t.kind === 'audio').length === (ts.some(t => t.kind === 'video') ? 2 : 1))
  }, count)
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

// 让同一个桌面入口先遇到域名尚未生效，再收到正常房间数据。全程不创建外网隧道。
async function invitationFlow() {
  const page = await browser.newPage({ viewport: { width: 740, height: 500 } })
  page.setDefaultTimeout(7000)
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(observeRoom)
  await page.addInitScript(installDisplay)
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(text) {
        if (window.blockCopy) throw new Error('用户未授权')
        window.copied = text
      }
    } })
  })
  let tries = 0, connection
  const origin = 'https://room.example.org'
  const key = 'a'.repeat(32)
  const invite = origin + '/#' + key
  await page.routeWebSocket('**/guest', route => {
    route.onMessage(raw => {
      const msg = JSON.parse(raw)
      if (msg.type !== 'join') return
      assert.equal(msg.key, key)
      assert.equal(msg.origin, origin)
      assert.ok(!msg.owner && !msg.hotkey)
      if (!tries++) return route.close({ code: 1011 })
      connection = route
      const me = { id: 'testguest123', name: msg.name, host: false, watch: 'auto' }
      route.send(JSON.stringify({ type: 'ready', key, id: me.id, roomName: '游戏小队', iceServers: [], maxMembers: 6 }))
      route.send(JSON.stringify({ type: 'roster', publicOrigin: origin, members: [me] }))
    })
  })
  await page.goto(base)
  await page.locator('#join').click()
  await page.locator('#joinLink').fill('地址不完整')
  await page.locator('#enter').click()
  await page.locator('#error').waitFor()
  await page.locator('#joinLink').fill(invite)
  await page.locator('#rememberInvite').check()
  await page.locator('#enter').click()
  await page.locator('#mic.active').waitFor()
  assert.equal(tries, 2)
  assert.equal(await page.locator('#controls > button:visible').count(), 4)
  await page.locator('#invite').click()
  await page.waitForFunction(link => window.copied === link, invite)
  await page.evaluate(() => { window.blockCopy = true })
  await page.locator('#invite').click()
  await page.locator('#address').waitFor()
  assert.equal(await page.locator('#address').inputValue(), invite)
  await page.keyboard.press('Escape')
  await page.locator('#leave').click()
  await page.locator('#recent').click()
  await page.locator('#roomList button').first().click()
  await page.locator('#mic.active').waitFor()
  assert.equal(tries, 3)
  // 0.1.x 的桥接应答没有 resume，掉线后必须释放采集，不得自动以新身份开麦。
  await page.locator('#share').click()
  await page.waitForFunction(() => window.lastDisplay?.deref()?.readyState === 'live')
  await connection.close({ code: 1011 })
  await page.locator('#error').waitFor()
  assert.match(await page.innerText('#error'), /旧版房主/)
  assert.equal(await page.inputValue('#joinLink'), invite)
  // 断线也可能发生在 applyConstraints 尚未完成时，等待异步清理结束。
  await page.waitForFunction(() => window.lastDisplay.deref()?.readyState !== 'live')
  assert.equal(await page.evaluate(() => window.activeMeters), 0)
  await page.click('#enter')
  await page.locator('#mic.active').waitFor()
  assert.equal(tries, 4)
  await page.close()
  console.log('粘贴邀请、首次连接重试、复制、邀请记忆和旧版断线后重新加入通过')
}

try {
  await invitationFlow()
  const host = await enter('房主', base, '一起开黑')
  const invite = host.url()
  assert.notEqual(invite, new URL(base).href, '开房后未生成邀请地址')
  const guest = await enter('队友甲', invite)
  await members(2, host, guest)
  await Promise.all([voice(host, true), voice(guest, true)])
  await host.locator('.member.speaking').filter({ hasText: '队友甲' }).waitFor()
  await checkBells(host, joined, joined)
  await checkBells(guest, joined)
  console.log('房主和队友进房默认双向通话通过')
  await host.locator('#share').click()
  await video(guest)
  console.log('一对一画面通过')

  await host.locator('#mic').click()
  await Promise.all([voice(host, true), voice(guest, false)])
  assert.equal(await host.evaluate(() => activeMeters), 0, '关麦后音量检测器未释放')
  await checkBells(host, micOff)
  await checkBells(guest)
  await host.keyboard.press('m')
  await voice(guest, true)
  await checkBells(host, micOn)
  await guest.keyboard.press('m')
  await voice(host, false)
  await guest.locator('#mic').click()
  await voice(host, true)
  await checkBells(guest, micOff, micOn)
  console.log('按钮和 M 键开关麦、本人提示音通过')

  await guest.click('#settings')
  await guest.click('[data-tab="keyPage"]')
  await guest.check('#ptt')
  await guest.keyboard.press('Escape')
  await guest.keyboard.down('v')
  await guest.keyboard.down('v')
  await guest.keyboard.up('v')
  await guest.click('#settings')
  await guest.click('[data-tab="keyPage"]')
  await guest.uncheck('#ptt')
  await guest.keyboard.press('Escape')
  await checkBells(guest, micOff, micOn, micOff, micOn)

  const late = await enter('队友乙', invite)
  await members(3, host, guest, late)
  await Promise.all([video(guest), video(late), voice(late, true)])
  await late.locator('#mic.active').waitFor()
  for (const page of [host, guest, late]) await checkBells(page, joined)
  console.log('自己入房及队友加入提示音通过')
  console.log('中途加入及一对多画面、语音通过')

  await host.locator('#share').click()
  await Promise.all([guest, late].map(page => page.waitForFunction(() => {
    const video = document.querySelector('#screen')
    return !video?.offsetWidth || !video.srcObject
  })))
  await host.locator('#share').click()
  await Promise.all([video(guest), video(late)])
  await viewers(host, 2)
  await guest.locator('#network').click()
  await guest.locator('#networkBox').waitFor()
  await guest.waitForFunction(() => /\d\s*(ms|[km]bps|毫秒)/i.test(document.querySelector('#networkStats').innerText))
  await guest.keyboard.press('Escape')
  await guest.keyboard.press('d')
  await guest.locator('#mic').click()
  await guest.keyboard.press('d')
  await late.locator('#mic').click()
  await watch(late, 'voice')
  await viewers(host, 1)
  await Promise.all([video(guest), voice(late, true)])
  // 两位队友已关麦，房主关麦后只有观看者能听到游戏声。
  await host.locator('#mic').click()
  await voice(late, false)
  await voice(guest, true)
  await host.locator('#mic').click()
  await voice(late, true)
  await watch(late, 'auto')
  await viewers(host, 2)
  await video(late)
  console.log('网络诊断、仅语音停发画面和游戏声、恢复观看通过')

  await host.locator('#settings').click()
  await host.locator('[data-tab="roomPage"]').click()
  await host.locator('#lock').click()
  await host.keyboard.press('Escape')
  await guest.waitForFunction(() => window.lockedRoom)
  await resume(guest)
  await members(3, host, guest, late)
  assert.equal(await guest.locator('#mic.active').count(), 0, '重连后自动开麦')
  await Promise.all([voice(host, false), voice(guest, true), video(guest)])
  await resume(host)
  await members(3, host, guest, late)
  await Promise.all([video(guest), video(late), viewers(host, 2)])
  assert.equal(await host.evaluate(() => window.captures), 2, '房主重连后重复选屏')
  // 静音收听时不响，恢复收听和重连均不补播。
  await checkBells(guest)
  await checkBells(host, micOff, micOn)
  await checkBells(late, micOff)
  console.log('锁房保留身份和关麦状态、信令恢复无需重选屏通过')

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
  assert.equal(await guest.locator('#recent').isVisible(), false, '未选择保存的邀请不可记住')
  const history = await host.evaluate(() => JSON.parse(localStorage.getItem('squadcast.rooms.v1')))
  assert.equal(history[0].name, '一起开黑')
  assert.ok(!history[0].key && !history[0].owner && !history[0].resume)
  await host.locator('#recent').click()
  await host.getByRole('button', { name: '重新开房' }).click()
  await host.locator('#mic.active').waitFor()
  assert.notEqual(host.url(), invite)
  await guest.goto(host.url())
  await guest.locator('#rememberInvite').check()
  await guest.locator('#enter').click()
  await guest.locator('#mic.active').waitFor()
  await watch(guest, 'voice')
  await guest.locator('#settings').click()
  await guest.waitForFunction(() => document.querySelector('#device').options.length > 1)
  const [device] = await guest.locator('#device').selectOption({ index: 1 })
  await guest.waitForFunction(id => localStorage.getItem('inputDevice') === id, device)
  const deviceName = await guest.locator('#device option:checked').innerText()
  const [output] = await guest.locator('#output').selectOption({ index: 1 })
  await guest.waitForFunction(id => localStorage.getItem('outputDevice') === id, output)
  const outputName = await guest.locator('#output option:checked').innerText()
  await guest.locator('#gain').fill('125')
  await guest.locator('#threshold').fill('20')
  await guest.locator('#monitor').click()
  assert.equal(await guest.locator('#monitor').getAttribute('aria-pressed'), 'true')
  await guest.locator('[data-tab="keyPage"]').click()
  assert.equal(await guest.locator('#monitor').getAttribute('aria-pressed'), 'false')
  await guest.locator('[data-bind="mic"]').click()
  await guest.keyboard.press('d')
  assert.match(await guest.locator('#bindHint').textContent(), /其他操作/)
  await guest.locator('[data-bind="mic"]').click()
  await guest.keyboard.press('j')
  await guest.keyboard.press('Escape')
  await guest.keyboard.press('j')
  await guest.locator('#mic.active').waitFor({ state: 'hidden' })
  await voice(host, false)
  await checkBells(guest, joined, micOff)
  await guest.click('#settings')
  assert.equal(await guest.isChecked('#micChime'), true)
  await guest.uncheck('#micChime')
  await guest.keyboard.press('Escape')
  await guest.locator('#leave').click()
  await members(1, host)
  await guest.reload()
  await guest.locator('#recent').click()
  await guest.locator('#roomList button').first().click()
  await guest.locator('#mic.active').waitFor()
  await voice(host, true)
  assert.equal(await guest.locator('#watchMode').inputValue(), 'voice')
  await guest.locator('#settings').click()
  await guest.waitForFunction(([input, output]) => {
    const selected = id => document.querySelector(id).selectedOptions[0]?.textContent
    const players = [...document.querySelectorAll('audio')]
    return selected('#device') === input && selected('#output') === output && players.length &&
      players.every(el => el.sinkId === document.querySelector('#output').value)
  }, [deviceName, outputName])
  assert.equal(await guest.locator('#gain').inputValue(), '125')
  assert.equal(await guest.locator('#threshold').inputValue(), '20')
  assert.equal(await guest.isChecked('#micChime'), false)
  assert.equal(await guest.isChecked('#chime'), true)
  await guest.keyboard.press('Escape')
  await guest.keyboard.press('m')
  assert.equal(await guest.locator('#mic.active').count(), 1, '旧按键应失效')
  await guest.keyboard.press('j')
  await guest.locator('#mic.active').waitFor({ state: 'hidden' })
  await guest.keyboard.press('j')
  await guest.locator('#mic.active').waitFor()
  await checkBells(guest, joined)
  console.log('关闭开关麦提示音后重进仍生效，进房提示音独立通过')
  await host.locator('#leave').click()
  await guest.locator('#error').waitFor()
  assert.equal(await guest.locator('#recent').isVisible(), false, '失效邀请须清除')
  console.log('房间记忆、邀请过期、设备与增益恢复、试听和自定义按键通过')
  assert.deepEqual(errors, [])
  console.log('停止、重新共享和逐人退房通过')
} finally {
  await browser.close()
}
