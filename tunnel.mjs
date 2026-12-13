import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// tunnel 只连接访客端口。这里不启动系统服务，也不改防火墙。
export function openTunnel(port, onLost) {
  const binary = fileURLToPath(new URL('./bin/cloudflared.exe', import.meta.url))
  const exe = process.env.CLOUDFLARED || (process.platform === 'win32' && existsSync(binary) ? binary : 'cloudflared')
  const child = spawn(exe, [
    'tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:' + port,
  ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let close
  const ready = new Promise((resolve, reject) => {
    let log = '', running = false, closed = false
    const timeout = setTimeout(() => stop('临时入口连接超时，请检查网络后重试。'), 45000)
    close = () => stop()
    function stop(reason) {
      if (closed) return
      closed = true
      clearTimeout(timeout)
      child.kill()
      if (!running) reject(new Error(reason || '已取消临时入口。'))
      else if (reason) onLost(reason)
    }
    function onOutput(data) {
      if (running || closed) return
      log = (log + data.toString()).slice(-16000)
      const address = log.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i)
      if (address && /Registered tunnel connection/i.test(log)) {
        clearTimeout(timeout)
        running = true
        log = ''
        resolve(address[0])
      }
    }
    child.stdout.on('data', onOutput)
    child.stderr.on('data', onOutput)
    child.on('error', () => stop('无法运行 cloudflared，请检查 bin 目录。'))
    child.on('exit', () => stop('临时入口已断开，请检查网络后重试。'))
  })
  return { ready, close }
}
