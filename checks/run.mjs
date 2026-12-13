import { spawn } from 'node:child_process'
import { once } from 'node:events'

// 隔离服务，不连接使用中的房间，也不向外部 STUN 发送测试流量。
const server = spawn(process.execPath, ['server.mjs', '--no-hotkeys'], {
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, PORT: '0', PUBLIC_URL: '', GUEST_PORT: '0', ICE_SERVERS: '[]' }
})
try {
  const [line] = await Promise.race([
    once(server.stdout, 'data'),
    once(server, 'exit').then(() => { throw new Error('测试服务未启动') }),
  ])
  const url = line.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
  if (!url) throw new Error('测试服务地址不匹配')
  process.env.BASE_URL = url
  await import('./media.mjs')
} finally {
  server.kill()
}
