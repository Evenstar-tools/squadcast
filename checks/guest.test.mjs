import assert from 'node:assert/strict'
import dns from 'node:dns'
import { once, on } from 'node:events'
import http from 'node:http'
import https from 'node:https'
import { test } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import { bridgeGuest } from '../guest.mjs'
import { parseInvitation } from '../public/invitation.js'

const local = 'http://127.0.0.1:4173'
const origin = 'https://room.example.org'
const key = '1234567890_abcd-'.repeat(2)
const id = 'guest_123456'
const resume = 'r'.repeat(32)
const join = { type: 'join', name: '队友', origin, key, watch: 'voice' }
const ready = { type: 'ready', roomName: '游戏小队', key, id, resume, iceServers: [] }

test('邀请仅接受 HTTPS 根路径和当前实例生成的本机链接', () => {
  for (const address of [origin, 'https://team.' + 'trycloudflare.com', local]) {
    assert.deepEqual(parseInvitation(' ' + address + '/#' + key + '\n', local), { origin: address, key })
  }
  assert.deepEqual(parseInvitation(origin + ':443#' + key), { origin, key })
  assert.equal(parseInvitation(local + '/#' + key), null)
  assert.equal(parseInvitation(origin + '/#' + key.slice(1)), null)
  for (const address of [
    'http://127.0.0.1:4174', 'http://room.example.org', 'https://10.0.0.1', 'https://[::1]',
    'https://0x7f000001', 'https://user@room.example.org', 'https://room.localhost', 'https://room.example.org:8080',
    origin + '/foo/..', origin + '?', origin + '/x', origin + '\\', origin + '#extra'
  ]) assert.equal(parseInvitation(address + '/#' + key, local), null, address)
})

function peer(socket) {
  const messages = on(socket, 'message', { close: ['close'] })
  return {
    send: msg => socket.send(JSON.stringify(msg)),
    next: async () => JSON.parse((await messages.next()).value[0]),
    closed: once(socket, 'close').then(([code]) => code),
    close: code => socket.close(code),
    disconnect: () => socket.terminate()
  }
}

// 两端都使用真实回环 WebSocket。只在测试中接管 HTTPS 请求，避免依赖公网或测试证书。
async function setup(t) {
  const host = '127.0.0.1'
  const server = new WebSocketServer({ host, port: 0 })
  t.after(() => {
    for (const socket of server.clients) socket.terminate()
    server.close()
  })
  await once(server, 'listening')
  const port = server.address().port
  let request
  t.mock.method(https, 'request', options => {
    request = options
    return http.request({ host, port, path: options.path, headers: options.headers, agent: false })
  })
  server.once('connection', bridgeGuest)
  const socket = new WebSocket('ws://' + host + ':' + port + '/guest')
  const client = peer(socket)
  await once(socket, 'open')
  return {
    client,
    async connect(fields) {
      const connected = once(server, 'connection')
      client.send({ ...join, ...fields })
      const [upstream] = await connected
      return { remote: peer(upstream), request }
    }
  }
}

test('桌面访客只向邀请域名转发访客信令，不能切换房间或取得本机助手权限', { timeout: 5000 }, async t => {
  const { client, connect } = await setup(t)
  const { remote, request } = await connect({ owner: '本机房主', hotkey: { vk: 77 }, resume })
  assert.equal(request.host, 'room.example.org')
  assert.equal(request.path, '/room')
  assert.equal(request.port, 443)
  assert.equal(request.headers.Origin, origin)
  assert.equal(request.followRedirects, false)
  assert.equal(request.rejectUnauthorized, true)
  assert.equal(request.agent, false)
  assert.deepEqual(await remote.next(), { type: 'join', name: join.name, watch: join.watch, key, resume })
  remote.send({ ...ready, native: true, globalPTT: true, owner: '外部凭证' })
  assert.deepEqual(await client.next(), { ...ready, native: false, globalPTT: false, maxMembers: 6, resumed: true })
  for (const type of ['hotkey', 'overlayState', 'key', 'keyLost', 'ready']) remote.send({ type })
  remote.send({ type: 'roster', members: [{ id, host: true, name: '队友' }], publicOrigin: 'https://other.example.org' })
  const roster = await client.next()
  assert.equal(roster.publicOrigin, origin)
  assert.equal(roster.members[0].host, false)
  for (const type of ['lock', 'publish', 'ptt', 'hotkey', 'overlay', 'join']) client.send({ type })
  client.send({ type: 'mic', on: true, owner: '忽略' })
  assert.deepEqual(await remote.next(), { type: 'mic', on: true })
  const signal = { type: 'signal', from: 'host_1234567', payload: { retry: true } }
  remote.send(signal)
  assert.deepEqual(await client.next(), signal)
  remote.disconnect()
  assert.equal(await client.closed, 1011)
})

