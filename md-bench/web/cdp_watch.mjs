// 打开 Runtime/Log 事件监听，重新加载页面，把页面里的异常与 console 输出抓出来。
// 用法：node cdp_watch.mjs <url> <秒数>
import { readFileSync } from 'node:fs'

const PORT = process.env.CDP_PORT ?? '9222'
const URL_TO_GO = process.argv[2]
const SECONDS = Number(process.argv[3] ?? 30)

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
const pages = targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl)
const page = pages.find((t) => /tauri\.localhost|localhost:\d+/.test(t.url)) ?? pages[0]
if (!page) {
  console.error('找不到可调试的 page target')
  process.exit(2)
}

const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const mid = ++id
    pending.set(mid, { resolve, reject })
    ws.send(JSON.stringify({ id: mid, method, params }))
  })

const logs = []
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id)
    pending.delete(msg.id)
    if (msg.error) p.reject(new Error(JSON.stringify(msg.error)))
    else p.resolve(msg.result)
    return
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails
    logs.push(`EXCEPTION: ${d.text} ${d.exception?.description ?? ''} @${d.url}:${d.lineNumber}`)
  }
  if (msg.method === 'Runtime.consoleAPICalled') {
    const p = msg.params
    logs.push(`console.${p.type}: ${p.args.map((a) => a.value ?? a.description ?? a.type).join(' ')}`)
  }
  if (msg.method === 'Log.entryAdded') {
    const e = msg.params.entry
    logs.push(`log.${e.level}: ${e.text}`)
  }
}

await new Promise((r, j) => {
  ws.onopen = r
  ws.onerror = j
})

await send('Runtime.enable')
await send('Log.enable')
await send('Page.enable')
// 在页面脚本之前挂钩：把未处理的 Promise 拒绝记下来（压缩后的 bundle 看不到堆栈）
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `
    window.__errs = [];
    window.addEventListener('unhandledrejection', (e) => {
      const r = e.reason;
      window.__errs.push('REJECT: ' + (r && (r.stack || r.message) ? (r.stack || r.message) : String(r)));
    });
    window.addEventListener('error', (e) => {
      window.__errs.push('ERROR: ' + (e.error && e.error.stack ? e.error.stack : e.message));
    });
    const _ce = console.error;
    console.error = function (...a) { window.__errs.push('console.error: ' + a.map(String).join(' ')); _ce.apply(console, a); };
    // 记下每次 invoke 的命令名与参数（抓"漏传 tab"这类问题）
    window.__calls = [];
    const _inv = window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke;
    if (_inv) {
      window.__TAURI_INTERNALS__.invoke = function (cmd, args, opts) {
        if (cmd === 'edit' || cmd === 'undo' || cmd === 'redo') {
          window.__calls.push(cmd + ' ' + JSON.stringify(args) + ' keys=' + (args ? Object.keys(args).join(',') : 'null'));
        }
        return _inv.call(this, cmd, args, opts);
      };
    }
  `,
})
await send('Network.enable')
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data)
  if (m.method === 'Network.responseReceived' && m.params.response.status >= 400) {
    logs.push(`HTTP ${m.params.response.status}: ${m.params.response.url}`)
  }
  if (m.method === 'Network.loadingFailed') {
    logs.push(`NET FAIL: ${m.params.errorText} ${m.params.type}`)
  }
})
await send('Page.navigate', { url: URL_TO_GO })
await new Promise((r) => setTimeout(r, SECONDS * 1000))

const calls = await send('Runtime.evaluate', {
  expression: 'JSON.stringify((window.__calls ?? []).slice(0, 12), null, 1)',
  returnByValue: true,
})
console.log('=== invoke 调用 ===')
console.log(calls.result.value)
const errs = await send('Runtime.evaluate', {
  expression: 'JSON.stringify(window.__errs ?? [])',
  returnByValue: true,
})
console.log('=== 页面内错误 ===')
console.log(errs.result.value)
const stats = await send('Runtime.evaluate', {
  expression: 'document.querySelector("#stats")?.textContent ?? "(no stats)"',
  returnByValue: true,
})
console.log('=== STATS ===')
console.log(stats.result.value)
console.log('=== LOGS ===')
console.log(logs.length ? logs.join('\n') : '(无)')
ws.close()
