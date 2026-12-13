import test from 'node:test'
import assert from 'node:assert/strict'
import { Link } from '../public/rtc.js'

function peer(t) {
  const original = globalThis.RTCPeerConnection
  globalThis.RTCPeerConnection = class {
    connectionState = 'connected'
    report = new Map()
    getTransceivers() { return [] }
    async getStats() { return this.report }
    close() {}
  }
  const link = new Link('peer', false, { refresh() {} })
  t.after(() => {
    link.close()
    if (original) globalThis.RTCPeerConnection = original
    else delete globalThis.RTCPeerConnection
  })
  return link
}

test('Ping 优先采用当前连接的往返时间，保留 0 ms，改用 RTCP 时不重复刷新旧样本', async t => {
  const link = peer(t)
  const stats = link.pc.report
  stats.set('unused', { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.5 })
  stats.set('used', { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0 })
  stats.set('transport', { type: 'transport', selectedCandidatePairId: 'used' })
  assert.equal((await link.stats()).rtt, 0)
  stats.delete('transport')
  stats.get('used').selected = true
  stats.get('used').currentRoundTripTime = .0351
  assert.equal((await link.stats()).rtt, 35)
  stats.get('used').selected = false
  const feedback = { type: 'remote-inbound-rtp', id: 'voice', kind: 'audio', roundTripTime: .083, roundTripTimeMeasurements: 1 }
  stats.set('voice', feedback)
  assert.equal((await link.stats()).rtt, 83)
  link.lastPing.time -= 10_000
  assert.equal((await link.stats()).rtt, undefined)
  stats.set('voice', { ...feedback, roundTripTimeMeasurements: 2 })
  assert.equal((await link.stats()).rtt, 83)
  link.pc.connectionState = 'disconnected'
  link.pc.onconnectionstatechange()
  assert.equal(link.ping, undefined)
})

test('双方都不开麦且浏览器无 RTT 时通过同一连接探测，拒绝过时回复并在离房时清理', async t => {
  const link = peer(t)
  const sent = []
  const channel = { label: 'squadcast-ping', readyState: 'open', send: m => sent.push(m), close: t.mock.fn() }
  link.pc.ondatachannel({ channel })
  link.pc.getStats = async () => { throw new Error('浏览器统计暂不可用') }
  assert.equal((await link.stats()).rtt, undefined)
  delete link.pc.getStats
  await link.stats()
  assert.deepEqual(sent, ['p1', 'p2'])
  channel.onmessage({ data: 'r1' })
  assert.equal(link.ping, undefined)
  channel.onmessage({ data: 'p7' })
  assert.equal(sent[2], 'r7')
  channel.onmessage({ data: 'r2' })
  assert.ok(Number.isFinite(link.ping))
  link.pc.report.set('pair', { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: .04 })
  assert.equal((await link.stats()).rtt, 40)
  assert.equal(sent.length, 3)
  link.close()
  assert.equal(channel.close.mock.callCount(), 1)
  assert.equal(channel.onmessage, null)
  assert.equal(link.ping, undefined)
})
