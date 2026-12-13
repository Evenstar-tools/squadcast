import { Link } from './rtc.js'
import { icon } from './icons.js'
import { profiles, allocate } from './quality.js'

const $ = id => document.getElementById(id)
let plan = new Map()
const links = new Map(), rows = new Map()
const local = location.hostname === '127.0.0.1'
let key = location.hash.slice(1)
let socket, self, members = [], sharer, owner, iceServers, limit, locked, publicOrigin
let mic, micStream, display, pendingDisplay, deaf = false, pttDown = false, context
let reconnect, attempts = 0, online = false, publishing = false
let resume, expires, restoring = false
let micRequest = 0, openingMic = false, shortcut = ''
let toastTimer, hideTimer
let globalPTT = false
const talkKey = () => globalPTT ? '右 Ctrl' : 'V'
const quality = () => profiles[$('quality').value]
const genNick = () => ['夜行松鼠','海盐汽水','极光船长','橘子星人','薄荷企鹅','月球来客'][Math.floor(Math.random()*6)] + Math.floor(Math.random()*90 + 10)
$('nickname').value = localStorage.getItem('nickname') || genNick()
$('shuffle').onclick = () => { $('nickname').value = genNick() }
$('how').onclick = () => $('help').showModal()
$('chime').checked = localStorage.getItem('chime') !== 'off'
$('chime').onchange = () => localStorage.setItem('chime', $('chime').checked ? 'on' : 'off')
for (const id of ['quality', 'budget']) {
  const saved = localStorage.getItem(id)
  if ([...$(id).options].some(o => o.value === saved)) $(id).value = saved
}
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelector('.close').onclick = () => dialog.close()
  dialog.addEventListener('click', e => {
    if (e.target !== dialog) return
    const r = dialog.getBoundingClientRect()
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close()
  })
}
function notice(message) {
  clearTimeout(toastTimer)
  $('toast').hidden = false
  $('toast').textContent = message
  toastTimer = setTimeout(() => { $('toast').hidden = true }, 4600)
}
function playJoinChime() {
  if (!context || deaf || !$('chime').checked) return
  // 两个带轻微泛音的钟声仅送往本机扬声器，不混入通话轨道。
  const start = context.currentTime + 0.01
  for (const [offset, pitch, duration] of [[0, 880, 0.38], [0.20, 659.25, 0.56]]) {
    const at = start + offset
    for (const [ratio, amplitude] of [[1, 0.12], [2.01, 0.019]]) {
      const tone = context.createOscillator()
      const volume = context.createGain()
      tone.frequency.value = pitch * ratio
      volume.gain.setValueAtTime(0, at)
      volume.gain.linearRampToValueAtTime(amplitude, at + 0.008)
      volume.gain.exponentialRampToValueAtTime(0.0001, at + duration)
      tone.connect(volume).connect(context.destination)
      tone.start(at)
      tone.stop(at + duration)
    }
  }
}
function lobby(error = '') {
  document.body.classList.remove('inRoom')
  $('lobby').hidden = $('how').hidden = false
  $('room').hidden = $('roomActions').hidden = true
  $('title').textContent = key ? '加入小队' : '开个房间'
  $('subtitle').textContent = key ? '取个昵称，和队友一起开黑。' : '共享游戏画面，和队友实时语音。'
  $('enter').disabled = !local && !key
  $('enter').querySelector('span').textContent = key ? '加入房间' : '创建房间'
  $('error').textContent = !local && !key ? '请用房主发来的完整邀请链接进入。' : error
  $('error').hidden = !$('error').textContent
  $('home').hidden = !key || !local
}
lobby()
function send(type, fields = {}) {
  if ((type === 'join' || online) && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type, ...fields }))
}
$('entry').onsubmit = e => {
  e.preventDefault()
  const name = $('nickname').value.trim()
  if (!name) { $('nickname').focus(); return }
  localStorage.setItem('nickname', name)
  if (!window.RTCPeerConnection || !window.isSecureContext) return lobby('请使用新版 Chrome 或 Edge 打开完整链接。')
  context = new AudioContext({ latencyHint: 'interactive' })
  context.resume().catch(() => {})
  $('enter').disabled = true
  $('enter').querySelector('span').textContent = '连接中…'
  $('error').hidden = true
  connect(name)
}
function connect(name) {
  const reconnecting = !!self
  const ws = socket = new WebSocket(location.origin.replace(/^http/, 'ws') + '/room')
  const deadline = setTimeout(() => ws.close(), 12000)
  ws.onopen = () => {
    if (ws === socket) send('join', { key, name, resume, watch: $('watchMode').value, owner: sessionStorage.getItem('owner-' + key) })
  }
  ws.onmessage = e => {
    if (socket !== ws) return
    const msg = JSON.parse(e.data)
    switch (msg.type) {
      case 'ready':
        clearTimeout(deadline)
        clearTimeout(expires)
        expires = null
        resume = msg.resume
        restoring = msg.resumed
        online = true
        publishing = false
        attempts = 0
        self = msg.id
        key = msg.key
        owner = msg.owner
        globalPTT = msg.globalPTT
        $('hotkeyHelp').hidden = true
        if (!reconnecting) $('ptt').checked = false
        $('pttLabel').textContent = '按住 ' + talkKey() + ' 说话'
        $('pttHelp').textContent = globalPTT ? '开麦后切到游戏也能用。仅在此模式下检测右 Ctrl。' : '需要开启麦克风，且此页面在前台。'
        if (mic && globalPTT && $('ptt').checked) send('ptt', { on: true })
        if (owner) sessionStorage.setItem('owner-' + key, owner)
        history.replaceState(null, '', '/#' + key)
        iceServers = msg.iceServers
        limit = msg.maxMembers
        document.body.classList.add('inRoom')
        $('room').hidden = $('roomActions').hidden = false
        $('lobby').hidden = $('how').hidden = true
        if (!reconnecting) setMic(true)
        else send('mic', { on: !!mic?.enabled })
        break
      case 'joined': playJoinChime(); break
      case 'hotkey':
        if (msg.state === 'toggle') {
          if (shortcut) $('mic').click()
          break
        }
        shortcut = msg.state === 'ready' ? 'Ctrl + Alt + M' : msg.state === 'ready-k' ? 'Ctrl + Alt + K' : ''
        $('hotkeyHelp').hidden = false
        $('hotkeyHelp').textContent = shortcut ? '游戏中按 ' + shortcut + ' 开关麦' : '全局快捷键不可用，请在本页按 M 开关麦。'
        refresh()
        break
      case 'roster':
        const prior = members
        members = msg.members
        publicOrigin = msg.publicOrigin
        if (publicOrigin) publishing = false
        locked = msg.locked
        sharer = msg.sharer
        if (restoring) {
          if (sharer === self && !display && !pendingDisplay) send('share', { on: false })
          if (sharer === self && display) send('share', { on: true, sound: display.getAudioTracks().some(t => t.readyState === 'live') })
          if (sharer !== self && (display || pendingDisplay)) stopDisplay(false)
        }
        if (sharer === self && pendingDisplay) {
          display = pendingDisplay
          pendingDisplay = null
          sync()
        }
        reconcile(prior)
        restoring = false
        refresh()
        break
      case 'key': if (globalPTT) push(msg.down); break
      case 'keyLost':
        setMic(false)
        notice('按键说话不可用，麦克风已关闭。')
        break
      case 'signal': links.get(msg.from)?.receive(msg.payload); break
      case 'occupied':
        stopDisplay(false)
        notice('队友已开始共享，请稍后再试。')
        break
      case 'notice': notice(msg.text); break
      case 'publishFailed':
        publishing = false
        $('tunnelError').textContent = msg.text
        $('tunnelError').hidden = false
        inviteState()
        if (!$('inviteBox').open) notice(msg.text)
        break
    }
  }
  ws.onclose = e => {
    clearTimeout(deadline)
    if (socket !== ws) return
    online = false
    shortcut = ''
    $('hotkeyHelp').hidden = true
    push(false)
    const errors = {
      4000: '请求异常，请重新加入。', 4001: '房间已关闭或邀请已失效。',
      4002: '房间已锁定，请房主解锁后再试。', 4003: '房间已满。', 4004: '房主已在其他页面进入。',
      4005: '重连资格已过期，请重新加入房间。'
    }
    if (errors[e.code] || !self) {
      finish(errors[e.code] || '暂时连不上房间，请检查网络和启动窗口。')
      return
    }
    // 信令短断与媒体断开分开处理。原采集和直连有明确的最长保留时间。
    expires ??= setTimeout(() => finish('重连超时，已停止共享和语音。请重新加入。'), 30000)
    refresh()
    reconnect = setTimeout(() => connect(name), Math.min(4000, 600 * ++attempts))
  }
}
function removeLinks() {
  for (const link of links.values()) link.close()
  links.clear()
  for (const row of rows.values()) clearMeter(row)
  rows.clear()
  $('members').replaceChildren()
}
function finish(error) {
  ++micRequest
  openingMic = false
  shortcut = ''
  $('device').disabled = false
  clearTimeout(reconnect)
  clearTimeout(expires)
  clearTimeout(hideTimer)
  clearTimeout(toastTimer)
  resume = expires = null
  restoring = false
  if (!error) send('leave')
  online = false
  socket?.close()
  socket = null
  stopDisplay(false)
  release(micStream)
  mic = micStream = null
  removeLinks()
  context?.close()
  context = null
  document.querySelectorAll('dialog[open]').forEach(d => d.close())
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
  if (!error && local) {
    sessionStorage.removeItem('owner-' + key)
    key = ''
    history.replaceState(null, '', '/')
  }
  self = owner = publicOrigin = sharer = null
  plan.clear()
  $('networkStats').replaceChildren()
  $('watchMode').value = 'auto'
  deaf = pttDown = publishing = false
  members = []
  attempts = 0
  $('toast').hidden = true
  $('tunnelError').hidden = true
  $('screen').srcObject = null
  lobby(error)
}
$('leave').onclick = () => finish()
window.addEventListener('pagehide', () => {
  if (self && !owner) send('leave')
  if (socket) finish('已断开连接，请重新加入。')
})
function tracks(id) {
  if (id && !plan.has(id)) return { voice: mic, video: null, game: null }
  return { voice: mic, video: display?.getVideoTracks()[0], game: display?.getAudioTracks()[0] }
}
function sync() { for (const link of links.values()) link.sync() }
function updatePlan() {
  plan = allocate(quality(), members.filter(m => m.id !== self && (!m.offline || links.has(m.id))), Number($('budget').value) * 1e6)
}
function reconcile(prior) {
  updatePlan()
  for (const [id, row] of rows) {
    if (members.some(m => m.id === id)) continue
    clearMeter(row)
    row.el.remove()
    rows.delete(id)
    links.get(id)?.close()
    links.delete(id)
  }
  const index = members.findIndex(m => m.id === self)
  members.forEach((m, i) => {
    if (!rows.has(m.id)) addRow(m)
    if (m.id !== self && !m.offline && !links.has(m.id)) {
      links.set(m.id, new Link(m.id, i > index, {
        iceServers, tracks: () => tracks(m.id), quality: () => plan.get(m.id) || quality(), refresh,
        signal: (to, payload) => send('signal', { to, payload }),
      }))
    } else if (m.id !== self && !m.offline && (restoring || prior.find(p => p.id === m.id)?.offline)) {
      const link = links.get(m.id)
      if (link.pc.connectionState !== 'connected' || link.pc.signalingState !== 'stable') link.reconnect()
    }
  })
  if (restoring || (display && (prior.length !== members.length || members.some((m, i) =>
    m.id !== prior[i]?.id || m.watch !== prior[i]?.watch || m.offline !== prior[i]?.offline)))) sync()
}
function addRow(m) {
  const el = document.createElement('div')
  el.className = 'member'
  el.innerHTML = '<span class="avatar"></span><div class="identity"><b></b><small></small><input type="range" min="0" max="100" value="100" hidden></div><i class="micIcon"></i><button hidden class="square" title="重新连接"><i></i></button>'
  const get = selector => el.querySelector(selector)
  get('.avatar').textContent = Array.from(m.name)[0].toUpperCase()
  get('b').textContent = m.name + (m.id === self ? '（你）' : '')
  get('b').title = m.name
  if (m.id === self) {
    const hint = document.createElement('small')
    hint.className = 'micShortcut'
    get('.identity').append(hint)
  }
  const volume = get('input')
  volume.setAttribute('aria-label', m.name + ' 的音量')
  volume.oninput = () => { volume.title = volume.value + '%'; playback() }
  icon(get('button i'), 'retry')
  get('button').onclick = () => links.get(m.id)?.reconnect()
  rows.set(m.id, { el, volume, label: get('small'), retry: get('button'), icon: get('.micIcon') })
  $('members').append(el)
}
function clearMeter(row) {
  row.meter?.disconnect()
  row.analyser?.disconnect()
  row.meter?.context.close()
  row.meter = row.analyser = row.samples = null
  row.el.classList.remove('speaking')
}
function meter(row, stream) {
  if (!context || !stream || row.meter?.mediaStream === stream) return
  clearMeter(row)
  // 麦克风的采样器随本次采集关闭。提示音使用房间自己的上下文。
  const input = new AudioContext({ latencyHint: 'interactive' })
  row.meter = input.createMediaStreamSource(stream)
  row.analyser = input.createAnalyser()
  row.analyser.fftSize = 512
  row.samples = new Float32Array(512)
  row.meter.connect(row.analyser)
}
setInterval(() => {
  for (const [id, row] of rows) {
    if (row.icon.classList.contains('off')) continue
    if (id !== self) {
      row.el.classList.toggle('speaking', !!links.get(id)?.speaking())
      continue
    }
    if (!row.analyser) continue
    row.analyser.getFloatTimeDomainData(row.samples)
    const speaking = row.samples.some(v => Math.abs(v) > 0.038)
    row.el.classList.toggle('speaking', speaking)
  }
}, 100)
function memberState() {
  let failed = false
  for (const m of members) {
    const row = rows.get(m.id)
    const link = links.get(m.id)
    const mine = m.id === self
    const state = link?.pc.connectionState
    const broken = ['failed', 'disconnected'].includes(state)
    failed ||= broken && !m.offline && online
    const details = []
    if (m.host) details.push('房主')
    if (m.id === sharer) details.push('正在共享')
    if (mine) details.push(mic?.enabled ? '已开麦' : openingMic ? '等待麦克风授权' : mic && $('ptt').checked ? '按住 ' + talkKey() + ' 说话' : '已关麦')
    else if (m.offline) details.push('正在重连')
    else if (broken) details.push('连接中断')
    else if (state !== 'connected') details.push('连接中…')
    else {
      if (m.watch === 'voice' && m.id !== sharer) details.push('仅语音')
      if (link.statsNow?.relay) details.push('中继')
      if (link.statsNow?.rtt != null) details.push(link.statsNow.rtt + ' ms')
      else if (!link.statsNow?.relay) details.push('已连接')
    }
    row.label.textContent = details.join(' · ')
    if (mine) row.el.querySelector('.micShortcut').textContent = shortcut ? shortcut + ' 开关麦' : '本页按 M 开关麦'
    row.label.title = '毫秒数为网络往返时间，不含画面采集和编解码'
    row.retry.hidden = !broken || m.offline || !online
    row.volume.hidden = mine || !m.mic
    const on = mine ? mic?.enabled : m.mic
    icon(row.icon, on ? 'mic' : 'micOff')
    row.icon.classList.toggle('off', !on)
    if (mine && on) meter(row, micStream)
    if (mine && !mic && row.meter) clearMeter(row)
    if (!on) row.el.classList.remove('speaking')
  }
  $('networkHint').hidden = !failed
  $('network').classList.toggle('warn', failed || !online)
}
function playback() {
  $('listen').hidden = true
  for (const m of members) {
    const link = links.get(m.id)
    if (!link) continue
    for (const [key, el] of Object.entries(link.audio)) {
      const game = key === 'game'
      el.volume = Number((game ? $('gameVol') : rows.get(m.id).volume).value) / 100
      // 语音由发送端直接禁用轨道，避免等待房间状态同步而丢掉按键说话的开头。
      el.muted = deaf || (game && (sharer !== m.id || !m.sound || $('watchMode').value === 'voice'))
      if (!el.muted && el.paused) {
        el.play().catch(() => { if (el.isConnected && !el.muted) $('listen').hidden = false })
      }
    }
  }
}
$('listen').onclick = () => { context.resume(); playback() }
$('gameVol').oninput = playback
function button(id, symbol, label, title = label) {
  const el = $(id)
  icon(el.querySelector('i'), symbol)
  el.querySelector('span').textContent = label
  el.title = title
  el.setAttribute('aria-label', label)
}
function refresh() {
  if (!self) return
  const mine = sharer === self
  const streamer = members.find(m => m.id === sharer)
  const voiceOnly = !mine && $('watchMode').value === 'voice'
  const remote = links.get(sharer)
  $('status').textContent = !online ? '重连中…' : locked ? '已锁房' : publicOrigin ? '已联网' : '仅本机'
  $('status').classList.toggle('warn', !online)
  $('lock').hidden = !owner
  $('lock').disabled = !online
  $('watchChoice').hidden = mine
  $('watchMode').disabled = !online
  $('viewers').hidden = !mine
  $('lock').title = locked ? '解锁房间' : '锁定房间'
  icon($('lock').firstElementChild, locked ? 'lock' : 'unlock')
  $('count').textContent = members.length + ' / ' + limit
  $('solo').hidden = members.length > 1
  $('invite').disabled = $('inviteAgain').disabled = !online
  $('leave').title = owner ? '结束房间，所有队友将离开' : '离开房间'
  $('leave').querySelector('span').textContent = owner ? '结束房间' : '离开'
  const micLabel = !mic ? (openingMic ? '取消开麦' : '开麦') : $('ptt').checked ? (pttDown ? '说话中' : '按 ' + talkKey() + ' 说话') : '关麦'
  button('mic', mic?.enabled ? 'mic' : 'micOff', micLabel, micLabel + (shortcut ? '（M / ' + shortcut + '）' : '（M）'))
  $('mic').classList.toggle('active', !!mic)
  button('deafen', deaf ? 'mute' : 'headphones', deaf ? '恢复收听' : '静音收听', deaf ? '恢复收听 (D)' : '关闭收听，麦克风不变 (D)')
  $('deafen').classList.toggle('danger', deaf)
  button('share', mine ? 'stop' : 'share', mine ? '停止共享' : sharer ? '队友共享中' : '共享屏幕')
  $('share').classList.toggle('danger', mine)
  $('share').disabled = (!online && !mine) || !!pendingDisplay || (!!sharer && !mine)
  const stream = mine ? display : voiceOnly ? null : remote?.streams.video
  const video = $('screen')
  if (video.srcObject !== (stream || null)) {
    video.srcObject = stream || null
    $('info').textContent = ''
    if (stream) video.play().catch(() => {})
  }
  const playing = !!stream && video.readyState >= 2 && video.videoWidth > 0
  video.hidden = $('watch').hidden = $('liveBar').hidden = !playing
  $('stage').classList.toggle('playing', playing)
  $('empty').hidden = playing
  $('emptyTitle').textContent = !online ? '正在重新连接…' : voiceOnly ? '仅语音' : sharer ? '正在接收画面…' : '房间已就绪'
  $('emptyHint').textContent = !online ? '正在尝试保留通话，30 秒内自动重连'
    : voiceOnly ? (streamer ? streamer.name + ' 正在共享，切换观看模式即可观看' : '不接收画面和游戏声音，仍可和队友聊天')
    : sharer ? (streamer?.name || '队友') + ' 正在共享' : '共享游戏窗口，或只和队友语音聊天'
  $('streamer').textContent = mine ? '你正在共享' : streamer?.name || ''
  $('gameControl').hidden = mine || !streamer?.sound
  $('noSound').hidden = !mine && !!streamer?.sound
  $('noSound').textContent = streamer?.sound ? '已共享声音' : '未共享声音'
  if (!stream && document.fullscreenElement) document.exitFullscreen().catch(() => {})
  memberState()
  if ($('networkBox').open) diagnostics()
  playback()
  inviteState()
  bandwidth()
}
$('screen').onplaying = refresh
$('screen').onloadeddata = refresh
$('screen').ondblclick = () => $('full').click()
$('full').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else if ($('stage').requestFullscreen) await $('stage').requestFullscreen()
    else $('screen').webkitEnterFullscreen()
  } catch { notice('此浏览器不支持全屏播放。') }
}
$('pip').hidden = !document.pictureInPictureEnabled
$('pip').onclick = async () => {
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture()
    else await $('screen').requestPictureInPicture()
  } catch { notice('当前画面无法进入画中画。') }
}
$('stage').onpointermove = () => {
  $('stage').classList.remove('idle')
  clearTimeout(hideTimer)
  hideTimer = setTimeout(() => { if (!$('screen').hidden) $('stage').classList.add('idle') }, 2500)
}
function diagnostics() {
  const panel = $('networkStats')
  panel.replaceChildren()
  if (members.length < 2) panel.textContent = '队友加入后，这里会显示每条连接的实时数据。'
  const metric = (n, unit) => Number.isFinite(n) ? n + ' ' + unit : '—'
  for (const m of members) {
    if (m.id === self) continue
    const link = links.get(m.id)
    const s = link?.statsNow || {}
    const connected = link?.pc.connectionState === 'connected'
    const item = document.createElement('section')
    const title = document.createElement('h3')
    const route = document.createElement('small')
    title.textContent = m.name
    route.textContent = m.offline || !online ? '信令重连中' : !connected ? '等待连接'
      : s.relay == null ? '采样中' : (s.relay ? '中继' : '直连') + ' · ' + metric(s.rtt, 'ms')
    title.append(route)
    item.append(title)
    function line(text, warning = false) {
      const el = document.createElement('p')
      if (warning) el.className = 'warn'
      el.textContent = text
      item.append(el)
    }
    if (!connected) {
      line(m.offline ? '为队友保留席位中' : '若长时间未连接，请尝试重连或检查中继配置。', true)
    } else {
      line('丢包 ' + metric(s.loss, '%') + '　抖动 ' + metric(s.jitter, 'ms'))
      const sending = sharer === self && plan.has(m.id)
      if (sending) {
        line('发送 ' + metric(s.sendKbps, 'kbps') + '　上限 ' + metric(s.capKbps, 'kbps'))
        line('帧率 ' + metric(s.sendFps, 'fps') + '　编码 ' + metric(s.encodeMs, 'ms'))
      } else if (sharer === m.id && $('watchMode').value !== 'voice') {
        line('接收 ' + metric(s.recvKbps, 'kbps') + '　帧率 ' + metric(s.fps, 'fps') + '　解码 ' + metric(s.decodeMs, 'ms'))
      } else line('当前仅传输语音')
      if (sending && s.reason === 'cpu') line('编码受限，可降低共享画质。', true)
      else if (s.loss >= 5 || (sending && s.reason === 'bandwidth')) line('网络受限，建议降低画质或减少其他上传。', true)
      else if (s.decodeMs > 1000 / (s.fps || 30)) line('解码较慢，可切到流畅或省流。', true)
    }
    panel.append(item)
  }
}
$('network').onclick = () => { diagnostics(); $('networkBox').showModal() }
$('watchMode').onchange = () => {
  send('watch', { mode: $('watchMode').value })
  refresh()
}
let sampling = false
setInterval(async () => {
  if (!self || sampling) return
  sampling = true
  try {
    await Promise.allSettled([...links.values()].map(async link => { link.statsNow = await link.stats() }))
  } finally { sampling = false }
  if (!self) return
  memberState()
  if ($('networkBox').open) diagnostics()
  const video = $('screen')
  if (video.hidden) return
  const fps = links.get(sharer)?.statsNow?.fps
  $('info').textContent = video.videoWidth + ' × ' + video.videoHeight + (fps == null ? '' : ' · ' + fps + ' fps')
}, 1800)
function inviteState() {
  $('online').hidden = !!publicOrigin || !owner || locked
  $('urlRow').hidden = !publicOrigin || locked
  $('localCopy').hidden = !local || !!publicOrigin || locked
  $('publish').disabled = publishing
  $('publish').textContent = publishing ? '正在连接临时入口…' : '生成异地链接'
  $('inviteHint').textContent = locked ? '房间已锁定。解锁后队友才能加入。'
    : publicOrigin ? '将链接发给信任的队友。对方用浏览器打开即可加入，无需安装。'
    : owner ? '目前仅限本机。生成异地链接后，队友可以从其他网络加入，房间结束后链接失效。' : '请房主生成异地链接。'
  $('address').value = publicOrigin ? publicOrigin + '/#' + key : ''
}
$('invite').onclick = $('inviteAgain').onclick = () => { inviteState(); $('inviteBox').showModal() }
$('publish').onclick = () => {
  publishing = true
  $('tunnelError').hidden = true
  inviteState()
  send('publish')
}
$('lock').onclick = () => send('lock', { on: !locked })
async function copy(value) {
  try {
    await navigator.clipboard.writeText(value)
    $('inviteBox').close()
    notice(publicOrigin ? '邀请链接已复制' : '已复制本机链接，可在新标签页测试')
  } catch {
    $('urlRow').hidden = false
    $('address').value = value
    $('address').select()
    $('inviteHint').textContent = '请手动复制下方链接。'
  }
}
$('copy').onclick = () => copy($('address').value)
$('localCopy').onclick = () => copy(location.href)

