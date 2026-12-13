import test from 'node:test'
import assert from 'node:assert/strict'
import { Link } from '../public/rtc.js'

// 使用可控的 RTCP 计数来验证降档/恢复，不依赖本机网速或外部服务。
function setup(t) {
  const applied = [], sent = []
  const slots = Array.from({ length: 3 }, () => ({
    sender: {
      track: null,
      async replaceTrack(track) { this.track = track },
      getParameters() { return { encodings: [{}] } },
      async setParameters(params) { applied.push(params) }
    }
  }))
  const source = { voice: {}, video: { getSettings: () => ({ width: 1920, height: 1080 }) }, game: {} }
  let time = 0
  const original = globalThis.RTCPeerConnection
  globalThis.RTCPeerConnection = class {
    signalingState = 'stable'
    connectionState = 'connected'
    remoteDescription = {}
    getTransceivers() { return slots }
    close() {}
    async getStats() {
      time += 1000
      const stats = [
        { id: 'out', kind: 'video', type: 'outbound-rtp', bytesSent: time * 100,
          totalEncodeTime: time / 10000, framesEncoded: time / 20, framesPerSecond: 50 },
        { id: 'in', kind: 'video', type: 'inbound-rtp', bytesReceived: time * 50,
          totalDecodeTime: time / 20000, framesDecoded: time / 20, framesPerSecond: 50,
          jitter: 0.012, packetsReceived: time * 0.99, packetsLost: time * 0.01 },
        { id: 'feedback', kind: 'video', type: 'remote-inbound-rtp', fractionLost: this.loss }
      ]
      return new Map(stats.map(s => [s.id, { ...s, timestamp: time }]))
    }
  }
  const link = new Link('peer', false, {
    tracks: () => source, signal: (_, packet) => sent.push(packet), refresh() {},
    quality: () => ({ width: 1280, height: 720, fps: 30, bitrate: 2200000 })
  })
  t.after(() => {
    link.close()
    if (original) globalThis.RTCPeerConnection = original
    else delete globalThis.RTCPeerConnection
  })
  return { link, applied, slots, source, sent }
}

test('独立观看限制分辨率和帧率，仅语音时停止画面与游戏声，恢复使用原音轨', async t => {
  const { link, source, applied, slots } = setup(t)
  await Promise.all([link.sync(), link.sync()])
  await link.sync()
  assert.equal(applied.length, 1)
  assert.equal(applied[0].degradationPreference, 'maintain-resolution')
  assert.deepEqual(applied[0].encodings[0], { maxBitrate: 2200000, maxFramerate: 30, scaleResolutionDownBy: 1.5 })
  const original = { ...source }
  source.video = source.game = null
  await link.sync()
  assert.deepEqual(slots.map(x => x.sender.track), [original.voice, null, null])
  assert.equal((await link.stats()).capKbps, undefined)
  Object.assign(source, original)
  await link.sync()
  assert.equal(slots[1].sender.track, original.video)
  assert.equal(slots[2].sender.track, original.game)
  assert.equal(applied.length, 2)
  source.video.getSettings = () => ({ width: 1280, height: 720 })
  await link.stats()
  assert.equal(applied.at(-1).encodings[0].scaleResolutionDownBy, 1)
})

test('按最近窗口计算码率、抖动和耗时，持续丢包才降档，恢复后不超过原上限', async t => {
  const { link, applied } = setup(t)
  await link.sync()
  assert.equal((await link.stats()).sendKbps, undefined)
  link.pc.loss = 0.08
  const stats = await link.stats()
  assert.equal(stats.sendKbps, 800)
  assert.equal(stats.recvKbps, 400)
  assert.equal(stats.encodeMs, 2)
  assert.equal(stats.decodeMs, 1)
  assert.equal(stats.jitter, 12)
  assert.equal(stats.loss, 8)
  assert.equal(stats.capKbps, 2200)
  assert.equal((await link.stats()).capKbps, 1650)
  assert.equal(applied.at(-1).degradationPreference, 'maintain-framerate')
  link.pc.loss = 0
  for (let i = 0; i < 3; i++) assert.equal((await link.stats()).capKbps, 1650)
  assert.equal((await link.stats()).capKbps, 2200)
  assert.equal((await link.stats()).loss, 1)
  assert.equal(applied.length, 3)
  assert.equal(applied.at(-1).degradationPreference, 'maintain-resolution')
})

test('信令中断时还在等待应答，重连补发一次已有 offer，离房清理定时器和候选', async t => {
  const { link, sent } = setup(t)
  link.caller = true
  link.pc.localDescription = { type: 'offer', sdp: 'existing' }
  link.pc.signalingState = 'have-local-offer'
  await link.receive({ ice: { candidate: 'in-flight' } })
  await Promise.all([link.reconnect(), link.reconnect()])
  assert.deepEqual(sent, [{ sdp: link.pc.localDescription }])
  link.close()
  assert.equal(link.pendingIce.length, 0)
  assert.deepEqual(await link.stats(), {})
})
