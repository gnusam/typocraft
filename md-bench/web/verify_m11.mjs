// 真窗口验收驱动：跑在 Tauri WebView2 里（CDP）。
//
// 用法（先用 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222 启动 tauri dev）：
//   node md-bench/web/verify_m11.mjs [步骤]
// 步骤：
//   selftest   → 打开夹具文档，跑 ?selftest=1（18 项）
//   verify     → 跑 ?verify=1（滚动 + 滚动中输入 + 自检）
//   audit      → M11 第 1/6 条的端到端复现
//   all        → 依次跑上面三个
import { writeFileSync } from 'node:fs'

const PORT = process.env.CDP_PORT ?? '9222'
const APP = process.env.APP_URL ?? 'http://localhost:1420/'
const DOC = process.env.MD_DOC ?? 'E:/MarkEditor/md-bench/fixtures/feature-demo.md'
const SECOND = process.env.MD_DOC2 ?? 'E:/MarkEditor/md-bench/fixtures/second-doc.md'
const steps = (process.argv[2] ?? 'all').split(',')

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
const pages = targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl)
const page = pages.find((t) => /tauri\.localhost|localhost:\d+/.test(t.url)) ?? pages[0]
if (!page) {
  console.error('找不到可调试的 page target：', targets.map((t) => `${t.type}:${t.title}`))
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

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`)
}

/** 打开夹具文档（新标签），等它稳定。release 构建没有 `debug_grant_path` →
 *  权限那一步失败就跳过（用命令行参数启动时，路径在 Rust 侧已经授权）。 */
async function openFixture(path) {
  try {
    await evaluate(`window.__mdGrant(${JSON.stringify(path)})`)
  } catch {
    /* release 构建：debug_grant_path 会拒绝，忽略 */
  }
  await evaluate(`window.__mdOpen(${JSON.stringify(path)})`)
  await sleep(700)
  return JSON.parse(
    await evaluate(`(async () => JSON.stringify({
      path: window.__mdPath(),
      blocks: window.__md.metaCount(),
      text: await window.__mdSource(),
    }))()`),
  )
}

/** 导航到某个 URL 并等 #stats 里出现指定关键词。 */
async function navigateAndWait(url, needle, timeoutMs = 120000) {
  // WebView2 在 CDP 导航时会清 sessionStorage（实测：页面里 set 完下一跳就没了）
  // → 改成"每次新文档加载前"注入，main() 启动时能读到。
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { sessionStorage.setItem('md-path', ${JSON.stringify(DOC)}) } catch {}`,
  })
  await send('Page.navigate', { url })
  const t0 = Date.now()
  let stats = ''
  while (Date.now() - t0 < timeoutMs) {
    await sleep(1000)
    try {
      stats = await evaluate(`document.querySelector('#stats')?.textContent ?? ''`)
    } catch {
      continue // 导航中页面上下文会短暂断开
    }
    if (stats.includes(needle)) return stats
  }
  return stats
}

/** 当前文档全文（经 Rust 回读，不是前端缓存）。 */
const source = () => evaluate(`window.__mdSource()`)
/** 当前标签 id。 */
const tab = () => evaluate(`window.__mdTab()`)
/** 用一段脚本在代理 textarea 上模拟输入：设值 + 派发 input。 */
async function typeValue(value) {
  return evaluate(`(() => {
    const el = document.querySelector('textarea.md-proxy')
    el.value = ${JSON.stringify(value)}
    el.setSelectionRange(el.value.length, el.value.length)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return { cls: el.className, len: el.value.length }
  })()`)
}

async function screenshot(name) {
  const shot = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(name, Buffer.from(shot.data, 'base64'))
}

