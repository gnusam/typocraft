// 取证截图：① callout 渲染 ② 右键菜单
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
const shot = async (file) => {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(file, Buffer.from(r.data, 'base64'))
  console.log('已保存', file)
}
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

// ① 滚到 callout
await evaluate(`(() => {
  const v = window.__md
  for (let i = 0; i < v.metaCount(); i++) {
    if (v.metaAt(i) && v.metaAt(i).kind === 13) { v.scrollToBlock(i); return i }
  }
  return -1
})()`)
await sleep(1200)
await shot(process.argv[2] ?? 'shot-callout.png')

// ② 右键 → 菜单（先滚回顶部，虚拟滚动下别的块没挂载）
await evaluate(`window.__md.scrollTo(0)`)
await sleep(1000)
const pos = JSON.parse(
  await evaluate(`(() => {
    const v = window.__md
    for (let i = 0; i < v.metaCount(); i++) {
      const m = v.metaAt(i); const el = v.nodeAt(i)
      if (!m || !el || m.kind !== 0) continue
      const p = el.querySelector('p')
      if (!p || !p.textContent.includes('第一段')) continue
      el.scrollIntoView({ block: 'center' })
      const r = p.getBoundingClientRect()
      return JSON.stringify({ x: r.left + 20, y: r.top + r.height / 2 })
    }
    return 'null'
  })()`),
)
for (const type of ['mousePressed', 'mouseReleased']) {
  await send('Input.dispatchMouseEvent', {
    type,
    x: Math.round(pos.x),
    y: Math.round(pos.y),
    button: 'right',
    buttons: type === 'mousePressed' ? 2 : 0,
    clickCount: 1,
  })
}
await sleep(600)
await shot(process.argv[3] ?? 'shot-menu.png')

// ③ 导出的 HTML 里有没有 callout 样式
const html = await evaluate(
  `window.__TAURI_INTERNALS__.invoke('export_html', { tab: window.__mdTab() })`,
)
console.log(
  '导出 HTML 含 callout 样式：',
  html.includes('markdown-alert') && html.includes('markdown-alert-note'),
)
ws.close()
