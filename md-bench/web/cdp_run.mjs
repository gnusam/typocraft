// 从文件读 JS 表达式再执行——绕开 PowerShell 传参时把内层引号吃掉的问题。
// 用法：node md-bench/web/cdp_run.mjs <表达式文件>
import { readFileSync } from 'node:fs'

const PORT = process.env.CDP_PORT ?? '9222'
const EXPR = readFileSync(process.argv[2], 'utf8')

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
const pages = targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl)
// 优先选应用主页面：剪贴板/权限弹窗会另开一个 page target，
// 不能选它（否则求值打在弹窗上，报"元素为 null"）。
const page =
  pages.find((t) => /tauri\.localhost|localhost:\d+/.test(t.url)) ?? pages[0]
if (!page) {
  console.error('找不到可调试的 page target：', targets.map((t) => `${t.type}:${t.title}`))
  process.exit(2)
}
console.error(`[target] ${page.title} ${page.url}`)

const ws = new WebSocket(page.webSocketDebuggerUrl)
const result = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('CDP 超时 30s')), 30000)
  ws.onopen = () =>
    ws.send(
      JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: { expression: EXPR, returnByValue: true, awaitPromise: true },
      }),
    )
  ws.onerror = (e) => {
    clearTimeout(timer)
    reject(new Error('WebSocket 错误: ' + e.message))
  }
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id === 1) {
      clearTimeout(timer)
      resolve(msg.result)
    }
  }
})
ws.close()

if (result.exceptionDetails) {
  console.error('页面内异常:', JSON.stringify(result.exceptionDetails, null, 2))
  process.exit(3)
}
console.log(
  typeof result.result.value === 'string'
    ? result.result.value
    : JSON.stringify(result.result.value, null, 2),
)
