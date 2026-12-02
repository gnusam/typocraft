// 真窗口实测：内存占用 + 每键的分配/重排次数
//
// 用法：
//   $env:CDP_PORT='9223'; $env:MD_DOC='...\bench-synthetic.md'
//   node md-bench/web/probe_mem.mjs
//
// 量三样东西：
//   1. 进程树内存（Rust 主进程 + WebView2 子进程）：工作集 / 私有提交
//   2. 渲染进程 JS 堆：usedSize / totalSize、DOM 节点数
//   3. 每键的**重排次数**（LayoutCount / RecalcStyleCount）——
//      每次强制重排都是主线程上的同步布局，键入路径上出现多次就是硬伤
import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'

const PORT = process.env.CDP_PORT ?? '9223'
const DOC = process.env.MD_DOC
if (!DOC) {
  console.error('缺少环境变量 MD_DOC（要实测的文档路径）')
  process.exit(2)
}
const TYPED = Number(process.env.MD_TYPED ?? 50)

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

/** 进程树内存：Rust 主进程 + 它拉起的 WebView2 进程树（浏览器进程 + 渲染/GPU 子进程）。 */
function procMem() {
  const ps = `
$root = Get-Process md-editor -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $root) { '{}'; exit }
$rootId = $root.Id
# WebView2 的进程树：浏览器进程的父进程是宿主，渲染/GPU 进程的父进程是浏览器进程。
$cim = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" -ErrorAction SilentlyContinue
$parent = @{}
foreach ($p in $cim) { $parent[[int]$p.ProcessId] = [int]$p.ParentProcessId }
$tree = @()
$changed = $true
while ($changed) {
  $changed = $false
  foreach ($k in @($parent.Keys)) {
    if ($tree -notcontains $k -and $parent[$k] -eq $rootId) { $tree += $k; $changed = $true }
    foreach ($j in @($parent.Keys)) {
      if ($tree -notcontains $j -and $tree -contains $parent[$j]) { $tree += $j; $changed = $true }
    }
  }
}
$procs = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -eq 'md-editor' -or $tree -contains $_.Id }
$rust = @($procs | Where-Object { $_.ProcessName -eq 'md-editor' })
$wv   = @($procs | Where-Object { $_.ProcessName -eq 'msedgewebview2' })
# 逐进程明细：进程类型从命令行里的 --type=xxx 取（gpu-process / renderer / utility …）
$detail = @()
foreach ($pr in $procs) {
  $cmd = (Get-CimInstance Win32_Process -Filter "ProcessId=$($pr.Id)" -ErrorAction SilentlyContinue).CommandLine
  $type = if ($cmd -match '--type=([a-zA-Z-]+)') { $Matches[1] } elseif ($pr.ProcessName -eq 'md-editor') { 'host(应用)' } else { 'browser(主)' }
  $detail += [pscustomobject]@{
    type = $type
    ws   = [math]::Round($pr.WorkingSet64/1MB,1)
    pv   = [math]::Round($pr.PrivateMemorySize64/1MB,1)
  }
}
[pscustomobject]@{
  rust_ws = [math]::Round((($rust | Measure-Object WorkingSet64 -Sum).Sum)/1MB,1)
  rust_pv = [math]::Round((($rust | Measure-Object PrivateMemorySize64 -Sum).Sum)/1MB,1)
  wv_ws   = [math]::Round((($wv   | Measure-Object WorkingSet64 -Sum).Sum)/1MB,1)
  wv_pv   = [math]::Round((($wv   | Measure-Object PrivateMemorySize64 -Sum).Sum)/1MB,1)
  wv_n    = $wv.Count
  detail  = $detail
} | ConvertTo-Json -Compress -Depth 4
`
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8' })
  return JSON.parse(out.trim() || '{}')
}

