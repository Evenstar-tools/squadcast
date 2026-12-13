import test from 'node:test'
import assert from 'node:assert/strict'
import { openTunnel } from '../tunnel.mjs'
import childProcess from 'node:child_process'
import dns from 'node:dns/promises'
import { EventEmitter } from 'node:events'

test('新邀请等待临时域名生效，服务限流时直接说明原因', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let current
  t.mock.method(childProcess, 'spawn', () => {
    current = new EventEmitter()
    current.stdout = new EventEmitter()
    current.stderr = new EventEmitter()
    current.kill = t.mock.fn()
    return current
  })
  let calls = 0
  t.mock.method(dns, 'resolve4', async () => {
    if (++calls === 1) throw new Error('ENOTFOUND')
    return ['192.0.2.1']
  })
  const tunnel = openTunnel(0, t.mock.fn())
  const address = 'https://test.' + 'trycloudflare.com'
  current.stderr.emit('data', address + '\nRegistered tunnel connection')
  t.mock.timers.tick(3500)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 1)
  t.mock.timers.tick(2500)
  assert.equal(await tunnel.ready, address)
  assert.equal(calls, 2)
  tunnel.close()
  const denied = openTunnel(0, t.mock.fn())
  current.stderr.emit('data', 'quick tunnel provisioning failed with status 429')
  await assert.rejects(denied.ready, /频繁/)
  assert.equal(current.kill.mock.callCount(), 1)
})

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
