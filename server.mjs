import { readFileSync, existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'
import { WebSocket, WebSocketServer } from 'ws'
import { openTunnel } from './tunnel.mjs'

const port = Number(process.env.PORT || 4173)
const origin = 'http://127.0.0.1:' + port
const publicUrl = process.env.PUBLIC_URL ? new URL(process.env.PUBLIC_URL) : null
if (publicUrl && publicUrl.protocol !== 'https:') throw new Error('PUBLIC_URL 需要 https://')
const iceServers = JSON.parse(process.env.ICE_SERVERS || JSON.stringify([
  { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }
]))
const rooms = new Map()
const maxMembers = 6
const talkKey = fileURLToPath(new URL('bin/TalkKey.exe', import.meta.url))
const hasTalkKey = process.platform === 'win32' && existsSync(talkKey)
const secret = () => randomBytes(24).toString('base64url')
const assets = new Map(Object.entries({
  '/': 'text/html', '/style.css': 'text/css', '/client.js': 'text/javascript',
  '/rtc.js': 'text/javascript', '/icons.js': 'text/javascript', '/camp.svg': 'image/svg+xml', '/mark.svg': 'image/svg+xml',
}).map(([path, type]) => [path, {
  type, data: readFileSync(new URL('public' + (path === '/' ? '/index.html' : path), import.meta.url))
}]))
let tunnel, guestOrigin = publicUrl?.origin
const ws = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false })

function endpoint(local) {
  const server = createServer((req, res) => {
    const asset = assets.get(req.url)
    if (!asset || !['HEAD', 'GET'].includes(req.method)) return res.writeHead(404).end()
    res.writeHead(200, {
      'Content-Type': asset.type + '; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
      'Permissions-Policy': 'camera=(), microphone=(self), display-capture=(self)',
    })
    res.end(asset.data)
  })
  server.on('upgrade', (req, socket, head) => {
    const allowed = local ? origin : guestOrigin
    if (!allowed || req.url !== '/room' || req.headers.origin !== allowed ||
        (local && req.headers.host !== new URL(origin).host) || ws.clients.size >= 64) {
      socket.destroy()
      return
    }
    ws.handleUpgrade(req, socket, head, client => accept(client, local))
  })
  server.on('error', err => {
    console.error(err.code === 'EADDRINUSE' ? '端口已被占用。请检查是否已经启动同频。' : err.message)
    process.exit(1)
  })
  return server
}
const guests = endpoint(false)
guests.listen(Number(process.env.GUEST_PORT || 0), '127.0.0.1', () => {
  endpoint(true).listen(port, '127.0.0.1', () => {
    console.log('同频 SquadCast  ' + origin + '\n保持此窗口运行。结束时按 Ctrl+C。')
    if (process.argv.includes('--open') && process.platform === 'win32') {
      const opener = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', origin], { windowsHide: true, stdio: 'ignore' })
      opener.on('error', () => console.log('请用浏览器打开 ' + origin))
    }
    if (publicUrl) console.log('HTTPS 反向代理访客端口 ' + guests.address().port)
  })
})

