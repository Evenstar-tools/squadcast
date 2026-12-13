import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once, on } from 'node:events'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { WebSocket } from 'ws'

// 使用两个独立回环端口走真实房主和访客入口。仅推进子进程的超时计时器。
async function start(t) {
  const clock = `
    import { mock } from 'node:test'
    mock.timers.enable({ apis: ['setTimeout'] })
    process.on('message', ms => {
      mock.timers.tick(ms)
      process.send('tick')
    })
  `
  const publicUrl = 'https://room.invalid'
  const server = fork(new URL('../server.mjs', import.meta.url), ['--no-hotkeys'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
    execArgv: ['--import=data:text/javascript,' + encodeURIComponent(clock)],
    env: { ...process.env, PORT: '0', GUEST_PORT: '0', PUBLIC_URL: publicUrl, ICE_SERVERS: '[]' }
  })
  const sockets = new Set()
  t.after(() => {
    for (const socket of sockets) socket.terminate()
    server.kill()
  })
  let local, guest
  for await (const line of createInterface({ input: server.stdout })) {
    if (line.startsWith('同频 SquadCast')) local = line.split(' ').at(-1)
    if (line.startsWith('HTTPS ')) {
      guest = 'http://127.0.0.1:' + line.split(' ').at(-1)
      break
    }
  }
  assert.ok(local && guest)
  async function join(fields = {}, host = false) {
    const address = (host ? local : guest).replace('http:', 'ws:') + '/room'
    const socket = new WebSocket(address, { origin: host ? local : publicUrl })
    sockets.add(socket)
    const messages = on(socket, 'message', { close: ['close'] })
    const closed = once(socket, 'close').then(([code]) => code)
    const send = packet => socket.send(JSON.stringify(packet))
    await once(socket, 'open')
    send({ type: 'join', name: host ? '房主' : '队友', ...fields })
    return {
      closed, send, disconnect: () => socket.terminate(),
      async next(type) {
        const { value } = await messages.next()
        assert.ok(value, '收到 ' + type + ' 之前连接已关闭')
        const packet = JSON.parse(value[0])
        assert.equal(packet.type, type)
        return packet
      }
    }
  }
  async function tick(ms) {
    const done = once(server, 'message')
    server.send(ms)
    await done
  }
  return { join, tick }
}

test('锁房重连保留原分享者，凭证仅供本人恢复，重连不重复响铃', { timeout: 10_000 }, async t => {
  const { join, tick } = await start(t)
  const host = await join({ roomName: '  今晚\n开黑   ' }, true)
  const { key, resume: hostToken, owner, roomName, native } = await host.next('ready')
  assert.equal(roomName, '今晚 开黑')
  assert.equal(native, false, '隔离测试不注册本机助手')
  await host.next('roster')
  await host.next('joined')
  const guest = await join({ key, watch: 'low', reconnecting: true, roomName: '修改房名' })
  const { id, resume, resumed, roomName: actual, native: guestNative } = await guest.next('ready')
  assert.equal(actual, roomName)
  assert.equal(guestNative, false)
  assert.ok(resume && hostToken && resume !== hostToken)
  assert.equal(resumed, false)
  const initial = await host.next('roster')
  assert.equal(initial.members[1].watch, 'low')
  assert.ok(initial.members.every(m => !('resume' in m || 'owner' in m)))
  await host.next('joined')
  host.send({ type: 'lock', on: true })
  assert.equal((await host.next('roster')).locked, true)
  guest.send({ type: 'watch', mode: 'voice' })
  assert.equal((await host.next('roster')).members[1].watch, 'voice')
  guest.send({ type: 'share', on: true, sound: true })
  assert.equal((await host.next('roster')).sharer, id)
  guest.disconnect()
  const dropped = await host.next('roster')
  assert.equal(dropped.members[1].offline, true)
  assert.equal(dropped.sharer, id)
  await tick(29_999)
  assert.equal(await (await join({ key, reconnecting: true })).closed, 4002)
  assert.equal(await (await join({ key, resume: 'wrong' })).closed, 4005)
  assert.equal(await (await join({ key, owner, resume: hostToken })).closed, 4005)
  const back = await join({ key, resume })
  const ready = await back.next('ready')
  assert.equal(ready.resumed, true)
  assert.equal(ready.roomName, roomName)
  assert.equal(ready.id, id)
  const restored = await host.next('roster')
  assert.equal(restored.sharer, id)
  assert.equal(restored.members[1].offline, false)
  assert.equal(restored.members[1].sound, true)
  assert.equal(restored.members[1].watch, 'voice')
  await tick(1)
  const takeover = await join({ key, resume: ready.resume, watch: 'smooth' })
  const latest = await takeover.next('ready')
  assert.equal(await back.closed, 4004)
  assert.equal((await host.next('roster')).members[1].watch, 'smooth')
  takeover.send({ type: 'leave' })
  const final = await host.next('roster')
  assert.equal(final.members.length, 1)
  assert.equal(final.sharer, null)
  assert.equal(await (await join({ key, resume: latest.resume })).closed, 4005)
  host.send({ type: 'leave' })
  await host.closed
  assert.equal(await (await join({ key })).closed, 4001)
})

test('房主恢复后旧计时器不关房，队友超时释放席位，房主超时清房', { timeout: 10_000 }, async t => {
  const { join, tick } = await start(t)
  const host = await join({}, true)
  const { key, id, owner, resume, roomName } = await host.next('ready')
  assert.equal(roomName, '游戏小队')
  const guest = await join({ key })
  const guestToken = (await guest.next('ready')).resume
  await guest.next('roster')
  await guest.next('joined')
  host.disconnect()
  assert.equal((await guest.next('roster')).members[0].offline, true)
  const back = await join({ key, owner, resume }, true)
  assert.equal((await back.next('ready')).id, id)
  await back.next('roster')
  assert.equal((await guest.next('roster')).members[0].offline, false)
  guest.disconnect()
  assert.equal((await back.next('roster')).members.length, 2)
  await tick(30_000)
  assert.equal((await back.next('roster')).members.length, 1)
  assert.equal(await (await join({ key, resume: guestToken })).closed, 4005)
  const fresh = await join({ key })
  await fresh.next('ready')
  await fresh.next('roster')
  await fresh.next('joined')
  back.disconnect()
  assert.equal((await fresh.next('roster')).members[0].offline, true)
  await tick(30_000)
  assert.equal(await fresh.closed, 4001)
  assert.equal(await (await join({ key, owner, resume }, true)).closed, 4005)
})
