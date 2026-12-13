const defaults = { mic: 77, deafen: 68, full: 70, talk: 86, nativeTalk: 163 }
const modifiers = { 163: '右 Ctrl', 165: '右 Alt', 161: '右 Shift' }
const pages = ['mic', 'deafen', 'full', 'talk']
export function vkOf(event) {
  const code = event.code
  if (/^(Key[A-Z]|Digit[0-9])$/.test(code)) return code.at(-1).charCodeAt(0)
  if (/^F([1-9]|1[012])$/.test(code)) return 111 + Number(code.slice(1))
  return { ControlRight: 163, AltRight: 165, ShiftRight: 161 }[code]
}
function label(vk) {
  return modifiers[vk] || (vk >= 112 ? 'F' + (vk - 111) : String.fromCharCode(vk))
}
export function combination({ mods, vk }) {
  if (!vk) return '系统默认'
  return [mods & 2 && 'Ctrl', mods & 1 && 'Alt', mods & 4 && 'Shift', label(vk)].filter(Boolean).join(' + ')
}
const valid = vk => Number.isInteger(vk) && ((vk >= 48 && vk <= 57) || (vk >= 65 && vk <= 90) || (vk >= 112 && vk <= 123))
function readKeys() {
  let saved
  try { saved = JSON.parse(localStorage.getItem('shortcuts')) } catch {}
  const keys = { ...defaults }
  if (!saved) return keys
  if (pages.every(id => valid(saved[id])) && new Set(pages.map(id => saved[id])).size === pages.length) {
    for (const id of pages) keys[id] = saved[id]
  }
  if (modifiers[saved.nativeTalk] || valid(saved.nativeTalk)) keys.nativeTalk = saved.nativeTalk
  if (valid(saved.global?.vk) && (saved.global.mods & 3)) keys.global = saved.global
  return keys
}
export function setupKeys(changed) {
  const get = id => document.getElementById(id)
  let keys = readKeys()
  let recording = null
  let native = false
  const tip = get('bindHint')
  const help = '点右侧按键后按下新键，Esc 取消。'
  function render() {
    get('bindTalk').dataset.bind = native ? 'nativeTalk' : 'talk'
    get('globalLine').hidden = !native
    for (const b of document.querySelectorAll('[data-bind]')) {
      const id = b.dataset.bind
      b.classList.toggle('recording', b === recording)
      b.textContent = b === recording ? '请按键…' : id === 'global' ? combination(keys.global || {}) : label(keys[id])
    }
    get('micHint').textContent = '进房默认开麦，按 ' + label(keys.mic) + ' 或点麦克风按钮关麦'
    get('full').title = '全屏 (' + label(keys.full) + ')'
    get('pttHelp').textContent = native ? '仅开启按住说话并开麦时，助手才读取指定按键。在游戏中也有效。' : '仅当前窗口在前台时有效。Windows 桌面版房主可另设全局关麦快捷键。'
  }
  function cancel(message = help) {
    recording = null
    tip.textContent = message
    render()
  }
  function save(action) {
    localStorage.setItem('shortcuts', JSON.stringify(keys))
    cancel()
    changed(action)
  }
  render()
  for (const button of document.querySelectorAll('[data-bind]')) {
    button.onclick = () => {
      if (recording === button) return cancel()
      recording = button
      const id = button.dataset.bind
      tip.textContent = id === 'global' ? '按 Ctrl 或 Alt 加字母、数字或功能键。' :
        '按字母、数字、F1–F12' + (id === 'nativeTalk' ? ' 或右侧 Ctrl、Alt、Shift' : '') + '，Esc 取消。'
      render()
    }
  }
  get('resetKeys').onclick = () => { keys = { ...defaults }; save('reset') }
  window.addEventListener('keydown', e => {
    if (!recording) return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (e.repeat) return
    if (e.key === 'Escape') return cancel()
    const id = recording.dataset.bind
    const vk = vkOf(e)
    if (id === 'global') {
      if (['Control', 'Shift', 'Alt'].includes(e.key)) return
      if (!valid(vk) || e.metaKey || !(e.ctrlKey || e.altKey)) return cancel('组合键需包含 Ctrl 或 Alt。')
      const mods = (e.ctrlKey ? 2 : 0) | (e.altKey ? 1 : 0) | (e.shiftKey ? 4 : 0)
      if (mods === 3 && vk === 72) return cancel('Ctrl + Alt + H 留给悬浮窗，请换一个组合。')
      keys.global = { mods, vk }
    } else {
      const special = id === 'nativeTalk' && modifiers[vk]
      if (!special && (!valid(vk) || e.ctrlKey || e.altKey || e.shiftKey || e.metaKey)) return cancel('请选择单个字母、数字或功能键。')
      if (pages.some(other => other !== id && keys[other] === vk && (other !== 'talk' || id !== 'nativeTalk')) ||
          (id !== 'nativeTalk' && id !== 'talk' && keys.nativeTalk === vk)) return cancel('该键已用于其他操作，请重新选择。')
      keys[id] = vk
    }
    save(id)
  }, true)
  return {
    setNative(value) { native = value; cancel() },
    key: action => keys[action],
    name: action => label(keys[action]),
    get global() { return keys.global || { vk: 0 } },
    get recording() { return !!recording },
    reject(active) {
      if (active) keys.global = active
      else delete keys.global
      localStorage.setItem('shortcuts', JSON.stringify(keys))
      cancel('全局快捷键被占用，请改用其他组合。')
    },
    cancel,
  }
}
