import { readFileSync, existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'
import { WebSocket, WebSocketServer } from 'ws'
import { openTunnel } from './tunnel.mjs'
import { bridgeGuest } from './guest.mjs'
import { roomIdentity, resetIdentity } from './room-id.mjs'

const port = Number(process.env.PORT || 4173)
const desktop = process.argv.includes('--desktop')
const numbers = process.env.SQUADCAST_NUMBERS === '1' || (desktop && process.env.SQUADCAST_NUMBERS !== '0')
let origin
const publicUrl = process.env.PUBLIC_URL ? new URL(process.env.PUBLIC_URL) : null
if (publicUrl && publicUrl.protocol !== 'https:') throw new Error('PUBLIC_URL 需要 https://')
const iceServers = JSON.parse(process.env.ICE_SERVERS || JSON.stringify([
  { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }
]))
const rooms = new Map()
const maxMembers = 6
const resumeWindow = 30_000
const watchModes = new Set(['auto', 'low', 'smooth', 'hd', 'voice'])
const talkKey = fileURLToPath(new URL('bin/TalkKey.exe', import.meta.url))
const hasTalkKey = !process.argv.includes('--no-hotkeys') && process.platform === 'win32' && existsSync(talkKey)
const secret = () => randomBytes(24).toString('base64url')
const assets = new Map(Object.entries({
  '/': 'text/html', '/style.css': 'text/css', '/client.js': 'text/javascript',
  '/rtc.js': 'text/javascript', '/quality.js': 'text/javascript', '/icons.js': 'text/javascript',
  '/voice.js': 'text/javascript', '/preferences.js': 'text/javascript', '/shortcuts.js': 'text/javascript',
  '/invitation.js': 'text/javascript',
  '/numbers.js': 'text/javascript', '/verify-room.js': 'text/javascript',
  '/camp.svg': 'image/svg+xml', '/mark.svg': 'image/svg+xml',
}).map(([path, type]) => [path, {
  type, data: readFileSync(new URL('public' + (path === '/' ? '/index.html' : path), import.meta.url))
}]))
assets.set('/peerjs.min.js', {
  type: 'text/javascript', data: readFileSync(new URL('node_modules/peerjs/dist/peerjs.min.js', import.meta.url))
})
let tunnel, guestOrigin = publicUrl?.origin
const ws = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false })

function endpoint(local) {
  const server = createServer((req, res) => {
    const asset = assets.get(req.url)
    if (!asset || !['HEAD', 'GET'].includes(req.method)) return res.writeHead(404).end()
    res.writeHead(200, {
      'Content-Type': asset.type + '; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; connect-src 'self' wss://0.peerjs.com https://0.peerjs.com; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
      'Permissions-Policy': 'camera=(), microphone=(self), display-capture=(self)',
    })
    res.end(asset.data)
  })
  server.on('upgrade', (req, socket, head) => {
    const allowed = local ? origin : guestOrigin
    const outbound = local && req.url === '/guest'
    const numbered = numbers && local && req.url === '/number'
    if (!allowed || (!numbered && !outbound && req.url !== '/room') || req.headers.origin !== allowed ||
        (local && req.headers.host !== new URL(origin).host) || ws.clients.size >= 64) {
      socket.destroy()
      return
    }
    ws.handleUpgrade(req, socket, head, outbound ? bridgeGuest : client => accept(client, local && !numbered, numbered))
  })
  server.on('error', err => {
    if (desktop && local && !origin && err.code === 'EADDRINUSE' && err.port) {
      server.listen(0, '127.0.0.1')
      return
    }
    console.error(err.code === 'EADDRINUSE' ? '端口已被占用。请检查是否已经启动同频。' : err.message)
    process.exit(1)
  })
  return server
}
const guests = endpoint(false)
if (desktop) {
  const control = createInterface({ input: process.stdin })
  control.on('line', command => { if (command === 'exit') process.exit(0) })
  control.on('close', () => process.exit(0))
}
guests.listen(Number(process.env.GUEST_PORT || 0), '127.0.0.1', () => {
  const host = endpoint(true)
  host.once('listening', () => {
    origin = 'http://127.0.0.1:' + host.address().port
    if (desktop) return console.log('SQUADCAST_READY ' + origin)
    console.log('同频 SquadCast  ' + origin + '\n保持此窗口运行。结束时按 Ctrl+C。')
    if (process.argv.includes('--open') && process.platform === 'win32') {
      const opener = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', origin], { windowsHide: true, stdio: 'ignore' })
      opener.on('error', () => console.log('请用浏览器打开 ' + origin))
    }
    if (publicUrl) console.log('HTTPS 反向代理访客端口 ' + guests.address().port)
  })
  host.listen(port, '127.0.0.1')
})