// ---------- 1. ?selftest=1 ----------
if (steps.includes('selftest') || steps.includes('all')) {
  // 先打开夹具并记住路径：刷新后 main() 从 sessionStorage 恢复同一个文档。
  const opened = await openFixture(DOC)
  check('打开夹具文档', opened.blocks > 0, `${opened.path} · ${opened.blocks} 块`)
  await evaluate(`sessionStorage.setItem('md-path', ${JSON.stringify(DOC)})`)
  const stats = await navigateAndWait(`${APP}?selftest=1`, '自检 ', 120000)
  console.log('[selftest] ' + stats)
  const m = /自检 (\d+)\/(\d+) 通过/.exec(stats)
  check(
    '?selftest=1 全部通过',
    !!m && m[1] === m[2],
    m ? `${m[1]}/${m[2]}` : stats.slice(0, 200),
  )
  await screenshot('md-bench/web/shot-selftest-m11.png')
  // 回到普通页面（保留当前文档）
  await send('Page.navigate', { url: APP })
  await sleep(1500)
}

// ---------- 2. ?verify=1 ----------
if (steps.includes('verify') || steps.includes('all')) {
  await evaluate(`sessionStorage.setItem('md-path', ${JSON.stringify(DOC)})`)
  const stats = await navigateAndWait(`${APP}?verify=1`, '自检 ', 180000)
  console.log('[verify] ' + stats)
  const roll = /滚动 中位 ([\d.]+) ms \/ P95 ([\d.]+) ms/.exec(stats)
  check(
    '滚动帧间隔中位贴 60 Hz vsync（< 17 ms）',
    !!roll && Number(roll[1]) < 17,
    roll ? `中位 ${roll[1]} / P95 ${roll[2]} ms` : '没读到',
  )
  const typing = /滚动中输入 中位 ([\d.]+) ms \/ P95 ([\d.]+) ms/.exec(stats)
  check(
    '滚动中输入中位贴 60 Hz 帧（≤ 16.7 ms）',
    !!typing && Number(typing[1]) <= 16.7,
    typing ? `中位 ${typing[1]} / P95 ${typing[2]} ms` : '没读到',
  )
  const m = /自检 (\d+)\/(\d+) 通过/.exec(stats)
  check('?verify=1 自检全部通过', !!m && m[1] === m[2], m ? `${m[1]}/${m[2]}` : '')
  await screenshot('md-bench/web/shot-verify-m11.png')
  await send('Page.navigate', { url: APP })
  await sleep(1500)
}

