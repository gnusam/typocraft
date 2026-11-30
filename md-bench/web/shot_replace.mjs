// 截图：查找替换面板（带命中列表）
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

await evaluate(`document.querySelector('#btn-search').click()`)
await sleep(300)
await evaluate(`(() => {
  const inputs = document.querySelectorAll('#search-panel .panel-input')
  inputs[0].value = 'needle'
  inputs[0].dispatchEvent(new Event('input', { bubbles: true }))
  inputs[1].value = '干草'
  return 'ok'
})()`)
await sleep(800)
const shot = await send('Page.captureScreenshot', { format: 'png' })
writeFileSync(process.argv[2] ?? 'shot-replace.png', Buffer.from(shot.data, 'base64'))
console.log('已保存', process.argv[2] ?? 'shot-replace.png')
ws.close()
