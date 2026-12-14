import { Link } from './rtc.js'
import { icon } from './icons.js'
import { profiles, allocate } from './quality.js'
import { getRooms, forgetRoom, saveRoom, restoreControl, rememberControl } from './preferences.js'
import { setupKeys, combination, vkOf } from './shortcuts.js'
import { prepareVoice, createVoice, thresholdLevel } from './voice.js'
import { parseInvitation } from './invitation.js'
import { hostNumber, joinNumber, joinPage, parseCode, labelCode } from './numbers.js'

const $ = id => document.getElementById(id)
let plan = new Map()
const links = new Map(), rows = new Map()
const guestSite = !!document.querySelector('meta[name="squadcast-mode"][content="guest"]')
const local = !guestSite && location.hostname === '127.0.0.1'
const readKey = () => guestSite ? parseCode(location.hash.slice(1)) : location.hash.slice(1)
let key = readKey()
let joining = guestSite && !key, destination, copyOnReady = false
let code = '', codeState, stopHost, legacyInvite = false
function addressBar(value = '') {
  history.replaceState(null, '', location.pathname + (value ? '#' + value : ''))
}
let socket, self, members = [], sharer, owner, iceServers, limit, locked, publicOrigin
let mic, micStream, display, pendingDisplay, deaf = false, pttDown = false, context
let reconnect, attempts = 0, online = false, publishing = false
let resume, expires, restoring = false
let micRequest = 0, openingMic = false, shortcut = ''
let toastTimer, hideTimer
let globalPTT = false, activeRoom = null, voice, monitor, lastOverlay
const keys = setupKeys(changeKey)
const talkKey = () => keys.name(globalPTT ? 'nativeTalk' : 'talk')
const quality = () => profiles[$('quality').value]
const genNick = () => ['夜行松鼠','海盐汽水','极光船长','橘子星人','薄荷企鹅','月球来客'][Math.floor(Math.random()*6)] + Math.floor(Math.random()*90 + 10)
let nickname = localStorage.getItem('nickname') || genNick()
let roomName = localStorage.getItem('roomName') ?? getRooms().find(r => r.host)?.name ?? ''
const displayName = $('profileButton').querySelector('span')
displayName.textContent = nickname
$('profileButton').onclick = () => {
  $('nickname').value = nickname
  $('roomName').value = roomName
  $('profile').showModal()
  $('nickname').select()
}
$('editProfile').onsubmit = e => {
  e.preventDefault()
  nickname = $('nickname').value.trim() || genNick()
  displayName.textContent = nickname
  localStorage.setItem('nickname', nickname)
  if (!$('roomField').hidden) {
    roomName = $('roomName').value.trim()
    localStorage.setItem('roomName', roomName)
  }
  $('profile').close()
}
$('shuffle').onclick = () => { $('nickname').value = genNick() }
$('how').onclick = () => $('help').showModal()
for (const id of ['chime', 'micChime']) {
  const control = $(id)
  control.checked = localStorage.getItem(id) !== 'off'
  control.onchange = () => localStorage.setItem(id, control.checked ? 'on' : 'off')
}
for (const id of ['quality', 'budget']) {
  const saved = localStorage.getItem(id)
  if ([...$(id).options].some(o => o.value === saved)) $(id).value = saved
}
for (const id of ['noise','echo','autoGain','threshold','gain','overlay','corner','opacity']) restoreControl($(id))
const roomSettings = ['watchMode','quality','budget','gameVol']
function rememberRoom() {
  if (!activeRoom) return
  const { value: watch } = $('watchMode')
  activeRoom = saveRoom(activeRoom, { watch, quality: $('quality').value, budget: $('budget').value, gameVol: $('gameVol').value })
}
function restoreRoom(room) {
  if (!room) return
  for (const id of roomSettings) {
    const el = $(id)
    const value = room[id === 'watchMode' ? 'watch' : id]
    if (el.type === 'range' || [...el.options].some(o => o.value === value)) el.value = value
  }
}
for (const id of roomSettings) $(id).addEventListener('change', rememberRoom)
function recentRooms() {
  const rooms = getRooms()
  $('recent').hidden = !rooms.length
  $('roomList').replaceChildren()
  for (const room of rooms) {
    const row = document.createElement('article')
    const name = document.createElement('strong')
    name.textContent = room.name + (parseCode(room.key || '') ? ' · ' + labelCode(room.key) : '')
    const select = document.createElement('button')
    select.textContent = room.host ? '重新开房' : '加入房间'
    select.onclick = () => {
      key = room.key || ''
      destination = room.origin
      joining = false
      if (room.host) roomName = room.name
      $('rememberInvite').checked = !room.host
      addressBar(destination ? '' : key)
      $('recentBox').close()
      lobby()
      $('entry').requestSubmit()
    }
    const remove = document.createElement('button')
    remove.className = 'square'
    remove.textContent = '×'
    remove.setAttribute('aria-label', '移除' + room.name)
    remove.onclick = () => {
      forgetRoom(room)
      if (room.key === key && room.origin === destination) $('rememberInvite').checked = false
      if (room.host && room.name === roomName) {
        roomName = ''
        localStorage.removeItem('roomName')
      }
      recentRooms()
    }
    row.append(name, select, remove)
    $('roomList').append(row)
  }
  if (!rooms.length) $('recentBox').close()
}
$('recent').onclick = () => { recentRooms(); if (!$('recent').hidden) $('recentBox').showModal() }
$('clearRooms').onclick = () => {
  forgetRoom()
  $('rememberInvite').checked = false
  roomName = ''
  localStorage.removeItem('roomName')
  recentRooms()
}
$('rememberInvite').checked = !!key && getRooms().some(r => !r.origin && r.key === key)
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
function playChime(setting, notes, level = 0.12) {
  if (!context || context.state === 'closed' || deaf || !$(setting).checked) return
  // 提示音送到本机选择的输出设备，独立于麦克风处理和发送轨道。
  const start = context.currentTime + 0.01
  for (const [offset, pitch, duration] of notes) {
    const at = start + offset
    for (const [ratio, amplitude] of [[1, level], [2.01, level * 0.16]]) {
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
  const guest = joining || !!key || !local
  document.body.classList.remove('inRoom')
  $('lobby').hidden = $('lobbyTools').hidden = false
  $('roomTitle').hidden = $('roomCode').hidden = true
  $('roomField').hidden = guest
  rememberLabel()
  $('rememberField').hidden = !guest || (!joining && !!sessionStorage.getItem('owner-' + key))
  recentRooms()
  $('room').hidden = $('roomActions').hidden = true
  $('title').textContent = guest ? '加入小队' : '一起开黑'
  $('subtitle').textContent = joining ? '房主开房后，用原来的号码就能加入。' : guest ? (parseCode(key) ? '房间号 ' + labelCode(key) : '和队友一起语音、看游戏画面。') : '实时语音，分享游戏画面。'
  $('entry').classList.toggle('joining', guest)
  $('linkField').hidden = !joining
  $('join').hidden = guest
  $('join').disabled = $('profileButton').disabled = $('recent').disabled = false
  $('joinLink').disabled = $('rememberInvite').disabled = false
  $('enter').disabled = !local && !key && !guestSite
  button('enter', guest ? 'arrow' : 'plus', guest ? '加入房间' : '创建房间')
  $('error').textContent = !local && !key && !guestSite ? '请用房主发来的完整邀请链接进入。' : error
  $('error').hidden = !$('error').textContent
  $('home').hidden = guestSite ? !key : !guest || !local
}
function rememberLabel() {
  const fixed = joining ? !$('joinLink').value.includes('://') || parseCode($('joinLink').value) : parseCode(key)
  $('rememberLabel').textContent = fixed ? '在此设备记住房间号' : '在此设备保存邀请 24 小时'
}
$('joinLink').oninput = rememberLabel
lobby()
$('join').onclick = () => {
  joining = true
  lobby()
  $('joinLink').focus()
}
$('home').onclick = () => {
  if (socket) return finish()
  key = ''
  joining = guestSite
  destination = undefined
  $('joinLink').value = ''
  $('rememberInvite').checked = false
  addressBar()
  lobby()
}
window.addEventListener('paste', e => {
  if (!local || joining || key || socket || document.querySelector('dialog[open]')) return
  const value = e.clipboardData?.getData('text')?.trim()
  if (!parseCode(value || '') && !parseInvitation(value, location.origin)) return
  e.preventDefault()
  $('join').click()
  $('joinLink').value = value
  rememberLabel()
})
window.addEventListener('hashchange', () => {
  if (self || socket) return
  destination = undefined
  key = readKey()
  joining = guestSite && !key
  $('rememberInvite').checked = !!key && getRooms().some(r => !r.origin && r.key === key)
  lobby()
})
function send(type, fields = {}) {
  if ((type === 'join' || online) && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type, ...fields }))
}
$('entry').onsubmit = e => {
  e.preventDefault()
  if (socket) return
  if (joining) {
    const raw = $('joinLink').value
    const number = parseCode(raw)
    const invitation = number ? { key: number, origin: location.origin } : !guestSite && parseInvitation(raw, location.origin)
    if (!invitation) {
      lobby(guestSite && parseInvitation(raw) ? '这是临时邀请，请直接在浏览器中打开原链接。' : '请输入 12 位房间号或完整的邀请链接。')
      $('joinLink').select()
      return
    }
    key = invitation.key
    destination = invitation.origin === location.origin ? undefined : invitation.origin
  }
  localStorage.setItem('nickname', nickname)
  const saved = getRooms().find(r => key ? r.key === key && r.origin === destination : r.host && r.name === (roomName || '游戏小队'))
  restoreRoom(saved)
  if (!window.RTCPeerConnection || !window.isSecureContext) return lobby('请使用新版 Chrome 或 Edge 打开完整链接。')
  context = new AudioContext({ latencyHint: 'interactive' })
  context.resume().catch(() => {})
  $('enter').disabled = $('join').disabled = $('profileButton').disabled = $('recent').disabled = true
  $('joinLink').disabled = $('rememberInvite').disabled = true
  $('enter').querySelector('span').textContent = '连接中…'
  $('error').hidden = true
  connect(nickname, Date.now() + 9000)
}
function connect(name, retryUntil = 0) {
  const reconnecting = !!self
  const fixed = parseCode(key)
  const ws = socket = fixed ? joinNumber(fixed) : new WebSocket(location.origin.replace(/^http/, 'ws') + (destination ? '/guest' : '/room'))
  const deadline = setTimeout(() => ws.close(), fixed ? 21000 : 12000)
  ws.onopen = () => {
    if (ws !== socket) return
    const identity = { key, name, resume, watch: $('watchMode').value }
    send('join', fixed ? identity : destination ? { ...identity, origin: destination } : {
      ...identity, owner: sessionStorage.getItem('owner-' + key),
      roomName, hotkey: local ? keys.global : undefined
    })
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
        globalPTT = !!msg.native
        keys.setNative(globalPTT)
        $('roomTitle').hidden = false
        $('roomTitle').textContent = msg.roomName
        document.title = msg.roomName + ' · 同频'
        if (!reconnecting) {
          if (owner) {
            roomName = msg.roomName
            localStorage.setItem('roomName', roomName)
            activeRoom = { name: msg.roomName, host: true }
          } else if ($('rememberInvite').checked) activeRoom = { key, origin: destination, name: msg.roomName, host: false }
          else forgetRoom({ host: false, key, origin: destination })
          rememberRoom()
          $('roomList').replaceChildren()
        }
        setupOverlay()
        $('hotkeyHelp').hidden = true
        if (!reconnecting) $('ptt').checked = false
        if (mic && globalPTT && $('ptt').checked) requestPTT(true)
        if (owner) sessionStorage.setItem('owner-' + key, owner)
        if (!destination) addressBar(key)
        $('joinLink').value = ''
        iceServers = msg.iceServers
        limit = msg.maxMembers
        if (fixed || msg.code) activateCode(fixed || msg.code)
        document.body.classList.add('inRoom')
        $('room').hidden = $('roomActions').hidden = false
        $('lobby').hidden = $('lobbyTools').hidden = true
        if (!reconnecting) setMic(true, { silent: true })
        else send('mic', { on: !!mic?.enabled })
        break
      case 'newCode': if (owner) { activateCode(msg.code); notice('已更新房间号，原号码失效') }; break
      case 'joined': playChime('chime', [[0, 880, 0.38], [0.20, 659.25, 0.56]]); break
      case 'hotkey':
        if (msg.state === 'toggle') {
          if (shortcut && !keys.recording) $('mic').click()
          break
        }
        if (msg.state === 'unavailable') {
          keys.reject(msg.active)
          shortcut = msg.active ? combination(msg.active) : ''
        } else shortcut = combination(msg)
        $('hotkeyHelp').hidden = false
        $('hotkeyHelp').textContent = shortcut ? '游戏中按 ' + shortcut + ' 开关麦' : '全局快捷键不可用，请在本页按 ' + keys.name('mic') + ' 开关麦。'
        refresh()
        break
      case 'overlayState': overlayStatus(msg.state); break
      case 'roster':
        const prior = members
        members = msg.members
        publicOrigin = msg.publicOrigin
        if (publicOrigin) publishing = false
        locked = msg.locked
        if (copyOnReady && !locked && $('inviteBox').open) prepareInvite()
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
        copyOnReady = publishing = false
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
      4005: '重连资格已过期，请重新加入房间。',
      4006: '房主身份验证失败，已停止连接。',
      4007: '无法读取本机的房间号，请检查用户目录权限。',
      4008: '房主还未上线或房间号有误，请确认后重试。'
    }
    if (e.code === 4001 && key && !fixed) {
      forgetRoom({ host: false, key, origin: destination })
      $('rememberInvite').checked = false
    }
    // 临时邀请刚生成时，入口可能已注册但 DNS 还未生效。仅重试首次连接的网络错误。
    if (!self && destination && [1006, 1011].includes(e.code) && attempts < 3 && Date.now() < retryUntil) {
      $('enter').querySelector('span').textContent = '正在重试连接…'
      reconnect = setTimeout(() => connect(name, retryUntil), 1200 * ++attempts)
      return
    }
    if (fixed && e.code === 4001) return finish('房主已结束房间，重新开房后可用原号加入。')
    if (!self || (errors[e.code] && !(fixed && e.code === 4008))) {
      finish(errors[e.code] || '暂时连不上房间，请检查网络或请房主重新邀请。')
      return
    }
    // 0.1.x 断线即释放席位。不能用新身份继续发送旧会话的语音或共享。
    if (destination && !resume) return finish('旧版房主不支持自动重连，请重新加入房间。')
    // 信令短断与媒体断开分开处理。原采集和直连有明确的最长保留时间。
    expires ??= setTimeout(() => finish('重连超时，已停止共享和语音。请重新加入。'), 30000)
    refresh()
    reconnect = setTimeout(() => connect(name), Math.min(4000, 600 * ++attempts))
  }
}
function removeLinks() {
  for (const link of links.values()) link.close()
  links.clear()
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
  const current = socket
  socket = null
  current?.close()
  stopHost?.()
  stopHost = undefined
  code = ''
  codeState = undefined
  legacyInvite = false
  stopDisplay(false)
  stopMonitor()
  voice?.close()
  voice = null
  release(micStream)
  mic = micStream = null
  removeLinks()
  context?.close()
  context = null
  document.querySelectorAll('dialog[open]').forEach(d => d.close())
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
  if ((local || guestSite) && (!error || destination || joining || parseCode(key))) {
    if (parseCode(key) && error) $('joinLink').value = key
    if (destination && error) $('joinLink').value = destination + '/#' + key
    if (!destination && !error) sessionStorage.removeItem('owner-' + key)
    joining = guestSite || !!error
    if (!error) $('joinLink').value = ''
    destination = undefined
    key = ''
    addressBar()
  }
  self = owner = publicOrigin = sharer = null
  document.title = '同频 · SquadCast'
  activeRoom = null
  globalPTT = false
  $('audioHint').textContent = ''
  $('gameVol').value = '70'
  $('roomTitle').textContent = ''
  if (!key) $('rememberInvite').checked = false
  plan.clear()
  $('networkStats').replaceChildren()
  $('watchMode').value = 'auto'
  deaf = pttDown = publishing = copyOnReady = false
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
function pushOverlay(force = false) {
  if (!globalPTT || !online || !$('overlay').checked) return
  const delays = pingValues()
  const packet = {
    on: true, corner: $('corner').value, opacity: Number($('opacity').value),
    speaking: members.filter(m => rows.get(m.id)?.el.classList.contains('speaking')).map(m => m.id),
    rtt: delays.length ? Math.max(...delays) : null,
  }
  const stamp = JSON.stringify(packet)
  if (force || lastOverlay !== stamp) send('overlay', packet)
  lastOverlay = stamp
}
function setupOverlay() {
  for (const id of ['overlay','corner','opacity']) $(id).disabled = !globalPTT
  $('opacityLabel').textContent = $('opacity').value + '%'
  $('overlayState').textContent = globalPTT ? ($('overlay').checked ? '正在启动悬浮窗…' : '在主屏幕上方显示小队状态。')
    : 'Windows 桌面版房主可以开启游戏悬浮窗。'
  pushOverlay(true)
}
function overlayStatus(state) {
  const labels = {
    ready: '已显示悬浮窗。', 'hide-ready': '按 Ctrl + Alt + H 隐藏或恢复悬浮窗。',
    'hide-unavailable': '悬浮窗已显示。隐藏快捷键被占用，可在这里关闭。',
    hidden: '已临时隐藏，按 Ctrl + Alt + H 恢复。',
    visible: '已显示，按 Ctrl + Alt + H 临时隐藏。',
    off: '悬浮窗已关闭。', unavailable: '悬浮窗启动失败，请检查便携包内的 TalkKey.exe。',
  }
  $('overlayState').textContent = labels[state] || ''
  if (state === 'unavailable') $('overlay').checked = false
}
$('overlay').onchange = () => {
  rememberControl($('overlay'))
  if ($('overlay').checked) setupOverlay()
  else send('overlay', { on: false })
}
for (const id of ['corner','opacity']) $(id).oninput = () => {
  rememberControl($(id))
  $('opacityLabel').textContent = $('opacity').value + '%'
}
let overlayTick = 0
setInterval(() => {
  if (!self) return
  const now = performance.now()
  const level = voice?.level() || 0
  if ($('settingsBox').open) $('level').value = Math.min(1, level * 5)
  for (const [id, row] of rows) {
    const active = id === self ? level > Math.max(0.025, thresholdLevel(Number($('threshold').value))) && Number($('gain').value) > 0
      : links.get(id)?.speaking()
    if (active) row.talkUntil = now + 240
    row.el.classList.toggle('speaking', row.talkUntil > now && !row.icon.classList.contains('off'))
  }
  if (now >= overlayTick) {
    pushOverlay()
    overlayTick = now + 100
  }
}, 40)
function pingValues() {
  return members.filter(m => !m.offline).map(m => links.get(m.id)?.ping).filter(Number.isFinite)
}
function memberState() {
  const samples = pingValues()
  $('ping').hidden = members.length < 2
  $('ping').textContent = 'Ping ' + (samples.length ? Math.max(...samples) + ' ms' : '—')
  $('ping').classList.toggle('slow', samples.some(rtt => rtt >= 150))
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
      if (Number.isFinite(link.ping)) details.push('Ping ' + link.ping + ' ms')
      else if (!link.statsNow?.relay) details.push('已连接')
    }
    row.label.textContent = details.join(' · ')
    if (mine) row.el.querySelector('.micShortcut').textContent = shortcut ? shortcut.replaceAll(' + ', '+') + ' 开关麦' : '本页按 ' + keys.name('mic') + ' 开关麦'
    row.label.title = '毫秒数为网络往返时间，不含画面采集和编解码'
    row.retry.hidden = !broken || m.offline || !online
    row.volume.hidden = mine || !m.mic
    const on = mine ? mic?.enabled : m.mic
    icon(row.icon, on ? 'mic' : 'micOff')
    row.icon.classList.toggle('off', !on)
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
      routeElement(el)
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
  $('status').textContent = !online ? '重连中…' : deaf ? '已静音收听' : locked ? '已锁房' : '已连接'
  $('status').classList.toggle('warn', !online)
  $('lock').hidden = !owner
  $('lock').disabled = !online
  $('watchChoice').hidden = mine
  $('watchMode').disabled = !online
  $('viewers').hidden = !mine
  button('lock', locked ? 'unlock' : 'lock', locked ? '解锁房间' : '锁定房间')
  $('lockHint').textContent = locked ? '房间已锁定，已在房内的成员仍可重连。'
    : owner ? '锁定后，其他人无法使用链接加入。' : '房间未锁定，只有房主可以锁定。'
  $('localCopy').hidden = !local || !!destination || locked || !!parseCode(key)
  $('numberTools').hidden = !owner || !code
  $('resetCode').disabled = !online || members.length > 1
  $('legacy').disabled = !online || locked
  $('count').textContent = members.length + ' / ' + limit
  $('invite').disabled = !online
  $('leave').title = owner ? '结束房间，所有队友将离开' : '离开房间'
  $('leave').querySelector('span').textContent = owner ? '结束房间' : '退出房间'
  $('leave').setAttribute('aria-label', $('leave').querySelector('span').textContent)
  const micLabel = !mic ? (openingMic ? '取消开麦' : '开麦') : $('ptt').checked ? (pttDown ? '说话中' : '按 ' + talkKey() + ' 说话') : '关麦'
  button('mic', mic?.enabled ? 'mic' : 'micOff', micLabel, micLabel + '（' + [keys.name('mic'), shortcut].filter(Boolean).join(' / ') + '）')
  $('mic').classList.toggle('active', !!mic)
  button('deafen', deaf ? 'mute' : 'headphones', deaf ? '恢复收听' : '静音收听', (deaf ? '恢复收听' : '关闭收听，麦克风不变') + ' (' + keys.name('deafen') + ')')
  $('deafen').classList.toggle('danger', deaf)
  $('deafen').setAttribute('aria-pressed', String(deaf))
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
  $('emptyTitle').textContent = !online ? '正在重新连接…' : voiceOnly ? '仅语音' : sharer ? '正在接收画面…' : members.length === 1 ? '等队友加入' : '小队已集结'
  $('emptyHint').textContent = !online ? '正在尝试保留通话，30 秒内自动重连'
    : voiceOnly ? (streamer ? streamer.name + ' 正在共享，可在「设置 → 画面」恢复观看' : '不接收画面和游戏声音，仍可和队友聊天')
    : sharer ? (streamer?.name || '队友') + ' 正在共享' : members.length === 1 ? (code ? '告诉队友房间号，下次开房还能用' : '点下方「邀请队友」，把链接发给朋友') : '点「共享屏幕」让队友看到游戏画面'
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
function activateCode(next) {
  if (code === next) return
  stopHost?.()
  code = next
  $('roomCode').hidden = false
  $('roomCode').querySelector('span').textContent = labelCode(code)
  function showState(state) {
    const changed = state !== codeState
    codeState = state
    $('roomCode').classList.toggle('pending', state !== 'ready')
    $('roomCode').title = state === 'ready' ? '复制房间号' : '房间号正在联网，点击可先复制号码'
    if (state === 'waiting' && changed) notice('正在重连房间号服务。也可以在设置里生成备用链接。')
    if ($('inviteBox').open) inviteState()
  }
  showState(owner ? 'starting' : 'ready')
  if (owner) stopHost = hostNumber(code, key, iceServers, showState)
}
$('roomCode').onclick = () => copy(code)
$('resetCode').onclick = () => {
  if (confirm('更换后，原房间号和对应邀请链接将失效。确定更换吗？')) send('resetCode')
}
$('legacy').onclick = () => {
  $('settingsBox').close()
  showInvite(true)
}
function inviteState() {
  const fixed = code && !legacyInvite
  $('copy').lastChild.textContent = '复制链接'
  $('online').hidden = !!fixed || !!publicOrigin || !owner || locked
  $('urlRow').hidden = (!publicOrigin && !fixed) || locked
  $('unlock').hidden = !locked || !owner
  $('publish').hidden = publishing
  $('publish').disabled = $('unlock').disabled = !online
  $('inviteTitle').textContent = locked ? '房间已锁定' : fixed ? '房间号 ' + labelCode(code) : publishing ? '正在准备邀请…' : '邀请队友'
  $('inviteHint').textContent = locked ? (owner ? '解锁后，持有邀请的队友就能加入。' : '请房主先解锁房间。')
    : fixed ? (codeState === 'ready' ? '输入房间号或打开链接即可加入。' : '房间号正在联网，等连接成功后队友就能加入。')
    : publicOrigin ? '把链接发给信任的队友，对方用浏览器打开就能加入。'
    : publishing ? '准备好后会自动复制链接。关闭此窗口可取消复制。'
    : owner ? '暂时无法生成邀请，请检查网络后重试。' : '请房主先邀请队友。'
  $('address').value = fixed ? joinPage + '#' + code : publicOrigin ? publicOrigin + '/#' + key : ''
}
function prepareInvite() {
  if (code && !legacyInvite) {
    copyOnReady = false
    copy(joinPage + '#' + code)
  } else if (publicOrigin) {
    copyOnReady = false
    copy(publicOrigin + '/#' + key)
  } else if (owner && !publishing) {
    publishing = true
    $('tunnelError').hidden = true
    send('publish')
  }
}
function showInvite(legacy) {
  legacyInvite = legacy
  if (!$('inviteBox').open) $('inviteBox').showModal()
  copyOnReady = !locked
  if (copyOnReady) prepareInvite()
  inviteState()
}
$('invite').onclick = () => showInvite(false)
$('inviteBox').onclose = () => { copyOnReady = false }
$('publish').onclick = () => showInvite(legacyInvite)
$('unlock').onclick = () => {
  copyOnReady = true
  send('lock', { on: false })
}
$('lock').onclick = () => send('lock', { on: !locked })
async function copy(value, localTest = false) {
  const current = self
  try {
    await navigator.clipboard.writeText(value)
    if (current !== self) return
    $('inviteBox').close()
    notice(value === code ? '房间号已复制' : localTest ? '已复制本机链接，可在本机浏览器测试'
      : parseCode(value) ? '链接已复制，旧版队友可用浏览器打开' : '邀请链接已复制，发给队友即可')
  } catch {
    if (current !== self) return
    if (!$('inviteBox').open) $('inviteBox').showModal()
    $('online').hidden = true
    $('urlRow').hidden = false
    $('address').value = value
    $('address').select()
    if (value === code) {
      $('inviteTitle').textContent = '复制房间号'
      $('copy').lastChild.textContent = '复制号码'
    }
    $('inviteHint').textContent = '请手动复制下方内容。'
  }
}
$('copy').onclick = () => copy($('address').value, $('address').value.startsWith(location.origin + '/'))
$('localCopy').onclick = () => {
  $('settingsBox').close()
  copy(location.origin + '/#' + key, true)
}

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
let preferredInput = localStorage.getItem('inputDevice') || ''
let preferredOutput = localStorage.getItem('outputDevice') || ''
let outputPending = !!preferredOutput
const canRoute = typeof HTMLMediaElement.prototype.setSinkId === 'function'
// 隐私模式和部分浏览器会在页面之间轮换设备 ID。只接受唯一同名设备。
function lookupDevice(devices, kind, id, label) {
  if (!id) return ''
  const candidates = devices.filter(d => d.kind === kind && d.deviceId && d.deviceId !== 'default')
  if (candidates.some(d => d.deviceId === id)) return id
  const named = candidates.filter(d => label && d.label === label)
  return named.length === 1 ? named[0].deviceId : ''
}
function storeDevice(id, value, label) {
  localStorage.setItem(id, value)
  if (value && label) localStorage.setItem(id + 'Label', label)
  else localStorage.removeItem(id + 'Label')
}
async function listDevices() {
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => [])
  if (!self) return
  if (preferredOutput && devices.some(d => d.kind === 'audiooutput' && d.label)) {
    const restored = lookupDevice(devices, 'audiooutput', preferredOutput, localStorage.getItem('outputDeviceLabel'))
    if (!restored) $('audioHint').textContent = '原输出设备已断开，已切回系统默认输出。'
    preferredOutput = restored
  }
  for (const [id, kind, label, saved] of [
    ['device','audioinput','系统默认麦克风',preferredInput],
    ['output','audiooutput','系统默认输出',preferredOutput]
  ]) {
    const select = $(id)
    select.replaceChildren(new Option(label, ''))
    for (const d of devices) {
      if (d.kind === kind && d.deviceId && d.deviceId !== 'default' && d.label) select.add(new Option(d.label, d.deviceId))
    }
    if ([...select.options].some(o => o.value === saved)) select.value = saved
  }
  $('output').disabled = !canRoute
  if (!canRoute) $('audioHint').textContent = '当前浏览器仅支持系统默认输出。'
  else if (outputPending || localStorage.getItem('outputDevice') !== preferredOutput) await routeOutput()
}
const routes = new WeakMap()
function routeElement(el) {
  if (!canRoute || outputPending || (el.sinkId === preferredOutput && !routes.has(el)) || routes.get(el) === preferredOutput) return
  const id = preferredOutput
  routes.set(el, id)
  el.setSinkId(id).catch(() => {
    if (preferredOutput && id === preferredOutput && self) {
      $('audioHint').textContent = '无法切换输出设备，已使用系统默认输出。'
      routeOutput('')
    }
  }).finally(() => { if (routes.get(el) === id) routes.delete(el) })
}
async function routeOutput(id = preferredOutput) {
  if (!canRoute) return
  outputPending = false
  preferredOutput = id
  storeDevice('outputDevice', id, $('output').selectedOptions[0]?.textContent)
  if (!id) $('output').value = ''
  for (const link of links.values()) for (const el of Object.values(link.audio)) routeElement(el)
  if (monitor) routeElement(monitor)
  if (context?.setSinkId && context.sinkId !== id) {
    try { await context.setSinkId(id) }
    catch { if (self && id === preferredOutput) $('audioHint').textContent = '提示音将使用系统默认输出。' }
  }
}
$('output').onchange = () => { $('audioHint').textContent = ''; routeOutput($('output').value) }

