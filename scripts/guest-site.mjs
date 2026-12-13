import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// 只发布浏览器所需文件，避免打包房主服务、桌面程序或本机数据。
const source = new URL('../public/', import.meta.url)
const output = new URL('../_work/guest-site/', import.meta.url)
const files = [
  'camp.svg', 'mark.svg', 'style.css', 'client.js', 'icons.js', 'rtc.js', 'quality.js',
  'voice.js', 'shortcuts.js', 'preferences.js', 'invitation.js', 'numbers.js', 'verify-room.js',
]
const vendor = new URL('../node_modules/peerjs/', import.meta.url)
const marker = '<meta name="squadcast-mode" content="guest">'
const template = await readFile(new URL('index.html', source), 'utf8')
const charset = '<meta charset="utf-8">'
if (!template.includes(charset) || !template.includes('src="peerjs.min.js"')) {
  throw new Error('访客页面缺少字符集或 PeerJS 入口。')
}
const page = template.replace(charset, `${charset}
  ${marker}
  <meta name="referrer" content="no-referrer">
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src https://0.peerjs.com wss://0.peerjs.com; media-src 'self' blob:; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'">`)

const assets = new Map([['index.html', page]])
for (const name of files) assets.set(name, await readFile(new URL(name, source)))
assets.set('peerjs.min.js', await readFile(new URL('dist/peerjs.min.js', vendor)))
assets.set('peerjs-LICENSE.txt', await readFile(new URL('LICENSE', vendor)))

await mkdir(output, { recursive: true })
if (await realpath(output) !== join(await realpath(new URL('../', import.meta.url)), '_work', 'guest-site')) {
  throw new Error('访客站点输出目录不在项目内。')
}
const existing = await readdir(output, { withFileTypes: true })
for (const item of existing) {
  if (!item.isFile() || !assets.has(item.name)) {
    throw new Error('访客站点输出目录有未识别的内容，已停止构建。' + item.name)
  }
}
if (existing.length && !(await readFile(new URL('index.html', output), 'utf8')).includes(marker)) {
  throw new Error('此目录已被其他内容使用。')
}
for (const [name, content] of assets) await writeFile(new URL(name, output), content, 'utf8')
console.log('已生成静态访客站点 _work/guest-site')
