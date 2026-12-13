import test from 'node:test'
import assert from 'node:assert/strict'
import { openTunnel } from '../tunnel.mjs'

test('开通期间退房立即结束等待，不触发掉线通知', async t => {
  const previous = process.env.CLOUDFLARED
  // 用本机 Node 代替外网隧道，在子进程启动后同步取消。
  process.env.CLOUDFLARED = process.execPath
  t.after(() => {
    if (previous === undefined) delete process.env.CLOUDFLARED
    else process.env.CLOUDFLARED = previous
  })
  const lost = t.mock.fn()
  const tunnel = openTunnel(0, lost)
  tunnel.close()
  tunnel.close()
  const status = await Promise.race([
    tunnel.ready.then(() => 'open', () => 'cancelled'),
    new Promise(resolve => setImmediate(() => resolve('pending')))
  ])
  assert.equal(status, 'cancelled')
  assert.equal(lost.mock.callCount(), 0)
})
