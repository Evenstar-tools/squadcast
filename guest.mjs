import dns from 'node:dns'
import { BlockList } from 'node:net'
import { WebSocket } from 'ws'
import { parseInvitation } from './public/invitation.js'

// 只把检查过的地址交给这一次 TLS 连接，保留原域名用于 SNI 和证书验证。
const reserved = new BlockList()
for (const cidr of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
  '2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20'
]) {
  const [address, bits] = cidr.split('/')
  reserved.addSubnet(address, Number(bits), address.includes(':') ? 'ipv6' : 'ipv4')
}
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
function publicLookup(host, options, callback) {
  dns.lookup(host, { ...options, all: true }, (error, records) => {
    if (error) return callback(error)
    const addresses = records.filter(({ address, family }) => family === 4
      ? !reserved.check(address)
      : globalV6.check(address, 'ipv6') && !reserved.check(address, 'ipv6'))
    if (!addresses.length) return callback(new Error('邀请地址不可用。'))
    if (options.all) callback(null, addresses)
    else callback(null, addresses[0].address, addresses[0].family)
  })
}

const token = value => typeof value === 'string' && /^[\w-]{32}$/.test(value)
const memberId = value => typeof value === 'string' && /^[\w-]{12}$/.test(value)
const watchModes = new Set(['auto', 'low', 'smooth', 'hd', 'voice'])
function guestPacket(msg) {
  const { type } = msg
  switch (type) {
    case 'signal': if (memberId(msg.to)) return { type, to: msg.to, payload: msg.payload }; break
    case 'watch': if (watchModes.has(msg.mode)) return { type, mode: msg.mode }; break
    case 'mic': return { type, on: !!msg.on }
    case 'share': return { type, on: !!msg.on, sound: !!msg.sound }
    case 'leave': return { type }
  }
}

// 仅本机 /guest 入口使用。只中转访客信令，不加载对方页面，也不接受原生助手指令。
export function bridgeGuest(client) {
  let remote, id, closed = false, heartbeat
  const deadline = setTimeout(() => stop(), 11000)
  function stop(code = 1011) {
    if (closed) return
    closed = true
    clearTimeout(deadline)
    clearInterval(heartbeat)
    if (client.readyState === WebSocket.OPEN) client.close(code)
    remote?.terminate()
  }
  function forward(socket, packet) {
    if (!packet || closed) return
    if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 1024 * 1024) return stop()
    try { socket.send(JSON.stringify(packet)) } catch { stop(4000) }
  }
  function decode(data, binary) {
    if (closed) return
    if (!binary) {
      try {
        const msg = JSON.parse(data)
        if (typeof msg?.type === 'string') return msg
      } catch {}
    }
    stop(4000)
  }
  client.alive = true
  client.on('pong', () => { client.alive = true })
  client.on('error', () => { client.terminate(); stop() })
  client.on('close', () => stop())
  client.on('message', (data, binary) => {
    const msg = decode(data, binary)
    if (!msg) return
    if (remote) {
      if (id) forward(remote, guestPacket(msg))
      return
    }
    const { origin, key, name, resume, watch } = msg
    if (msg.type !== 'join' || typeof origin !== 'string' || !token(key) ||
        parseInvitation(origin + '/#' + key)?.origin !== origin ||
        typeof name !== 'string' || !name.trim() || name.length > 32 ||
        (resume != null && !token(resume))) return stop(4000)
    try {
      remote = new WebSocket('wss://' + new URL(origin).host + '/room', {
        origin, agent: false, lookup: publicLookup, followRedirects: false, rejectUnauthorized: true,
        handshakeTimeout: 9000, maxPayload: 65536, perMessageDeflate: false
      })
    } catch { return stop() }
    remote.on('error', () => stop())
    remote.on('close', code => stop(code >= 4000 && code <= 4005 ? code : 1011))
    remote.on('open', () => {
      forward(remote, { type: 'join', key, name, resume, watch: watchModes.has(watch) ? watch : 'auto' })
    })
    remote.on('message', (buf, binary) => {
      const packet = decode(buf, binary)
      if (!packet) return
      const { type } = packet
      if (!id) {
        // 0.2 才有席位恢复，0.3 才有房间名。仅旧版首次入房可以没有恢复凭证。
        const unnamed = packet.roomName === undefined
        const legacyJoin = unnamed && !resume && packet.resume === undefined && packet.resumed === undefined
        if (type !== 'ready' || packet.key !== key || !memberId(packet.id) || !Array.isArray(packet.iceServers) ||
            (!legacyJoin && !token(packet.resume)) || (!unnamed && typeof packet.roomName !== 'string')) return stop(4000)
        id = packet.id
        clearTimeout(deadline)
        let alive = true
        remote.on('pong', () => { alive = true })
        heartbeat = setInterval(() => {
          if (!alive || remote.readyState !== WebSocket.OPEN) return stop()
          alive = false
          remote.ping()
        }, 12000)
        return forward(client, {
          type, id, key, resume: packet.resume, resumed: !!resume,
          roomName: unnamed ? '游戏小队' : packet.roomName.slice(0, 48),
          iceServers: packet.iceServers, maxMembers: 6, native: false, globalPTT: false
        })
      }
      switch (type) {
        case 'roster': {
          const { members, sharer, locked } = packet
          if (!Array.isArray(members) || members.length > 6 || !members.some(m => m?.id === id) ||
              !members.every(m => memberId(m?.id) && typeof m.name === 'string' && m.name)) return stop(4000)
          forward(client, { type, publicOrigin: origin, locked: !!locked,
            sharer: members.some(m => m.id === sharer) ? sharer : null,
            members: members.map(m => ({
              id: m.id, name: m.name.slice(0, 32), host: m.id !== id && !!m.host, mic: !!m.mic,
              offline: !!m.offline, sound: !!m.sound, watch: watchModes.has(m.watch) ? m.watch : 'auto'
            }))
          })
          break
        }
        case 'joined':
        case 'occupied': forward(client, { type }); break
        case 'signal': if (memberId(packet.from)) forward(client, { type, from: packet.from, payload: packet.payload }); break
        case 'notice': if (typeof packet.text === 'string') forward(client, { type, text: packet.text.slice(0, 160) }); break
      }
    })
  })
}
