// 可选的真实联网验收，npm test 不运行。只使用本轮的临时房间号和虚拟媒体。
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, mkdir, realpath } from 'node:fs/promises'
import { resolve, join, dirname } from 'node:path'
import { installDisplay, video } from './display.mjs'

const work = resolve('_work')
await mkdir(work, { recursive: true })
const profile = await mkdtemp(join(work, 'number-'))
const app = process.argv[2] ? resolve(process.argv[2], 'app') : process.cwd()
const guestApp = process.argv[3] ? resolve(process.argv[3], 'app') : app
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'] })
let server, guestServer
async function start(dir = app) {
  const binary = dir === process.cwd() ? process.execPath : join(dir, 'bin/node.exe')
  server = spawn(binary, ['server.mjs', '--desktop', '--no-hotkeys'], {
    cwd: dir, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
    env: { ...process.env, PORT: '0', GUEST_PORT: '0', PUBLIC_URL: '', SQUADCAST_DATA: profile, SQUADCAST_NUMBERS: '1' }
  })
  const [data] = await once(server.stdout, 'data')
  return data.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0]
}
async function stop(service = server) {
  if (service?.exitCode === null) {
    const ended = once(service, 'exit')
    service.stdin.end('exit\n')
    await ended
  }
}
const errors = []
async function open(url, width) {
  const page = await browser.newPage({ viewport: { width, height: 720 } })
  page.setDefaultTimeout(26000)
  page.on('pageerror', e => { errors.push(e.message); console.error(e.message) })
  await page.addInitScript(installDisplay)
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { async writeText(text) { window.copied = text } } })
  })
  await page.goto(url)
  return page
}
async function hostRoom(url) {
  const host = await open(url, 1084)
  await host.click('#enter')
  await host.waitForSelector('#roomCode:not(.pending)')
  assert.equal(await host.locator('#roomCode').isVisible(), true)
  await host.click('#roomCode')
  const number = await host.evaluate(() => window.copied)
  assert.match(number, /^\d{12}$/)
  await host.click('#invite')
  assert.equal(await host.evaluate(() => window.copied), 'https://evenstar-tools.github.io/squadcast/#' + number)
  assert.equal(await host.locator('#tunnelError').isVisible(), false)
  return { host, number }
}
try {
  // 两份客户端各自提供本机资源，房主重启时不能同时关掉访客的语音模块服务。
  const guestOrigin = process.argv[3] ? await start(guestApp) : process.env.GUEST_SITE || await start()
  guestServer = server
  let url = await start()
  const { host, number } = await hostRoom(url)
  console.log('固定号已注册，房间号和固定链接复制通过')
  const guest = await open(guestOrigin, 390)
  if (await guest.locator('#join').isVisible()) await guest.click('#join')
  await guest.fill('#joinLink', number)
  await guest.check('#rememberInvite')
  await guest.click('#enter')
  await guest.waitForSelector('#mic.active, #error:not([hidden])')
  if (await guest.isVisible('#error')) throw new Error(await guest.innerText('#error'))
  await Promise.all([host, guest].map(async p => {
    await p.waitForFunction(() => document.querySelectorAll('.member').length === 2 &&
      /Ping \d+ ms/.test(document.getElementById('ping').textContent))
    await p.locator('.member:not(:has(.micShortcut)).speaking').waitFor()
    assert.equal(await p.evaluate(() => document.body.scrollWidth > innerWidth), false)
  }))
  console.log('房间号加入、双向通话、双方 Ping 通过')
  for (const [sender, viewer] of [[host, guest], [guest, host]]) {
    await sender.click('#share')
    await video(viewer)
    await sender.click('#share')
    await viewer.waitForFunction(() => !document.querySelector('#screen').srcObject && !document.querySelector('#share').disabled)
  }
  console.log('房主与访客轮流共享动态画面通过')
  await host.click('#settings')
  await host.click('[data-tab="roomPage"]')
  await host.click('#lock')
  await host.keyboard.press('Escape')
  await guest.waitForFunction(() => document.getElementById('status').textContent === '已锁房')
  await guest.click('#leave')
  await host.waitForFunction(() => document.querySelectorAll('.member').length === 1)
  await guest.click('#recent')
  await guest.locator('#roomList button').first().click()
  await guest.waitForSelector('#error:not([hidden])')
  assert.match(await guest.innerText('#error'), /锁/)
  console.log('锁房拒绝通过')
  await host.click('#leave')
  await host.close()
  await stop()
  url = await start()
  const next = await hostRoom(url)
  assert.equal(number, next.number)
  await guest.click('#recent')
  await guest.locator('#roomList button').first().click()
  await guest.waitForSelector('#mic.active, #error:not([hidden])')
  if (await guest.isVisible('#error')) throw new Error('重进失败 ' + await guest.innerText('#error'))
  await guest.click('#leave')
  await next.host.waitForFunction(() => document.querySelectorAll('.member').length === 1)
  await next.host.click('#settings')
  await next.host.click('[data-tab="roomPage"]')
  next.host.once('dialog', dialog => dialog.accept())
  await next.host.click('#resetCode')
  await next.host.waitForFunction(old => document.getElementById('roomCode').innerText.replace(/\s/g, '') !== old, number)
  await next.host.keyboard.press('Escape')
  await next.host.click('#leave')
  assert.deepEqual(errors, [])
  console.log('重启号码保持、从历史重新加入、主动换号通过')
} finally {
  await browser.close()
  await stop()
  if (guestServer) await stop(guestServer)
  if (dirname(profile) === work && await realpath(profile) === profile) await rm(profile, { recursive: true })
}