function stopMonitor() {
  if (monitor) {
    monitor.pause()
    monitor.srcObject = null
    monitor = null
    $('audioHint').textContent = ''
  }
  $('monitor').textContent = '试听麦克风'
  $('monitor').setAttribute('aria-pressed', 'false')
}
$('monitor').onclick = async () => {
  if (monitor) return stopMonitor()
  if (!mic?.enabled || deaf) {
    $('audioHint').textContent = '试听前请开麦、恢复收听并关闭按住说话。'
    return
  }
  const player = monitor = new Audio()
  player.srcObject = new MediaStream([mic])
  routeElement(player)
  $('monitor').textContent = '停止试听'
  $('monitor').setAttribute('aria-pressed', 'true')
  $('audioHint').textContent = '请佩戴耳机。试听时队友仍能听见你，离开此页自动停止。'
  try { await player.play() }
  catch {
    if (monitor === player) {
      stopMonitor()
      $('audioHint').textContent = '试听失败，请检查输出设备。'
    }
  }
}
function selectSettings(id) {
  stopMonitor()
  keys.cancel()
  for (const b of document.querySelectorAll('[data-tab]')) {
    const selected = b.dataset.tab === id
    b.setAttribute('aria-pressed', String(selected))
    $(b.dataset.tab).hidden = !selected
  }
  $('settingsBox').scrollTop = 0
}
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => selectSettings(b.dataset.tab)
$('settingsBox').onclose = () => { stopMonitor(); keys.cancel() }
$('settings').onclick = () => {
  listDevices()
  selectSettings('voicePage')
  $('settingsBox').showModal()
}
function voiceSettings() {
  return { threshold: Number($('threshold').value), gain: Number($('gain').value) }
}
function showVoiceSettings() {
  const settings = voiceSettings()
  $('gainLabel').textContent = settings.gain + '%'
  $('thresholdLabel').textContent = settings.threshold ? Math.round(20 * Math.log10(thresholdLevel(settings.threshold))) + ' dB' : '关闭'
  voice?.update(settings)
}
showVoiceSettings()
for (const id of ['threshold','gain']) $(id).oninput = () => {
  rememberControl($(id))
  showVoiceSettings()
}
function requestPTT(on) { send('ptt', { on, vk: keys.key('nativeTalk') }) }
function micState(wasEnabled = !!mic?.enabled, silent = false) {
  const on = !$('ptt').checked || pttDown
  if (voice) voice.setEnabled(on)
  else if (mic) mic.enabled = on
  const enabled = !!mic?.enabled
  if (!enabled) stopMonitor()
  send('mic', { on: enabled })
  refresh()
  if (!silent && enabled !== wasEnabled) {
    const [first, second] = enabled ? [523.25, 784] : [784, 523.25]
    playChime('micChime', [[0, first, 0.09], [0.07, second, 0.13]], 0.08)
  }
}
async function setMic(on, { deviceId = preferredInput, silent = false } = {}) {
  const current = ++micRequest
  openingMic = $('device').disabled = on
  const prev = micStream
  let next, processed
  const roomContext = context
  try {
    if (on) {
      refresh()
      const capture = id => navigator.mediaDevices.getUserMedia({ audio: {
        deviceId: id ? { exact: id } : undefined,
        echoCancellation: $('echo').checked, noiseSuppression: $('noise').checked,
        autoGainControl: $('autoGain').checked, channelCount: 1
      } })
      try { next = await capture(deviceId) }
      catch (err) {
        if (!deviceId || prev || current !== micRequest || !['OverconstrainedError','NotFoundError'].includes(err.name)) throw err
        next = await capture('')
        const devices = await navigator.mediaDevices.enumerateDevices()
        if (current !== micRequest) return
        deviceId = lookupDevice(devices, 'audioinput', deviceId, localStorage.getItem('inputDeviceLabel'))
        if (deviceId && next.getAudioTracks()[0].getSettings().deviceId !== deviceId) {
          release(next)
          next = await capture(deviceId)
        } else if (!deviceId) notice('原麦克风不可用，已切换到系统默认麦克风。')
      }
      if (current !== micRequest) return
      await prepareVoice(roomContext)
      if (current !== micRequest) return
      processed = createVoice(roomContext, next, voiceSettings())
    }
    const wasEnabled = !!mic?.enabled
    stopMonitor()
    voice?.close()
    release(prev)
    voice = processed
    mic = voice?.track || null
    micStream = next || null
    if (on) {
      preferredInput = deviceId
      const input = micStream.getAudioTracks()[0]
      storeDevice('inputDevice', deviceId, input.label)
      input.onended = () => {
        if (input !== micStream?.getAudioTracks()[0]) return
        setMic(false)
        preferredInput = ''
        storeDevice('inputDevice', '')
        listDevices()
        notice('麦克风已断开。请检查设备，按 ' + keys.name('mic') + ' 使用默认麦克风。')
      }
      listDevices()
    } else pttDown = false
    if (globalPTT && $('ptt').checked) requestPTT(!!mic)
    micState(wasEnabled, silent)
    sync()
    return true
  } catch (error) {
    if (current !== micRequest) return
    console.warn('启用麦克风失败', error.name)
    const text = prev ? '切换失败，已保留原麦克风。' : '当前已关麦。请检查麦克风权限和设备，再点「开麦」。'
    if ($('settingsBox').open) $('audioHint').textContent = text
    else notice(text)
    $('device').value = preferredInput
    return false
  } finally {
    if (next && micStream !== next) { processed?.close(); release(next) }
    if (current === micRequest) {
      if (outputPending && !mic) listDevices()
      openingMic = $('device').disabled = false
      refresh()
    }
  }
}
$('mic').onclick = () => setMic(!mic && !openingMic)
$('device').onchange = () => {
  const id = $('device').value
  if (mic) setMic(true, { deviceId: id })
  else {
    preferredInput = id
    storeDevice('inputDevice', id, $('device').selectedOptions[0]?.textContent)
  }
}
for (const id of ['noise','echo','autoGain']) $(id).onchange = async () => {
  const control = $(id)
  if (mic && await setMic(true) === false) control.checked = !control.checked
  rememberControl(control)
}
navigator.mediaDevices?.addEventListener('devicechange', () => { if (self) listDevices() })
$('deafen').onclick = () => { deaf = !deaf; if (deaf) stopMonitor(); refresh() }
$('ptt').onchange = () => {
  pttDown = false
  if (globalPTT && mic) requestPTT($('ptt').checked)
  micState()
}
function push(down) {
  if (!mic || !$('ptt').checked || pttDown === down) return
  pttDown = down
  micState()
}
function changeKey(action) {
  if (globalPTT && ['global','reset'].includes(action)) send('hotkey', keys.global)
  if (['nativeTalk','talk','reset'].includes(action)) {
    push(false)
    if (globalPTT && mic && $('ptt').checked) requestPTT(true)
  }
  refresh()
}
window.addEventListener('keydown', e => {
  if (!self || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || document.querySelector('dialog[open]')) return
  const vk = vkOf(e)
  if (vk === keys.key('talk') && !globalPTT && $('ptt').checked) push(true)
  else if (vk === keys.key('mic')) $('mic').click()
  else if (vk === keys.key('deafen')) $('deafen').click()
  else if (vk === keys.key('full') && !$('screen').hidden) $('full').click()
  else return
  e.preventDefault()
})
window.addEventListener('keyup', e => { if (vkOf(e) === keys.key('talk') && !globalPTT) push(false) })
window.addEventListener('blur', () => { if (!globalPTT) push(false); if (keys.recording) keys.cancel() })
