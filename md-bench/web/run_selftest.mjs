// 跑内置自检：导航到 ?selftest=1 → 等它跑完 → 读 #stats
import { writeFileSync } from 'node:fs'

const PORT = process.env.CDP_PORT ?? '9223'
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
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails))
  return r.result.value
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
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

await send('Page.enable')
await send('Page.navigate', { url: 'http://tauri.localhost/?selftest=1' })
// 自检要跑 20 次输入 + 撤销重做 + 模块自检 + 整篇 PNG 导出，得等一会儿
let stats = ''
for (let i = 0; i < 40; i++) {
  await sleep(1000)
  stats = await evaluate(`document.querySelector('#stats')?.textContent ?? ''`)
  if (stats.includes('自检') || stats.includes('自检抛异常')) break
}
console.log('自检结果：')
console.log(stats)
const shot = await send('Page.captureScreenshot', { format: 'png' })
writeFileSync(process.argv[2] ?? 'selftest.png', Buffer.from(shot.data, 'base64'))
ws.close()
