// 用 CDP 发**真实**输入事件（Input.dispatchKeyEvent）——
// 合成 KeyboardEvent 没有 user activation，WebView2 的剪贴板 API 会拒。
// 用法：node cdp_input.mjs <表达式文件>
import { readFileSync } from 'node:fs'

const PORT = process.env.CDP_PORT ?? '9222'
const EXPR = readFileSync(process.argv[2], 'utf8')

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
const pages = targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl)
const page = pages.find((t) => /tauri\.localhost|localhost:\d+/.test(t.url)) ?? pages[0]
if (!page) {
  console.error('找不到可调试的 page target')
  process.exit(2)
}
console.error(`[target] ${page.title} ${page.url}`)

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
  const r = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  })
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails))
  return r.result.value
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

// 1. 点一下页面中央 → 拿到 user activation（WebView2 的剪贴板 API 要求）
const vp = await send('Runtime.evaluate', {
  expression: 'JSON.stringify({w:innerWidth,h:innerHeight})',
  returnByValue: true,
})
const { w, h } = JSON.parse(vp.result.value)
for (const type of ['mousePressed', 'mouseReleased']) {
  await send('Input.dispatchMouseEvent', {
    type,
    x: Math.round(w / 2),
    y: Math.round(h / 2),
    button: 'left',
    clickCount: 1,
    modifiers: 0,
  })
}

// 2. 真的按下 Ctrl+C（modifiers: 2 = Ctrl）
for (const type of ['keyDown', 'keyUp']) {
  await send('Input.dispatchKeyEvent', {
    type,
    key: 'c',
    code: 'KeyC',
    windowsVirtualKeyCode: 67,
    nativeVirtualKeyCode: 67,
    text: type === 'keyDown' ? 'c' : undefined,
    modifiers: 2,
  })
}

await new Promise((r) => setTimeout(r, 1200))

const out = await evaluate(EXPR)
console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 2))
ws.close()
