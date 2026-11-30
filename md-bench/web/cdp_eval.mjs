// 用 CDP 读 Tauri WebView2 的真实 DOM（不是普通浏览器）——验证「前端真的渲染在应用窗口里」。
// 依赖：Node 22+ 内置全局 WebSocket，无需 npm 包。
// 用法：
//   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222"
//   npm run tauri dev
//   node md-bench/web/cdp_eval.mjs "document.body.innerText"
const PORT = process.env.CDP_PORT ?? '9222'
const EXPR = process.argv[2] ?? 'document.body.innerText'

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
if (!page) {
  console.error('找不到可调试的 page target：', targets.map((t) => `${t.type}:${t.title}`))
  process.exit(2)
}
console.error(`[target] ${page.title} ${page.url}`)

const ws = new WebSocket(page.webSocketDebuggerUrl)
const result = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('CDP 超时 15s')), 15000)
  ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: EXPR, returnByValue: true, awaitPromise: true } }))
  ws.onerror = (e) => { clearTimeout(timer); reject(new Error('WebSocket 错误: ' + e.message)) }
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id === 1) { clearTimeout(timer); resolve(msg.result) }
  }
})
ws.close()

if (result.exceptionDetails) {
  console.error('页面内异常:', JSON.stringify(result.exceptionDetails, null, 2))
  process.exit(3)
}
console.log(typeof result.result.value === 'string' ? result.result.value : JSON.stringify(result.result.value, null, 2))
