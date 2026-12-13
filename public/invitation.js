// 邀请只能指向站点根目录。房间凭证放在片段里，不接受带参数、账号或额外路径的链接。
export function parseInvitation(text, localOrigin) {
  if (typeof text !== 'string' || text.length > 512) return null
  const match = /^(https?:\/\/[^\s\\/?#@%]+)\/?#([\w-]{32})$/i.exec(text.trim())
  if (!match) return null
  const [, address, key] = match
  if (address === localOrigin && /^http:\/\/127\.0\.0\.1:\d+$/.test(address)) {
    return { origin: localOrigin, key }
  }
  if (!/^https:\/\/[^:]+(?::443)?$/i.test(address)) return null
  let url
  try { url = new URL(address) } catch { return null }
  const labels = url.hostname.split('.')
  if (url.hostname.length > 253 || labels.length < 2 ||
      !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      !/^[a-z]/.test(labels.at(-1)) || /\.(localhost|local|internal|home\.arpa)$/.test(url.hostname)) return null
  return { origin: url.origin, key }
}
