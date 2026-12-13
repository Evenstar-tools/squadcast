// 房主和访客使用相同的公钥指纹算法。中间值始终小于 256 × 10^12，可精确计算。
export function roomNumber(digest) {
  let n = 0
  for (const byte of digest) n = (n * 256 + byte) % 1e12
  return String(n).padStart(12, '0')
}

export function roomChallenge(nonce) {
  if (typeof nonce !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(nonce)) {
    throw new TypeError('无效的房间验证请求。')
  }
  return new TextEncoder().encode('SquadCast room v1\n' + nonce)
}

function decode(text, length) {
  if (typeof text !== 'string' || text.length !== 4 * Math.ceil(length / 3)) return null
  const raw = atob(text)
  if (raw.length !== length || btoa(raw) !== text) return null
  return Uint8Array.from(raw, c => c.charCodeAt(0))
}

// 访客必须先验证房主对本次随机挑战的签名，再进入房间并开麦。
export async function verifyRoom(code, nonce, proof) {
  try {
    if (typeof code !== 'string' || !/^\d{12}$/.test(code)) return false
    const message = roomChallenge(nonce)
    const spki = decode(proof?.publicKey, 91)
    const signature = decode(proof?.signature, 64)
    if (!spki || !signature) return false
    const digest = await crypto.subtle.digest('SHA-256', spki)
    if (roomNumber(new Uint8Array(digest)) !== code) return false
    const key = await crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, message)
  } catch {
    return false
  }
}