function send(member, packet) {
  const client = member.client
  if (!client) return
  if (client.bufferedAmount > 1024 * 1024) return client.terminate()
  if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(packet))
}
function broadcast(room, packet) {
  for (const member of room.members.values()) send(member, packet)
}
function roster(room) {
  broadcast(room, {
    type: 'roster', locked: room.locked, sharer: room.sharer, publicOrigin: room.publicOrigin,
    members: [...room.members.values()].map(({ id, name, host, mic, sound, watch, client }) => ({
      id, name, host, mic, sound, watch, offline: !client
    }))
  })
  for (const member of room.members.values()) {
    if (member.overlay) updateOverlay(room, member)
  }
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
function detach(member) {
  const client = member.client
  member.client = null
  stopHelper(member, 'pendingShortcut')
  stopHelper(member, 'shortcut')
  stopHelper(member, 'helper')
  stopHelper(member, 'overlay')
  return client
}
function remove(room, member, code) {
  clearTimeout(member.expiry)
  room.members.delete(member.id)
  if (room.sharer === member.id) room.sharer = null
  detach(member)?.close(code)
}
function leave(room, member) {
  if (member.host) {
    rooms.delete(room.key)
    for (const m of room.members.values()) remove(room, m, 4001)
    disposeTunnel()
  } else {
    remove(room, member, 1000)
    roster(room)
  }
}
function disconnected(room, member) {
  // 只保留成员状态。浏览器有可能仍在直连传输，断开信令不撤销分享权。
  detach(member)
  member.expiry = setTimeout(() => leave(room, member), resumeWindow)
  roster(room)
}
// 所有原生能力只接受本机房主消息。只传固定模式和验证过的数字，不执行用户提供的命令。
function launch(args, line, lost) {
  const helper = spawn(talkKey, [String(process.pid), ...args.map(String)], {
    windowsHide: true, stdio: [args[0] === '--overlay' ? 'pipe' : 'ignore', 'pipe', 'ignore']
  })
  helper.on('error', lost)
  helper.on('exit', lost)
  helper.stdin?.on('error', lost)
  createInterface({ input: helper.stdout }).on('line', line).on('error', lost)
  return helper
}
function stopHelper(me, slot) {
  const child = me[slot]
  me[slot] = null
  if (slot === 'overlay') me.overlayInput = me.overlayFrame = null
  child?.kill()
}
function validKey(vk) {
  return Number.isInteger(vk) && ((vk >= 48 && vk <= 57) || (vk >= 65 && vk <= 90) || (vk >= 112 && vk <= 123))
}
function registerMicShortcut(me, request) {
  const vk = request?.vk
  const mods = vk === 0 ? 3 : request?.mods
  function unavailable() {
    send(me, { type: 'hotkey', state: 'unavailable', mods: Number.isInteger(mods) ? mods : 0,
      vk: Number.isInteger(vk) ? vk : 0, active: me.shortcut ? me.binding : null })
  }
  if (vk !== 0 && (!validKey(vk) || !Number.isInteger(mods) || mods < 1 || mods > 7 || !(mods & 3))) {
    return unavailable()
  }
  if (mods === 3 && vk === 72) return unavailable() // Ctrl + Alt + H 供悬浮窗显隐使用。
  stopHelper(me, 'pendingShortcut')
  if (me.shortcut && me.binding.mods === mods &&
      (me.binding.vk === vk || (vk === 0 && (me.binding.vk === 77 || me.autoShortcut)))) {
    me.autoShortcut = vk === 0
    send(me, { type: 'hotkey', state: !vk && me.binding.vk === 75 ? 'ready-k' : 'ready', ...me.binding })
    return
  }
  // 先让新助手确认注册成功，存在快捷键冲突时旧助手继续工作。
  const child = me.pendingShortcut = launch(vk ? ['--toggle', mods, vk] : ['--toggle'], state => {
    if (child === me.pendingShortcut && (state === 'ready' || state === 'ready-k')) {
      me.pendingShortcut = null
      stopHelper(me, 'shortcut')
      me.shortcut = child
      me.autoShortcut = vk === 0
      me.binding = { mods, vk: vk || (state === 'ready-k' ? 75 : 77) }
    } else if (child !== me.shortcut || state !== 'toggle') return
    send(me, { type: 'hotkey', state, ...me.binding })
  }, () => {
    if (child === me.pendingShortcut) stopHelper(me, 'pendingShortcut')
    else if (child === me.shortcut) stopHelper(me, 'shortcut')
    else return
    unavailable()
  })
}
function armKey(me, on, vk = 163) {
  if (on && me.helper && me.pttKey === vk) return
  stopHelper(me, 'helper')
  if (!on) return
  if (!validKey(vk) && ![161, 163, 165].includes(vk)) return send(me, { type: 'keyLost' })
  me.pttKey = vk
  const child = me.helper = launch(['--ptt', vk], state => {
    if (child === me.helper && (state === '0' || state === '1')) send(me, { type: 'key', down: state === '1' })
  }, () => {
    if (child !== me.helper) return
    stopHelper(me, 'helper')
    send(me, { type: 'keyLost' })
  })
}
function updateOverlay(room, me) {
  const input = me.overlay?.stdin
  if (!input?.writable || input.writableNeedDrain) return
  const { corner, opacity, rtt, speaking } = me.overlayInput
  const members = [...room.members.values()]
  const sharing = room.sharer === me.id
  const state = {
    corner, opacity, rtt, mic: me.mic, sharing,
    viewers: sharing ? members.filter(m => m !== me && m.client && m.watch !== 'voice').length : 0,
    members: members.map(m => ({
      name: m.name, self: m === me, mic: m.mic, offline: !m.client,
      speaking: !!m.client && m.mic && speaking.includes(m.id)
    }))
  }
  const line = JSON.stringify(state)
  if (me.overlayFrame !== line) {
    me.overlayFrame = line
    input.write(line + '\n')
  }
}
function setOverlay(room, me, msg) {
  const report = state => send(me, { type: 'overlayState', state })
  if (msg.on !== true) {
    stopHelper(me, 'overlay')
    return report('off')
  }
  me.overlayInput = {
    corner: ['tl', 'tr', 'bl', 'br'].includes(msg.corner) ? msg.corner : 'tr',
    opacity: Number.isInteger(msg.opacity) ? Math.max(50, Math.min(100, msg.opacity)) : 88,
    rtt: Number.isFinite(msg.rtt) && msg.rtt >= 0 ? Math.min(9999, Math.round(msg.rtt)) : null,
    speaking: Array.isArray(msg.speaking) ? msg.speaking.slice(0, maxMembers).filter(id => room.members.has(id)) : []
  }
  if (!me.overlay) {
    me.overlayFrame = null
    const child = me.overlay = launch(['--overlay'], state => {
      if (child === me.overlay && ['ready', 'hide-ready', 'hide-unavailable', 'hidden', 'visible'].includes(state)) report(state)
    }, () => {
      if (child !== me.overlay) return
      stopHelper(me, 'overlay')
      report('unavailable')
    })
    child.stdin.on('drain', () => { if (child === me.overlay) updateOverlay(room, me) })
  }
  updateOverlay(room, me)
}
function label(text, limit) {
  if (typeof text !== 'string') return ''
  const clean = text.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').trim()
  return Array.from(clean).slice(0, limit).join('')
}
function accept(client, local, numbered) {
  client.alive = true
  client.on('pong', () => { client.alive = true })
  client.on('error', () => client.terminate())
  let room, me, last = Date.now(), budget = 200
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
      // 由本机房主窗口中转的远端访客。房间号只用于发现，仍需通过原有锁房、席位与重连校验。
      if (numbered && !room) {
        room = rooms.get(msg.key)
        if (!room?.identity || msg.type !== 'prove' || msg.code !== room.identity.code) return client.close(4001)
        try {
          client.send(JSON.stringify({ type: 'proof', proof: room.identity.prove(msg.nonce) }))
        } catch { client.close(4000) }
        return
      }
      const name = label(msg.name, 16)
      if (msg.type !== 'join' || !name) return client.close(4000)
      const resumed = msg.resume != null && msg.resume !== ''
      if (!msg.key && local && !resumed) {
        if (rooms.size >= 8) return client.close(4003)
        room = { key: secret(), owner: secret(), name: label(msg.roomName, 24) || '游戏小队',
          members: new Map(), locked: false, sharer: null, publicOrigin: publicUrl?.origin || null }
        if (numbers) {
          if ([...rooms.values()].some(r => r.name === room.name)) return client.close(4004)
          try { room.identity = roomIdentity(room.name) }
          catch { return client.close(4007) }
        }
        rooms.set(room.key, room)
      } else if (numbered) {
        if (!rooms.has(room.key) || msg.key !== room.identity.code) return client.close(4001)
      } else {
        room = rooms.get(msg.key)
        if (!room || (!local && !room.publicOrigin)) return client.close(resumed ? 4005 : 4001)
      }
      const host = local && (!msg.key || msg.owner === room.owner)
      if (resumed) {
        const prior = [...room.members.values()].find(m => m.resume === msg.resume)
        if (!prior || prior.host !== host) return client.close(4005)
        // 旧套接字的超时可能晚于新连接，接管后忽略旧消息及其 close 事件。
        clearTimeout(prior.expiry)
        prior.expiry = null
        const stale = detach(prior)
        me = prior
        me.client = client
        stale?.close(4004)
      } else {
        if (host) {
          for (const m of room.members.values()) {
            if (m.host) remove(room, m, 4004)
          }
        } else {
          if (room.locked) return client.close(4002)
          if (room.members.size >= maxMembers) return client.close(4003)
        }
        me = {
          client, id: secret().slice(0, 12), name,
          host, mic: false, sound: false, watch: 'auto', resume: secret()
        }
        room.members.set(me.id, me)
      }
      if (watchModes.has(msg.watch)) me.watch = msg.watch
      clearTimeout(deadline)
      send(me, {
        type: 'ready', id: me.id, key: numbered ? room.identity.code : room.key,
        code: host ? room.identity?.code : undefined, owner: host ? room.owner : undefined, resume: me.resume,
        roomName: room.name, resumed, iceServers, maxMembers, globalPTT: host && hasTalkKey, native: host && hasTalkKey
      })
      roster(room)
      if (!resumed) broadcast(room, { type: 'joined' })
      if (host && hasTalkKey) registerMicShortcut(me, msg.hotkey ?? (me.autoShortcut ? null : me.binding) ?? { vk: 0 })
      return
    }
    if (me.client !== client) return
    switch (msg.type) {
      case 'signal': {
        const to = room.members.get(msg.to)
        if (to && to !== me) send(to, { type: 'signal', from: me.id, payload: msg.payload })
        break
      }
      case 'hotkey':
        if (me.host && hasTalkKey) registerMicShortcut(me, msg)
        break
      case 'overlay':
        if (me.host && hasTalkKey) setOverlay(room, me, msg)
        break
      case 'ptt':
        if (me.host && hasTalkKey) armKey(me, msg.on === true, msg.vk)
        break
      case 'mic':
        me.mic = msg.on === true
        roster(room)
        break
      case 'watch':
        if (watchModes.has(msg.mode) && msg.mode !== me.watch) {
          me.watch = msg.mode
          roster(room)
        }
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
      case 'resetCode':
        if (!me.host || !room.identity) break
        if (room.members.size !== 1) return send(me, { type: 'notice', text: '请等其他成员离开后再更换房间号。' })
        try {
          room.identity = resetIdentity(room.name)
          send(me, { type: 'newCode', code: room.identity.code })
        } catch { send(me, { type: 'notice', text: '更换失败，原房间号仍可使用。' }) }
        break
      case 'leave':
        leave(room, me)
        break
    }
  })
  client.on('close', () => {
    clearTimeout(deadline)
    if (me?.client === client) disconnected(room, me)
  })
}
setInterval(() => {
  for (const c of ws.clients) {
    if (!c.alive) c.terminate()
    else { c.alive = false; c.ping() }
  }
}, 12000).unref()
process.on('exit', () => {
  for (const room of rooms.values()) {
    for (const member of room.members.values()) detach(member)
  }
  tunnel?.close()
})
process.on('SIGINT', () => process.exit(0))
process.on('SIGTERM', () => process.exit(0))
process.on('SIGHUP', () => process.exit(0))