test('解析结果只允许公网地址参与同一次连接，本机断开时关闭上游', { timeout: 5000 }, async t => {
  const { client, connect } = await setup(t)
  const { remote, request } = await connect()
  const publicIP = [{ address: '1.1.1.1', family: 4 }, { address: '2606:4700:4700::1111', family: 6 }]
  const records = [
    ...['10.1.2.3', '127.0.0.1', '169.254.169.254', '192.168.1.1', '239.1.1.1'].map(address => ({ address, family: 4 })),
    ...['::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1', '2001:db8::1', '2002::1'].map(address => ({ address, family: 6 }))
  ]
  t.mock.method(dns, 'lookup', (hostname, options, callback) => callback(null, records))
  const resolve = () => new Promise((ok, fail) => {
    request.lookup(request.host, { all: true }, (err, list) => err ? fail(err) : ok(list))
  })
  await assert.rejects(resolve(), /邀请地址不可用/)
  records.push(...publicIP)
  assert.deepEqual(await resolve(), publicIP)
  await remote.next()
  client.disconnect()
  assert.equal(await remote.closed, 1006)
})

test('锁房拒绝能传回桌面', { timeout: 5000 }, async t => {
  const { client, connect } = await setup(t)
  const { remote } = await connect()
  remote.close(4002)
  assert.equal(await client.closed, 4002)
})

const oldReady = { type: 'ready', id, key, iceServers: [], maxMembers: 6, globalPTT: false }
for (const [version, fields, reply] of [
  ['0.1.x', {}, oldReady],
  ['0.2.0', {}, { ...oldReady, resume, resumed: false }],
  ['0.2.0 断线恢复', { resume }, { ...oldReady, resume, resumed: true }]
]) {
  test(version + ' 旧房主没有房间名，访客仍能入房并交换信令', { timeout: 5000 }, async t => {
    const { client, connect } = await setup(t)
    const { remote } = await connect(fields)
    await remote.next()
    remote.send(reply)
    const packet = await client.next()
    assert.equal(packet.roomName, '游戏小队')
    assert.equal(packet.resume, reply.resume)
    assert.equal(packet.resumed, !!fields.resume)
    remote.send({ type: 'roster', members: [{ id, name: '队友' }] })
    assert.equal((await client.next()).members[0].watch, 'auto')
    const signal = { type: 'signal', to: 'host_1234567', payload: { retry: true } }
    client.send(signal)
    assert.deepEqual(await remote.next(), signal)
  })
}

for (const [reason, reply, fields] of [
  ['房间凭证不匹配', { ...oldReady, key: 'x'.repeat(32) }],
  ['成员编号无效', { ...oldReady, id: '' }],
  ['缺少 ICE 配置', { ...oldReady, iceServers: undefined }],
  ['房间名格式错误', { ...ready, roomName: null }],
  ['重连凭证格式错误', { ...oldReady, resume: '' }],
  ['新版握手缺少凭证', { ...ready, resume: undefined }],
  ['恢复时退回无凭证握手', oldReady, { resume }]
]) {
  test('拒绝错误邀请应答：' + reason, { timeout: 5000 }, async t => {
    const { client, connect } = await setup(t)
    const { remote } = await connect(fields)
    remote.send(reply)
    assert.equal(await client.closed, 4000)
  })
}