function bandwidth() {
  const max = [...plan.values()].reduce((sum, p) => sum + p.bitrate, 0) / 1e6
  $('viewers').textContent = plan.size ? plan.size + ' 人观看 · 上限 ' + Number(max.toFixed(2)) + ' Mbps' : '暂无观众，未发送画面'
  $('bandwidth').textContent = '共享时按观看人数分配，网络拥堵时单独降档。请为语音和游戏留出上行带宽。'
}
$('budget').onchange = () => {
  localStorage.setItem('budget', $('budget').value)
  updatePlan()
  bandwidth()
  if (display) sync()
}
function constraints() {
  const { width, height, fps } = quality()
  return { width: { ideal: width, max: width }, height: { ideal: height, max: height }, frameRate: { ideal: fps, max: fps } }
}
function release(stream) {
  for (const track of stream?.getTracks() || []) {
    track.onended = null
    track.stop()
  }
}
function stopDisplay(announce = true) {
  release(pendingDisplay)
  release(display)
  display = pendingDisplay = null
  if (!online && sharer === self) sharer = null
  if (announce) send('share', { on: false })
  sync()
  refresh()
}
$('share').onclick = async () => {
  if (display) return stopDisplay()
  if (!navigator.mediaDevices?.getDisplayMedia) return notice('请用电脑上的 Chrome 或 Edge 共享游戏窗口。')
  const current = self
  $('share').disabled = true
  try {
    const { width, height, fps } = quality()
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: fps, width, height }, audio: true, selfBrowserSurface: 'exclude', systemAudio: 'include',
    })
    if (current !== self || !online || sharer) { release(stream); return }
    const [track] = stream.getVideoTracks()
    track.contentHint = 'motion'
    track.onended = () => { if (display === stream || pendingDisplay === stream) stopDisplay() }
    await track.applyConstraints(constraints()).catch(() => {})
    if (current !== self || !online || sharer || track.readyState !== 'live') { release(stream); return }
    pendingDisplay = stream
    const [audio] = stream.getAudioTracks()
    if (audio) audio.onended = () => {
      if (display === stream) send('share', { on: true, sound: false })
    }
    send('share', { on: true, sound: !!audio })
  } catch (err) {
    notice(err.name === 'NotAllowedError' ? '没有共享任何画面。' : '无法捕获画面，请检查权限或将游戏改为无边框窗口。')
  } finally { refresh() }
}
$('quality').onchange = async () => {
  localStorage.setItem('quality', $('quality').value)
  updatePlan()
  bandwidth()
  if (display) {
    try { await tracks().video.applyConstraints(constraints()) }
    catch { $('bandwidth').textContent = '当前画面无法切换，请停止后重新共享。' }
    sync()
  }
}
async function listDevices() {
  const select = $('device')
  const active = select.value
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => [])
  select.replaceChildren(new Option('系统默认麦克风', ''))
  for (const d of devices) {
    if (d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.label) select.add(new Option(d.label, d.deviceId))
  }
  select.value = [...select.options].some(o => o.value === active) ? active : ''
}
$('settings').onclick = () => { listDevices(); $('settingsBox').showModal() }
function micState() {
  if (mic) mic.enabled = !$('ptt').checked || pttDown
  send('mic', { on: !!mic?.enabled })
  refresh()
}
async function setMic(on) {
  const current = ++micRequest
  openingMic = $('device').disabled = on
  const prev = micStream
  try {
    if (on) {
      refresh()
      const deviceId = $('device').value
      const stream = await navigator.mediaDevices.getUserMedia({ audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1
      } })
      if (current !== micRequest) { release(stream); return }
      micStream = stream
      mic = stream.getAudioTracks()[0]
      mic.onended = () => {
        if (mic !== stream.getAudioTracks()[0]) return
        setMic(false)
        $('device').value = ''
        listDevices()
        notice('麦克风已断开。请检查设备，按 M 使用默认麦克风。')
      }
      listDevices()
    } else mic = micStream = null
    release(prev)
    if (!mic) pttDown = false
    if (globalPTT && $('ptt').checked) send('ptt', { on: !!mic })
    micState()
    sync()
  } catch {
    if (current !== micRequest) return
    if ($('settingsBox').open) $('settingsBox').close()
    notice(prev ? '切换失败，已保留原麦克风。' : '当前已关麦。请检查麦克风权限和设备，再点「开麦」。')
    $('device').value = prev?.getAudioTracks()[0]?.getSettings().deviceId || ''
  } finally {
    if (current === micRequest) {
      openingMic = $('device').disabled = false
      refresh()
    }
  }
}
$('mic').onclick = () => setMic(!mic && !openingMic)
$('device').onchange = () => { if (mic) setMic(true) }
navigator.mediaDevices?.addEventListener('devicechange', () => { if (self) listDevices() })
$('deafen').onclick = () => { deaf = !deaf; refresh() }
$('ptt').onchange = () => {
  pttDown = false
  if (globalPTT && mic) send('ptt', { on: $('ptt').checked })
  micState()
}
function push(down) {
  if (!mic || !$('ptt').checked || pttDown === down) return
  pttDown = down
  micState()
}
window.addEventListener('keydown', e => {
  if (!self || e.repeat || e.ctrlKey || e.altKey || e.metaKey || document.querySelector('dialog[open]')) return
  if (e.code === 'KeyV' && !globalPTT) push(true)
  else if (e.code === 'KeyM') $('mic').click()
  else if (e.code === 'KeyD') $('deafen').click()
  else if (e.code === 'KeyF' && !$('screen').hidden) $('full').click()
})
window.addEventListener('keyup', e => { if (e.code === 'KeyV' && !globalPTT) push(false) })
window.addEventListener('blur', () => { if (!globalPTT) push(false) })