/** 渲染进程侧的指标：JS 堆、DOM 节点、累计重排/样式重算次数。 */
async function rendererMetrics() {
  await send('Performance.enable')
  const { metrics } = await send('Performance.getMetrics')
  const m = Object.fromEntries(metrics.map((x) => [x.name, x.value]))
  const heap = await send('Runtime.getHeapUsage')
  return {
    jsHeapUsedMB: +(heap.usedSize / 1048576).toFixed(2),
    jsHeapTotalMB: +(heap.totalSize / 1048576).toFixed(2),
    domNodes: m.Nodes,
    layoutCount: m.LayoutCount,
    recalcStyleCount: m.RecalcStyleCount,
    scriptDurationS: +(m.ScriptDuration ?? 0).toFixed(3),
  }
}

const docState = () =>
  evaluate(`(() => {
    const v = window.__md
    return JSON.stringify({
      blocks: v.metaCount(),
      mounted: v.mountedCount(),
      domNodes: document.getElementsByTagName('*').length,
      totalHeightPx: Math.round(v.estimatedTotal()),
    })
  })()`)

async function snapshot(label) {
  const mem = procMem()
  const r = await rendererMetrics()
  const d = JSON.parse(await docState())
  const row = {
    label,
    rustWS: mem.rust_ws,
    rustPrivate: mem.rust_pv,
    webviewWS: mem.wv_ws,
    webviewPrivate: mem.wv_pv,
    wvProcesses: mem.wv_n,
    totalWS: +((mem.rust_ws ?? 0) + (mem.wv_ws ?? 0)).toFixed(1),
    jsHeapUsedMB: r.jsHeapUsedMB,
    jsHeapTotalMB: r.jsHeapTotalMB,
    domNodes: r.domNodes,
    layoutCount: r.layoutCount,
    recalcStyleCount: r.recalcStyleCount,
    blocks: d.blocks,
    mountedBlocks: d.mounted,
    contentHeightPx: d.totalHeightPx,
  }
  console.log(`\n== ${label} ==`)
  console.log(
    `  进程树：Rust 工作集 ${row.rustWS} MB（私有 ${row.rustPrivate} MB）｜WebView2 ${row.webviewWS} MB（私有 ${row.webviewPrivate} MB，${row.wvProcesses} 个进程）｜合计工作集 ${row.totalWS} MB`,
  )
  // 进程明细：谁在吃这 442 MB。工作集会重复计共享页，私有提交才是"这份进程自己的"。
  const detail = mem.detail ?? []
  if (detail.length) {
    const byType = new Map()
    for (const p of detail) {
      const t = byType.get(p.type) ?? { n: 0, ws: 0, pv: 0 }
      t.n += 1
      t.ws += p.ws
      t.pv += p.pv
      byType.set(p.type, t)
    }
    console.log(
      '  进程明细（工作集 / 私有提交）：' +
        [...byType.entries()]
          .map(([t, v]) => `${t}×${v.n} ${v.ws.toFixed(1)} / ${v.pv.toFixed(1)} MB`)
          .join('｜'),
    )
  }
  console.log(
    `  渲染进程：JS 堆 ${row.jsHeapUsedMB} MB（总量 ${row.jsHeapTotalMB} MB）｜DOM 节点 ${row.domNodes}｜累计重排 ${row.layoutCount}｜样式重算 ${row.recalcStyleCount}`,
  )
  console.log(`  文档：${row.blocks} 块，已挂载 ${row.mountedBlocks} 块，虚拟总高 ${row.contentHeightPx} px`)
  return row
}

