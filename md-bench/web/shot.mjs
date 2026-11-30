// 截图：node md-bench/web/shot.mjs <输出文件> [等待毫秒]
import { writeFileSync } from 'node:fs'

const PORT = process.env.CDP_PORT ?? '9223'
const OUT = process.argv[2] ?? 'shot.png'
const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
const pages = targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl)
const page = pages.find((t) => /tauri\.localhost|localhost:\d+/.test(t.url)) ?? pages[0]
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const mid = ++id
    pending.set(mid, { resolve, reject })
    ws.send(JSON.stringify({ id: mid, method, params }))
  })
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id)
    pending.delete(msg.id)
    if (msg.error) p.reject(new Error(JSON.stringify(msg.error)))
    else p.resolve(msg.result)
  }
}
await new Promise((r, j) => {
  ws.onopen = r
  ws.onerror = j
})
await new Promise((r) => setTimeout(r, Number(process.argv[3] ?? 300)))
const r = await send('Page.captureScreenshot', { format: 'png' })
writeFileSync(OUT, Buffer.from(r.data, 'base64'))
console.log('已保存', OUT)
ws.close()
