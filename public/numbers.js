import { verifyRoom } from './verify-room.js'

export const joinPage = 'https://evenstar-tools.github.io/squadcast/'
export function parseCode(value) {
  const raw = value.trim()
  const digits = (raw.startsWith(joinPage + '#') ? raw.slice(joinPage.length + 1) : raw).replace(/[\s-]/g, '')
  return /^\d{12}$/.test(digits) ? digits : ''
}
export const labelCode = code => code.replace(/(\d{4})(?=\d)/g, '$1 ')

// 只让发现服务看到派生的 Peer ID。房间和语音仍由房主及各成员直接连接。
async function address(code) {
  const data = new TextEncoder().encode('SquadCast discovery v1\n' + code)
  const id = await crypto.subtle.digest('SHA-256', data)
  return 'squadcast-' + Array.from(new Uint8Array(id).slice(0, 20), b => b.toString(16).padStart(2, '0')).join('')
}
const stun = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }]
function peer(id, iceServers = stun) {
  return new window.Peer(id, {
    host: '0.peerjs.com', port: 443, secure: true, debug: 0,
    config: { iceServers, sdpSemantics: 'unified-plan' }
  })
}
function decode(raw) {
  if (typeof raw !== 'string' || raw.length > 65536) return
  try { return JSON.parse(raw) } catch {}
}

// 每条已建立的访客数据通道只对应一个无房主权限的本机套接字。
function bridge(channel, code, key, release) {
  let socket, done = false
  const timeout = setTimeout(() => end(4000), 18000)
  function end(reason) {
    if (done) return
    done = true
    release()
    clearTimeout(timeout)
    if (reason && channel.open) channel.send(JSON.stringify({ type: 'closed', code: reason }))
    socket?.close()
    channel.close()
  }
  channel.on('close', () => end())
  channel.on('error', () => end())
  channel.on('data', raw => {
    if (done) return
    if (!socket) {
      const message = decode(raw)
      if (message?.type !== 'prove' || typeof message.nonce !== 'string') return end(4000)
      socket = new WebSocket(location.origin.replace(/^http/, 'ws') + '/number')
      socket.onopen = () => socket.send(JSON.stringify({ type: 'prove', key, code, nonce: message.nonce }))
      socket.onmessage = event => {
        if (!channel.open || channel.bufferSize > 64) return end()
        if (decode(event.data)?.type === 'ready') clearTimeout(timeout)
        channel.send(event.data)
      }
      socket.onclose = event => end(event.code)
    } else {
      if (typeof raw !== 'string' || raw.length > 65536 || socket.readyState !== 1 ||
          socket.bufferedAmount > 1048576) return end(4000)
      socket.send(raw)
    }
  })
  return () => end(4001)
}

export function hostNumber(code, key, iceServers, status) {
  const clients = new Set()
  let node, timer, closed = false, retries = 0
  function retry() {
    if (closed || timer) return
    status('waiting')
    timer = setTimeout(() => {
      timer = null
      if (!node || node.destroyed) start()
      else if (node.disconnected) {
        try { node.reconnect() } catch { retry() }
      }
    }, Math.min(30000, 1500 * 2 ** Math.min(retries++, 5)))
  }
  async function start() {
    const id = await address(code)
    if (closed) return
    const current = node = peer(id, iceServers)
    current.on('open', () => {
      if (closed || current !== node) return
      clearTimeout(timer)
      timer = null
      retries = 0
      status('ready')
    })
    current.on('connection', channel => {
      if (closed || clients.size >= 10 || channel.serialization !== 'raw') return channel.close()
      const stop = bridge(channel, code, key, () => clients.delete(stop))
      clients.add(stop)
    })
    current.on('call', call => call.close())
    current.on('disconnected', retry)
    current.on('close', retry)
    current.on('error', () => { if (!current.open) retry() })
  }
  start()
  return () => {
    closed = true
    clearTimeout(timer)
    for (const stop of clients) stop()
    node?.destroy()
  }
}

// 与已有信令保持相同接口。验证通过前不发送昵称、重连凭证，也不启用麦克风。
export function joinNumber(code) {
  let node, channel, verified = false, joined = false
  const nonce = crypto.randomUUID()
  const socket = {
    readyState: 0,
    send(raw) {
      if (channel?.open && socket.readyState === 1) channel.send(raw)
    },
    close(reason = 1000) {
      if (socket.readyState === 3) return
      socket.readyState = 3
      node?.destroy()
      socket.onclose?.({ code: reason })
    }
  }
  address(code).then(id => {
    if (socket.readyState === 3) return
    node = peer('squadguest-' + crypto.randomUUID())
    node.on('error', err => {
      if (!channel?.open) socket.close(err.type === 'peer-unavailable' ? 4008 : 1011)
    })
    node.on('open', () => {
      if (channel || socket.readyState === 3) return
      channel = node.connect(id, { serialization: 'raw', reliable: true })
      channel.on('error', () => socket.close(1011))
      channel.on('close', () => socket.close(1011))
      channel.on('open', () => channel.send(JSON.stringify({ type: 'prove', nonce })))
      channel.on('data', async raw => {
        const msg = decode(raw)
        if (!msg || socket.readyState === 3) return socket.close(4000)
        if (msg.type === 'closed') return socket.close(msg.code)
        if (!verified) {
          if (msg.type !== 'proof' || !await verifyRoom(code, nonce, msg.proof)) return socket.close(4006)
          if (socket.readyState !== 0) return
          verified = true
          socket.readyState = 1
          socket.onopen()
          return
        }
        if (msg.type === 'ready') {
          if (joined || msg.key !== code || !Array.isArray(msg.iceServers) || typeof msg.roomName !== 'string') return socket.close(4000)
          joined = true
          delete msg.owner
          delete msg.code
          msg.native = false
        } else if (!joined) return socket.close(4000)
        else if (msg.type === 'roster') {
          if (!Array.isArray(msg.members) || msg.members.length > 6) return socket.close(4000)
          msg.publicOrigin = null
        } else if (!['joined', 'signal', 'occupied', 'notice'].includes(msg.type)) return
        socket.onmessage({ data: JSON.stringify(msg) })
      })
    })
  }).catch(() => socket.close(1011))
  return socket
}