const normPath = (p) =>
  p.replace(/^\\\\\?\\/, '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()

function fail(msg) {
  console.error(msg)
  process.exit(1)
}

// ---------- 0. 打开并核对指定样本 ----------
await sleep(500)
const samplePath = realpathSync(DOC)
const sampleText = readFileSync(samplePath, 'utf8').replace(/^\uFEFF/, '')
await evaluate(`window.__mdGrant(${JSON.stringify(DOC)})`)
await evaluate(`window.__mdOpen(${JSON.stringify(DOC)})`)
await sleep(800)
const opened = JSON.parse(
  await evaluate(`(async () => JSON.stringify({
    path: window.__mdPath(),
    blocks: window.__md.metaCount(),
    text: await window.__mdSource(),
  }))()`),
)
if (normPath(opened.path) !== normPath(samplePath)) {
  fail(`打开的不是指定样本：${opened.path} ≠ ${samplePath}`)
}
if (opened.text !== sampleText) {
  fail(`源码和样本不一致：打开 ${opened.text.length} 字符，文件 ${sampleText.length} 字符`)
}
if (sampleText.length > 0 && !(opened.blocks >= 1)) {
  fail(`样本有内容，但块数是 ${opened.blocks}`)
}
console.error(`[doc] ${opened.path} · ${opened.blocks} 块 · ${opened.text.length} 字符`)

// ---------- 1. 打开后的基线 ----------
await sleep(400)
const base = await snapshot('打开后（静置 1.2 s）')

// ---------- 2. 滚到文末：看内存会不会被撑大 ----------
await evaluate(`window.__md.scrollTo(window.__md.estimatedTotal())`)
await sleep(1200)
const end = await snapshot('滚到文末后')

// ---------- 3. 回到顶部，准备量键入 ----------
await evaluate(`window.__md.scrollTo(0)`)
await sleep(800)

// ---------- 4. 键入 N 个字符：先确认写进去，再记重排和内存 ----------
const focused = await evaluate(`window.__mdFocusEditor()`)
if (focused !== true) fail('编辑区没有焦点，按键不会进文档')
const beforeText = await evaluate(`window.__mdSource()`)
const beforeLen = beforeText.length
const before = await rendererMetrics()
const t0 = Date.now()
for (let i = 0; i < TYPED; i++) {
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'x',
    code: 'KeyX',
    windowsVirtualKeyCode: 88,
    nativeVirtualKeyCode: 88,
    text: 'x',
  })
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'x',
    code: 'KeyX',
    windowsVirtualKeyCode: 88,
    nativeVirtualKeyCode: 88,
  })
  await sleep(30) // 30 ms 一键 ≈ 33 键/秒，比人快，留出绘制余量
}
const dt = Date.now() - t0
await sleep(400)
const afterText = await evaluate(`window.__mdSource()`)
if (afterText.length !== beforeLen + TYPED) {
  fail(`键入没有写进源码：长度 ${beforeLen} → ${afterText.length}，期望增加 ${TYPED}`)
}
await sleep(800)
const after = await rendererMetrics()

console.log(`\n== 键入 ${TYPED} 次（${dt} ms，约 ${(TYPED / (dt / 1000)).toFixed(1)} 键/秒）==`)
console.log(
  `  每次按键：重排 ${((after.layoutCount - before.layoutCount) / TYPED).toFixed(2)} 次｜样式重算 ${((after.recalcStyleCount - before.recalcStyleCount) / TYPED).toFixed(2)} 次`,
)
console.log(
  `  JS 堆：${before.jsHeapUsedMB} MB → ${after.jsHeapUsedMB} MB（净 ${(after.jsHeapUsedMB - before.jsHeapUsedMB).toFixed(2)} MB；堆总量 ${before.jsHeapTotalMB} → ${after.jsHeapTotalMB} MB）`,
)
console.log(
  `  渲染进程脚本耗时：${before.scriptDurationS} s → ${after.scriptDurationS} s（净 ${(after.scriptDurationS - before.scriptDurationS).toFixed(3)} s）`,
)
const typed = await snapshot('键入后')

// ---------- 5. 结论行 ----------
console.log('\n== 结论 ==')
console.log(
  `  滚到文末：进程树工作集 ${base.totalWS} → ${end.totalWS} MB（${end.totalWS - base.totalWS >= 0 ? '+' : ''}${(end.totalWS - base.totalWS).toFixed(1)}），JS 堆 ${base.jsHeapUsedMB} → ${end.jsHeapUsedMB} MB`,
)
console.log(
  `  键入 ${TYPED} 次：进程树工作集 ${end.totalWS} → ${typed.totalWS} MB（${typed.totalWS - end.totalWS >= 0 ? '+' : ''}${(typed.totalWS - end.totalWS).toFixed(1)}），JS 堆 ${end.jsHeapUsedMB} → ${typed.jsHeapUsedMB} MB`,
)
ws.close()
