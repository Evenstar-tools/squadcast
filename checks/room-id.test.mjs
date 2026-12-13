import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { roomIdentity, resetIdentity } from '../room-id.mjs'
import { roomNumber, verifyRoom } from '../public/verify-room.js'

function isolate(t) {
  const before = process.env.SQUADCAST_DATA
  const parent = realpathSync(tmpdir())
  const data = mkdtempSync(join(parent, 'squadcast-room-'))
  process.env.SQUADCAST_DATA = data
  t.after(() => {
    if (before === undefined) delete process.env.SQUADCAST_DATA
    else process.env.SQUADCAST_DATA = before
    if (dirname(data) === parent && realpathSync(data) === data) rmSync(data, { recursive: true })
  })
  return join(data, 'rooms')
}

test('并发开房和重启共用同一号码，主动换号只影响指定房间', async t => {
  const dir = isolate(t)
  const room = '今晚开黑 / 一队'
  const source = `import { roomIdentity } from '${new URL('../room-id.mjs', import.meta.url)}'
    console.log(roomIdentity('${room}').code)`
  const open = () => promisify(execFile)(process.execPath, ['--input-type=module', '-e', source], { windowsHide: true })
  const [a, b] = await Promise.all([open(), open()])
  const old = roomIdentity(room)
  assert.match(old.code, /^\d{12}$/)
  assert.equal(roomNumber([1]), '000000000001')
  assert.equal(old.code, a.stdout.trim())
  assert.equal(old.code, b.stdout.trim())
  assert.equal(readdirSync(dir).length, 1)
  const other = roomIdentity('二队')
  const next = resetIdentity(room)
  assert.notEqual(next.code, old.code)
  assert.equal(roomIdentity(room).code, next.code)
  assert.equal(roomIdentity('二队').code, other.code)
  assert.throws(() => old.prove(randomUUID()), /已更换/)
  const nonce = randomUUID()
  assert.equal(await verifyRoom(old.code, nonce, next.prove(nonce)), false)
})

test('房主证明只对访客本次挑战生效，拒绝冒名、重放和格式错误的证明', async t => {
  isolate(t)
  const host = roomIdentity('房主')
  const other = roomIdentity('冒名')
  const nonce = randomUUID()
  const proof = JSON.parse(JSON.stringify(host.prove(nonce)))
  assert.deepEqual(Object.keys(proof).sort(), ['publicKey', 'signature'])
  assert.equal(await verifyRoom(host.code, nonce, proof), true)
  assert.equal(await verifyRoom(host.code, randomUUID(), proof), false)
  assert.equal(await verifyRoom(host.code, nonce, other.prove(nonce)), false)
  assert.equal(await verifyRoom(host.code, nonce, { ...proof, signature: other.prove(nonce).signature }), false)
  assert.equal(await verifyRoom(host.code, nonce, { ...proof, publicKey: '!' }), false)
  assert.equal(await verifyRoom(host.code, nonce, null), false)
  assert.equal(await verifyRoom(host.code, 'x', proof), false)
  assert.throws(() => host.prove('x'), TypeError)
})

test('密钥文件损坏时报告错误并保留原文件', t => {
  const dir = isolate(t)
  const name = '不要改号'
  roomIdentity(name)
  const file = join(dir, readdirSync(dir)[0])
  const damaged = readFileSync(file)
  damaged[45] ^= 1
  writeFileSync(file, damaged)
  assert.throws(() => roomIdentity(name), /密钥损坏/)
  assert.deepEqual(readFileSync(file), damaged)
})
