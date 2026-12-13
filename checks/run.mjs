import { spawn } from 'node:child_process'
import { once } from 'node:events'

// 隔离服务，不连接使用中的房间，也不向外部 STUN 发送测试流量。
const port = '43129'
const server = spawn(process.execPath, ['server.mjs'], {
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, PORT: port, PUBLIC_URL: '', GUEST_PORT: '0', ICE_SERVERS: '[]' }
})
try {
  const [line] = await Promise.race([
    once(server.stdout, 'data'),
    once(server, 'exit').then(() => { throw new Error('测试服务未启动，请检查端口 ' + port) }),
  ])
  process.env.BASE_URL = 'http://127.0.0.1:' + port
  if (!line.toString().includes(process.env.BASE_URL)) throw new Error('测试服务地址不匹配')
  await import('./media.mjs')
} finally {
  server.kill()
}
