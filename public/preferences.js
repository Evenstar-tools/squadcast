import { parseInvitation } from './invitation.js'

// 只保存房间配置。访客明确选择后才保存邀请，永远不保存房主和重连凭证。
const historyKey = 'squadcast.rooms.v1'
const day = 24 * 60 * 60 * 1000
export function getRooms() {
  let list
  try { list = JSON.parse(localStorage.getItem(historyKey)) } catch {}
  if (!Array.isArray(list)) return []
  const valid = list.filter(r => typeof r?.name === 'string' && r.name &&
    (r.host === true && !r.key || r.host === false && !r.origin && /^\d{12}$/.test(r.key) ||
      r.host === false && r.until > Date.now() && /^[\w-]{32}$/.test(r.key) &&
      (!r.origin || parseInvitation(r.origin + '/#' + r.key)?.origin === r.origin)))
  if (valid.length !== list.length) localStorage.setItem(historyKey, JSON.stringify(valid))
  return valid
}
export function forgetRoom(room) {
  if (!room) return localStorage.removeItem(historyKey)
  localStorage.setItem(historyKey, JSON.stringify(getRooms().filter(r => !same(r, room))))
}
function same(a, b) {
  return a.host === b.host && (a.host ? a.name === b.name : a.key === b.key && a.origin === b.origin)
}
export function saveRoom({ host, name, key, until, origin }, { watch, quality, budget, gameVol }) {
  const room = host ? { host: true, name } : { host: false, name, key, origin, until: /^\d{12}$/.test(key) ? undefined : until || Date.now() + day }
  const list = getRooms().filter(r => !same(r, room))
  localStorage.setItem(historyKey, JSON.stringify([{ ...room, watch, quality, budget, gameVol }, ...list].slice(0, 5)))
  return room
}

export function restoreControl(control) {
  const saved = localStorage.getItem('pref.' + control.id)
  if (saved === null) return
  if (control.type === 'checkbox') control.checked = saved === 'true'
  else if (control.type === 'range' || [...control.options].some(o => o.value === saved)) control.value = saved
}
export function rememberControl(control) {
  localStorage.setItem('pref.' + control.id, control.type === 'checkbox' ? control.checked : control.value)
}
