// 检查「切文档」时新文档会不会被上一页的残留命令写坏。
//
// 场景：应用里打开 A 文档 → 页面还在跑基准/自检（会发一堆 edit/undo/redo）→
// 切到 B 文档 → 如果上一页的命令晚到一步，就会打在 B 上（数据损坏）。
//
// 用法：node md-bench/web/cdp_race_test.mjs [轮数]
const PORT = process.env.CDP_PORT ?? '9222'
const ROUNDS = Number(process.argv[2] ?? 6)
const SAMPLE = 'E:\\MarkEditor\\md-bench\\samples\\footnote_test.md'
const LARGE = 'C:\\Users\\qiu_1\\AppData\\Local\\Temp\\md-editor-large-2mb.md'
const EXPECT = '[docs]: https://example.com/docs "文档标题"'

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
if (!page) {
  console.error('找不到可调试的 page target')
  process.exit(2)
}
// 每次求值都**新开**一条连接：跨导航复用同一条 WebSocket 时，
// Runtime.evaluate 会打在已被销毁的旧执行上下文上（实测读到 null）。
async function evaluate(expression) {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
  const t = list.find((x) => x.type === 'page' && x.webSocketDebuggerUrl)
  if (!t) return null
  const sock = new WebSocket(t.webSocketDebuggerUrl)
  try {
    await new Promise((res, rej) => {
      sock.onopen = res
      sock.onerror = () => rej(new Error('WebSocket 错误'))
    })
    const result = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 15000)
      sock.onmessage = (ev) => {
        const msg = JSON.parse(ev.data)
        if (msg.id === 1) {
          clearTimeout(timer)
          resolve(msg.result)
        }
      }
      sock.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, returnByValue: true, awaitPromise: true },
        }),
      )
    })
    return result
  } finally {
    sock.close()
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const nav = (url, path) =>
  `(function(){sessionStorage.setItem('md-path',${JSON.stringify(path)});location.href=${JSON.stringify(url)};return 1})()`
const READ = `(async function(){
  const d = await window.__TAURI_INTERNALS__.invoke('get_document_text');
  return d.split(/\\r?\\n/).filter(l=>l.startsWith('[docs]'))[0] || '';
})()`

// 页面刚导航完时命令可能还没就绪 → 重试到读出来为止。
async function readDoc() {
  for (let i = 0; i < 20; i++) {
    const r = await evaluate(READ)
    const v = r && r.result ? r.result.value : null
    if (typeof v === 'string' && v.length) return v
    if (i === 0) console.error('  [调试] 首个读取结果：', JSON.stringify(r))
    await sleep(500)
  }
  return null
}

let bad = 0
for (let round = 0; round < ROUNDS; round++) {
  // 先开 2.6 MB 的 ?verify=1 页（自检正在跑：会发一堆 edit/undo/redo）
  await evaluate(nav('http://localhost:1420/?verify=1', LARGE))
  await sleep(2200 + round * 500)
  // 在自检还在跑的时候切到样本文档
  await evaluate(nav('http://localhost:1420/', SAMPLE))
  await sleep(2500)
  const line = await readDoc()
  const ok = line === EXPECT
  if (!ok) bad++
  console.log(`round ${round}: ${ok ? 'OK' : '被污染'} → ${JSON.stringify(line)}`)
}
console.log(`\n被污染 ${bad}/${ROUNDS} 轮`)
process.exit(bad ? 1 : 0)