function send(member, packet) {
  const client = member.client
  if (client.bufferedAmount > 1024 * 1024) return client.terminate()
  if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(packet))
}
function broadcast(room, packet) {
  for (const member of room.members.values()) send(member, packet)
}
function roster(room) {
  broadcast(room, {
    type: 'roster', locked: room.locked, sharer: room.sharer, publicOrigin: room.publicOrigin,
    members: [...room.members.values()].map(({ id, name, host, mic, sound }) => ({ id, name, host, mic, sound }))
  })
}
function disposeTunnel() {
  if (tunnel && ![...rooms.values()].some(r => r.publicOrigin || r.opening)) {
    tunnel.close()
    tunnel = guestOrigin = null
  }
}
async function publish(room, member) {
  if (room.opening || room.publicOrigin) return
  room.opening = true
  let current
  try {
    if (!guestOrigin) {
      tunnel ??= openTunnel(guests.address().port, reason => {
        tunnel = guestOrigin = null
        for (const r of rooms.values()) {
          if (!r.publicOrigin) continue
          r.publicOrigin = null
          broadcast(r, { type: 'notice', text: reason })
          roster(r)
        }
      })
      current = tunnel
      const address = await current.ready
      if (current !== tunnel || !rooms.has(room.key)) return
      guestOrigin = address
    }
    room.publicOrigin = guestOrigin
    roster(room)
  } catch (err) {
    if (current === tunnel) tunnel = null
    if (rooms.has(room.key)) send(member, { type: 'publishFailed', text: err.message })
  } finally {
    room.opening = false
    disposeTunnel()
  }
}
function destroy(room) {
  clearTimeout(room.timeout)
  rooms.delete(room.key)
  for (const m of room.members.values()) m.client.close(4001, 'ended')
  room.members.clear()
  disposeTunnel()
}
// 仅房主本机注册全局开关麦，访客的信令不能触发它。
function registerMicShortcut(me) {
  const helper = spawn(talkKey, [String(process.pid), '--toggle'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']
  })
  me.shortcut = helper
  function lost() {
    if (me.shortcut !== helper) return
    me.shortcut = null
    send(me, { type: 'hotkey', state: 'unavailable' })
  }
  helper.on('error', lost)
  helper.on('exit', lost)
  createInterface({ input: helper.stdout }).on('line', state => {
    if (me.shortcut === helper && ['ready', 'ready-k', 'toggle'].includes(state)) send(me, { type: 'hotkey', state })
  })
}
function armKey(me, on) {
  if (!on) {
    me.helper?.kill()
    me.helper = null
    return
  }
  if (me.helper) return
  const helper = me.helper = spawn(talkKey, [String(process.pid)], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  function lost() {
    if (helper !== me.helper) return
    me.helper = null
    send(me, { type: 'keyLost' })
  }
  helper.on('error', lost)
  helper.on('exit', lost)
  helper.stdout.on('data', chunk => {
    if (helper === me.helper) send(me, { type: 'key', down: chunk.toString().trim().endsWith('1') })
  })
}
function accept(client, local) {
  client.alive = true
  client.on('pong', () => { client.alive = true })
  client.on('error', () => client.terminate())
  let room, me, left = false, last = Date.now(), budget = 200
  const deadline = setTimeout(() => client.close(4000), 8000)
  client.on('message', (buf, binary) => {
    if (client.readyState !== WebSocket.OPEN) return
    const now = Date.now()
    budget = Math.min(200, budget + (now - last) / 25) - 1
    last = now
    if (binary || budget < 0) return client.close(4000)
    let msg
    try { msg = JSON.parse(buf) } catch { return client.close(4000) }
    if (!msg || typeof msg.type !== 'string') return client.close(4000)
    if (!me) {
      if (msg.type !== 'join' || typeof msg.name !== 'string' || !msg.name.trim()) return client.close(4000)
      if (!msg.key && local) {
        if (rooms.size >= 8) return client.close(4003)
        room = { key: secret(), owner: secret(), members: new Map(), locked: false, sharer: null, publicOrigin: publicUrl?.origin || null }
        rooms.set(room.key, room)
      } else {
        room = rooms.get(msg.key)
        if (!room || (!local && !room.publicOrigin)) return client.close(4001)
      }
      const host = local && (!msg.key || msg.owner === room.owner)
      if (host) {
        clearTimeout(room.timeout)
        for (const m of room.members.values()) {
          if (m.host) {
            room.members.delete(m.id)
            if (room.sharer === m.id) room.sharer = null
            m.client.close(4004)
          }
        }
      } else {
        if (room.locked) return client.close(4002)
        if ([...room.members.values()].filter(m => !m.host).length >= maxMembers - 1) return client.close(4003)
      }
      me = { client, id: secret().slice(0, 12), name: Array.from(msg.name.trim()).slice(0, 16).join(''), host, mic: false, sound: false }
      clearTimeout(deadline)
      room.members.set(me.id, me)
      send(me, { type: 'ready', id: me.id, key: room.key, owner: host ? room.owner : undefined, iceServers, maxMembers, globalPTT: host && hasTalkKey })
      roster(room)
      if (!msg.reconnecting) broadcast(room, { type: 'joined' })
      if (host && hasTalkKey) registerMicShortcut(me)
      return
    }
    if (!room.members.has(me.id)) return
    switch (msg.type) {
      case 'signal': {
        const to = room.members.get(msg.to)
        if (to && to !== me) send(to, { type: 'signal', from: me.id, payload: msg.payload })
        break
      }
      case 'ptt':
        if (me.host && hasTalkKey) armKey(me, msg.on === true)
        break
      case 'mic':
        me.mic = msg.on === true
        roster(room)
        break
      case 'share':
        if (msg.on && room.sharer && room.sharer !== me.id) {
          send(me, { type: 'occupied' })
          break
        }
        if (!msg.on && room.sharer !== me.id) break
        room.sharer = msg.on ? me.id : null
        me.sound = !!(msg.on && msg.sound)
        roster(room)
        break
      case 'lock':
        if (me.host) { room.locked = !!msg.on; roster(room) }
        break
      case 'publish':
        if (me.host) void publish(room, me)
        break
      case 'leave':
        left = true
        client.close(1000)
        break
    }
  })
  client.on('close', () => {
    clearTimeout(deadline)
    me?.shortcut?.kill()
    if (me) armKey(me, false)
    if (!me || !room.members.delete(me.id)) return
    if (me.host && left) return destroy(room)
    if (me.host) room.timeout = setTimeout(() => destroy(room), 30000)
    if (room.sharer === me.id) room.sharer = null
    roster(room)
  })
}
setInterval(() => {
  for (const c of ws.clients) {
    if (!c.alive) c.terminate()
    else { c.alive = false; c.ping() }
  }
}, 12000).unref()
process.on('exit', () => tunnel?.close())
process.on('SIGINT', () => process.exit(0))
process.on('SIGTERM', () => process.exit(0))
process.on('SIGHUP', () => process.exit(0))
