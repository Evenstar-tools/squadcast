import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import test from 'node:test'
import { chromium } from 'playwright'

test('虚拟输入经过高通、噪声门和增益处理，关麦立即静音并独立回收输出', { timeout: 20000 }, async t => {
  const script = readFileSync(new URL('../public/voice.js', import.meta.url))
  const server = createServer((req, res) => {
    const js = req.url === '/voice.js'
    res.setHeader('Content-Security-Policy', "default-src 'self'")
    res.setHeader('Content-Type', js ? 'text/javascript' : 'text/html')
    res.end(js ? script : '<!doctype html>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.goto('http://127.0.0.1:' + server.address().port)
  const result = await page.evaluate(async () => {
    const { prepareVoice, createVoice } = await import('/voice.js')
    const ctx = new AudioContext()
    await ctx.resume()
    await Promise.all([prepareVoice(ctx), prepareVoice(ctx)])
    const osc = ctx.createOscillator()
    const input = ctx.createGain()
    const raw = ctx.createMediaStreamDestination()
    osc.frequency.value = 750
    osc.connect(input).connect(raw)
    input.gain.value = 0.08
    osc.start()
    const voice = createVoice(ctx, raw.stream)
    const meter = ctx.createAnalyser()
    ctx.createMediaStreamSource(new MediaStream([voice.track])).connect(meter)
    const data = new Float32Array(meter.fftSize)
    async function peak() {
      // 取多次波峰，避免把音频线程暂时没有产出当成静音。
      const end = ctx.currentTime + 0.35
      let max = 0
      while (ctx.currentTime < end) {
        await new Promise(resolve => setTimeout(resolve, 25))
        if (ctx.currentTime < end - 0.12) continue
        meter.getFloatTimeDomainData(data)
        for (const v of data) max = Math.max(max, Math.abs(v))
      }
      return max
    }
    const normal = await peak()
    voice.update({ threshold: 90 })
    const gated = await peak()
    const beforeGate = voice.level()
    voice.update({ threshold: 0, gain: 200 })
    const amplified = await peak()
    osc.frequency.value = 20
    const rumble = await peak()
    osc.frequency.value = 750
    input.gain.value = 0.95
    const limited = await peak()
    voice.setEnabled(false)
    const muted = !voice.track.enabled && voice.level() === 0 && await peak() < 0.001
    voice.setEnabled(true)
    const restored = await peak()
    voice.close()
    voice.close()
    const released = voice.track.readyState === 'ended' && voice.level() === 0 &&
      raw.stream.getAudioTracks()[0].readyState === 'live' && ctx.state === 'running'
    osc.stop()
    raw.stream.getAudioTracks()[0].stop()
    await ctx.close()
    return { normal, gated, beforeGate, amplified, rumble, limited, muted, restored, released }
  })
  const detail = JSON.stringify(result)
  assert.ok(result.normal > 0.04 && result.normal < 0.12, detail)
  assert.ok(result.gated < 0.001 && result.beforeGate > 0.02, detail)
  assert.ok(result.amplified > result.normal * 1.8, detail)
  assert.ok(result.rumble < result.normal / 3, detail)
  assert.ok(result.limited > 0.25 && result.limited < 1, detail)
  assert.ok(result.muted && result.restored > 0.25 && result.released, detail)
})
