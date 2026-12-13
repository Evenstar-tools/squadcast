import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto'
import { linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { roomChallenge, roomNumber } from './public/verify-room.js'

function identityPath(name) {
  if (typeof name !== 'string' || !name.trim()) throw new TypeError('房间名不能为空。')
  const data = process.env.SQUADCAST_DATA || join(process.env.LOCALAPPDATA || homedir(), 'SquadCast')
  const dir = join(data, 'rooms')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  // 房间名不直接用作文件名，兼容中文、大小写、路径分隔符和系统保留名。
  const id = createHash('sha256').update(name.trim().normalize()).digest('hex')
  return join(dir, id + '.key')
}

function createIdentity(path, replace) {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const temp = path + '.' + randomUUID()
  writeFileSync(temp, privateKey.export({ type: 'pkcs8', format: 'der' }), { mode: 0o600, flag: 'wx' })
  // 只发布写完的文件。并发首次开房时采用最先创建成功的密钥，只有主动换号才替换。
  try {
    if (replace) return renameSync(temp, path)
    linkSync(temp, path)
  } catch (err) {
    if (replace || err.code !== 'EEXIST') throw err
  } finally {
    try { unlinkSync(temp) } catch (err) { if (err.code !== 'ENOENT') throw err }
  }
}

export function roomIdentity(name) {
  const path = identityPath(name)
  let saved
  try {
    saved = readFileSync(path)
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
    createIdentity(path, false)
    saved = readFileSync(path)
  }
  let key, pub
  try {
    key = createPrivateKey({ key: saved, type: 'pkcs8', format: 'der' })
    pub = createPublicKey(key)
    // PKCS#8 解析成功不代表其中的公钥和私钥仍然匹配。
    const test = roomChallenge(randomUUID())
    if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1' ||
        !key.export({ type: 'pkcs8', format: 'der' }).equals(saved) ||
        !verify('sha256', test, pub, sign('sha256', test, key))) throw new Error()
  } catch {
    throw new Error('本机房间密钥损坏，请恢复原密钥或主动更换房间号。')
  }
  const spki = pub.export({ type: 'spki', format: 'der' })
  const publicKey = spki.toString('base64')
  return {
    code: roomNumber(createHash('sha256').update(spki).digest()),
    prove(nonce) {
      const message = roomChallenge(nonce)
      if (!readFileSync(path).equals(saved)) throw new Error('房间号已更换。')
      const signature = sign('sha256', message, { key, dsaEncoding: 'ieee-p1363' })
      return { publicKey, signature: signature.toString('base64') }
    }
  }
}

export function resetIdentity(name) {
  createIdentity(identityPath(name), true)
  return roomIdentity(name)
}