// ---------- 3. M11 审计第 1 / 6 条 ----------
if (steps.includes('audit') || steps.includes('all')) {
  const opened = await openFixture(DOC)
  check('打开夹具（审计）', opened.blocks > 0, `${opened.path}`)

  // --- 第 1 条 a：全选后粘贴，不能把整篇贴成剪贴板里那几个字 ---
  await evaluate(`window.__mdFocusEditor()`)
  await sleep(200)
  const beforeAll = await source()
  await evaluate(`(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true }))
  })()`)
  await sleep(400)
  const selected = await evaluate(`document.querySelector('textarea')?.value?.length ?? -1`)
  // 模拟"粘贴 cats"：整篇替换成 cats（textarea 的默认粘贴就是设值 + input）
  await typeValue('cats')
  await sleep(500)
  const afterPaste = await source()
  check(
    '审计1a 全选后粘贴整篇替换正确',
    afterPaste === 'cats',
    `之前 ${beforeAll.length} 字符 / 选区框 ${selected} 字符 / 粘贴后 ${JSON.stringify(afterPaste.slice(0, 40))}（${afterPaste.length} 字符）`,
  )

  // --- 第 1 条 b：普通模式连打两键（第二笔不等第一笔）→ 不能出现 abcxyx ---
  await openFixture(SECOND)
  await evaluate(`window.__mdFocusEditor()`)
  await sleep(300)
  const base2 = await evaluate(`document.querySelector('textarea.md-proxy').value`)
  await typeValue(base2 + 'x')
  await typeValue(base2 + 'xy') // 同一 tick 连发两笔
  await sleep(600)
  const afterTwo = await source()
  check(
    '审计1b 连打两键顺序正确',
    afterTwo.replace(/^\uFEFF/, '').startsWith(base2.replace(/^\uFEFF/, '') + 'xy'),
    `${JSON.stringify(afterTwo.slice(0, 24))}（期望开头 ${JSON.stringify((base2 + 'xy').slice(0, 24))}）`,
  )

  // --- 第 1 条 c：源码模式连打两键 ---
  await evaluate(`document.querySelector('#srcmode-btn').click()`)
  await sleep(500)
  const src = await evaluate(`document.querySelector('#srcmode')?.value ?? ''`)
  check('源码模式已打开', src.length > 0, `${src.length} 字符`)
  await evaluate(`(() => {
    const ta = document.querySelector('#srcmode')
    ta.value = ta.value + 'x'
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    ta.value = ta.value + 'y'
    ta.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await sleep(700)
  const afterSrc = await source()
  check(
    '审计1c 源码模式连打两键正确',
    afterSrc.endsWith('xy'),
    `尾部 ${JSON.stringify(afterSrc.slice(-8))}`,
  )
  await evaluate(`document.querySelector('#srcmode-btn').click()`)
  await sleep(300)

  // --- 第 6 条 a：新建空文档能直接打字 ---
  await evaluate(`document.querySelector('#btn-new').click()`)
  await sleep(600)
  const empty = await source()
  const focused = await evaluate(`document.activeElement?.tagName === 'TEXTAREA'`)
  await typeValue('新建就能打字')
  await sleep(700)
  const afterNew = await source()
  check(
    '审计6a 新建文档能直接输入',
    empty === '' && focused && afterNew === '新建就能打字',
    `空=${JSON.stringify(empty)} 焦点=${focused} 输入后=${JSON.stringify(afterNew)}`,
  )

  // --- 第 6 条 b：+ 按钮真的新建（不是切到不存在的 id） ---
  const tabsBefore = await evaluate(`document.querySelectorAll('.tab').length`)
  await evaluate(`document.querySelector('.tab-add')?.click()`)
  await sleep(700)
  const tabsAfter = await evaluate(`document.querySelectorAll('.tab').length`)
  check('审计6b 标签栏 + 能新建', tabsAfter > tabsBefore, `${tabsBefore} → ${tabsAfter} 个标签`)

  // --- 第 6 条 c：快速切标签不能白屏 ---
  try {
    await evaluate(`window.__mdGrant(${JSON.stringify(DOC)})`)
  } catch {
    /* release 构建没有按路径授权；用启动参数打开过的文件直接 __mdOpen 即可 */
  }
  await evaluate(`window.__mdOpen(${JSON.stringify(DOC)})`)
  await sleep(300)
  // 连点前两个标签，最后点回夹具标签（按名字找，别点到最后那个空文档）
  await evaluate(`(() => {
    const click = (i) => document.querySelectorAll('.tab .tab-name')[i]?.click()
    const names = [...document.querySelectorAll('.tab .tab-name')]
    const target = names.findIndex((n) => n.textContent.includes('feature-demo'))
    click(0)
    click(Math.min(1, names.length - 1))
    click(target >= 0 ? target : names.length - 1)
  })()`)
  await sleep(1500)
  const mounted = await evaluate(`window.__md.mountedCount()`)
  const domBlocks = await evaluate(`document.querySelectorAll('.blk').length`)
  check(
    '审计6c 快速切标签后正文有块',
    mounted > 0 && domBlocks > 0,
    `挂载 ${mounted} / DOM 块 ${domBlocks}`,
  )

  await screenshot('md-bench/web/shot-audit-m11.png')
}

const pass = results.filter((r) => r.ok).length
console.log(`\n===== ${pass}/${results.length} 通过 =====`)
ws.close()
process.exit(results.every((r) => r.ok) ? 0 : 1)
