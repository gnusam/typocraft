// 真窗口实测：① callout 渲染 ② 右键菜单 + 段落命令 ③ 自动保存落盘
//
// 用法：
//   $env:CDP_PORT='9223'; $env:MD_DOC='C:\...\tmp.md'
//   node md-bench/web/probe_para.mjs
//
// 前提：应用已用 --remote-debugging-port 启动，并打开了 MD_DOC。
import { readFileSync, writeFileSync, existsSync } from 'node:fs'

const PORT = process.env.CDP_PORT ?? '9223'
const DOC = process.env.MD_DOC
if (!DOC) {
  console.error('缺少环境变量 MD_DOC（要实测的文档路径）')
  process.exit(2)
}
const SETTINGS = process.env.APPDATA + '\\MarkEditor\\settings.json'
const settingsBackup = existsSync(SETTINGS) ? readFileSync(SETTINGS, 'utf8') : null

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
const pages = targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl)
// 优先挑应用主页面（剪贴板/权限弹窗会另开一个 page target）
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

/** 真鼠标事件（合成事件没有 user activation，WebView2 不认）。 */
async function mouse(type, x, y, button = 'left', buttons = 0) {
  await send('Input.dispatchMouseEvent', {
    type,
    x: Math.round(x),
    y: Math.round(y),
    button,
    buttons,
    clickCount: 1,
  })
}
async function click(x, y) {
  await mouse('mousePressed', x, y, 'left', 1)
  await mouse('mouseReleased', x, y, 'left', 0)
}
async function rightClick(x, y) {
  await mouse('mousePressed', x, y, 'right', 2)
  await mouse('mouseReleased', x, y, 'right', 0)
}

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`)
}

// ============ 0. 面板必须真的隐藏 ============
// 既�� bug D23：#settings-panel 的 display:flex 盖掉了 [hidden] →
// 面板一直盖在窗口上，文档点不到。
// 判据用"有没有面板盖住整个视口"——搜索面板是**允许**打开的（它不是全屏遮罩）。
const panels = await evaluate(`(() => {
  const out = []
  for (const id of ['settings-panel', 'export-panel', 'search-panel', 'outline-panel', 'upload-panel', 'ctx-menu']) {
    const el = document.querySelector('#' + id)
    if (!el) {
      out.push({ id, missing: true })
      continue
    }
    const cs = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    out.push({
      id,
      display: cs.display,
      covers: cs.display !== 'none' && r.width >= innerWidth - 2 && r.height >= innerHeight - 2,
    })
  }
  return JSON.stringify(out)
})()`)
const pm = JSON.parse(panels)
check(
  '没有面板盖住整个视口（D23 回归）',
  pm.every((p) => !p.covers),
  panels,
)

// ============ 0b. 顶栏不能盖住正文 ============
// bug D28：--topbar-h 只在启动时量了一次，顶栏后来变高（标签行换行、状态栏变长）
// → 滚动容器的 padding 比顶栏矮 → 文档顶部被盖住，那一条还点不到。
const bar = JSON.parse(
  await evaluate(`(() => {
    const bar = document.querySelector('#topbar')
    const sc = document.querySelector('#scroller')
    const p = document.querySelector('#content .blk p')
    return JSON.stringify({
      barH: bar.offsetHeight,
      pad: parseFloat(getComputedStyle(sc).paddingTop),
      pTop: p ? p.getBoundingClientRect().top : null,
    })
  })()`),
)
check(
  '顶栏没盖住正文（--topbar-h 与顶栏实际高度一致）',
  bar.pad >= bar.barH - 1,
  `顶栏 ${bar.barH}px / padding ${bar.pad}px / 首段 top ${bar.pTop === null ? 'null' : bar.pTop.toFixed(1)}`,
)

// ============ ① callout ============
const callout = await evaluate(`(() => {
  const v = window.__md
  const idx = []
  for (let i = 0; i < v.metaCount(); i++) {
    const m = v.metaAt(i)
    if (m && m.kind === 13) idx.push(i)
  }
  const el = idx.length ? v.nodeAt(idx[0]) : null
  const box = el ? el.querySelector('.markdown-alert') : null
  return JSON.stringify({
    alertBlocks: idx,
    html: box ? box.outerHTML.slice(0, 220) : null,
    title: box ? (box.querySelector('.markdown-alert-title')?.textContent ?? null) : null,
    body: box ? (box.querySelector('p:not(.markdown-alert-title)')?.textContent ?? null) : null,
  })
})()`)
const c = JSON.parse(callout)
check(
  'callout 渲染成 .markdown-alert（kind=13）',
  c.alertBlocks.length === 1 && /markdown-alert markdown-alert-note/.test(c.html ?? ''),
  callout,
)
check('callout 标题是 Note', c.title === 'Note', `title=${c.title}`)
check('callout 正文在', (c.body ?? '').includes('提示块'), `body=${c.body}`)

// ============ ② 右键菜单 + 段落命令 ============
// 找一个普通段落块（不是标题/代码/列表），在它身上右键。
// 按**关键词**定位块：用 search_document 拿命中的全局偏移，再落到块表的块号上。
// （只取"第一个段落块"是错的：第二个 needle 在文档尾部，根本不在第一个段落块里。）
const findPara = async (needle) => {
  const idx = await evaluate(`(async () => {
    const v = window.__md
    const hits = await window.__TAURI_INTERNALS__.invoke('search_document', {
      tab: window.__mdTab(), query: ${JSON.stringify(needle)}, limit: 5,
    })
    if (!hits || !hits.length) return -1
    const u16 = hits[0].u16_start
    for (let i = v.metaCount() - 1; i >= 0; i--) {
      const m = v.metaAt(i)
      if (m && m.u16_start <= u16) { await v.scrollToBlock(i); return i }
    }
    return -1
  })()`)
  if (idx < 0) return null
  await sleep(800)
  const rect = await evaluate(`(() => {
    const v = window.__md
    const el = v.nodeAt(${idx})
    if (!el) return 'null'
    const p = el.querySelector('p')
    if (!p || !p.textContent.includes(${JSON.stringify(needle)})) return 'null'
    const r = p.getBoundingClientRect()
    if (r.top < 0 || r.top > innerHeight - 20) return 'null'
    return JSON.stringify({ index: ${idx}, x: r.left + 20, y: r.top + r.height / 2, text: p.textContent.slice(0, 30) })
  })()`)
  return JSON.parse(rect)
}
const target = await findPara('第一段普通文字')
check('找到目标段落块', target !== null, JSON.stringify(target))

if (target) {
  await rightClick(target.x, target.y)
  await sleep(300)
  const menu = await evaluate(`(() => {
    const m = document.querySelector('#ctx-menu')
    if (!m) return JSON.stringify({ found: false })
    const r = m.getBoundingClientRect()
    return JSON.stringify({
      found: true,
      hidden: m.hidden,
      items: [...m.querySelectorAll('.ctx-item')].map((e) => e.textContent),
      rect: { x: r.left, y: r.top, w: r.width, h: r.height },
    })
  })()`)
  const mm = JSON.parse(menu)
  check('右键菜单弹出', mm.found && mm.hidden === false, menu)
  check('菜单里有段落命令', (mm.items ?? []).some((t) => t.includes('标题 1')), `共 ${(mm.items ?? []).length} 项`)

  // 点「标题 1」→ 源码应该变成 "# 第一段普通文字…"
  const itemPos = await evaluate(`(() => {
    const rows = [...document.querySelectorAll('#ctx-menu .ctx-item')]
    const row = rows.find((r) => r.textContent.startsWith('标题 1'))
    if (!row) return JSON.stringify(null)
    const r = row.getBoundingClientRect()
    return JSON.stringify({ x: r.left + 20, y: r.top + r.height / 2 })
  })()`)
  const ip = JSON.parse(itemPos)
  check('菜单里有「标题 1」', ip !== null, String(ip))
  if (ip) {
    await click(ip.x, ip.y)
    await sleep(400)
    const after = await evaluate(
      `window.__TAURI_INTERNALS__.invoke('get_document_text', { tab: window.__mdTab() })`,
    )
    const line = after.split('\n').find((l) => l.includes('第一段普通文字')) ?? ''
    check(
      '段落命令把段落改成一级标题',
      line.startsWith('# '),
      `源码行=${JSON.stringify(line.slice(0, 40))}`,
    )
    // 撤销：命令必须走同一条 edit 通路 → 能撤销。
    // 用**真实按键**发 Ctrl+Z（走 doUndo → applyEdit），别直接 invoke('undo')：
    // 直接 invoke 绕过了前端的 applyEdit → 前端块表不更新 → 后面全乱。
    for (const type of ['keyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', {
        type,
        key: 'z',
        code: 'KeyZ',
        windowsVirtualKeyCode: 90,
        nativeVirtualKeyCode: 90,
        text: type === 'keyDown' ? 'z' : undefined,
        modifiers: 2, // Ctrl
      })
    }
    await sleep(400)
    const undone = await evaluate(
      `window.__TAURI_INTERNALS__.invoke('get_document_text', { tab: window.__mdTab() })`,
    )
    const line2 = undone.split('\n').find((l) => l.includes('第一段普通文字')) ?? ''
    check('段落命令可撤销', !line2.startsWith('# '), `源码行=${JSON.stringify(line2.slice(0, 40))}`)
  }
}

// ============ ②b 快捷键 Ctrl+1..6 / Ctrl+0 ============
// 再滚回那个段落（菜单点击后焦点在菜单上），用真实按键发 Ctrl+1
const kbTarget = await findPara('第一段普通文字')
check('快捷键测试找到段落', kbTarget !== null, JSON.stringify(kbTarget))
await click(kbTarget.x, kbTarget.y)
await sleep(200)
for (const type of ['keyDown', 'keyUp']) {
  await send('Input.dispatchKeyEvent', {
    type,
    key: '1',
    code: 'Digit1',
    windowsVirtualKeyCode: 49,
    nativeVirtualKeyCode: 49,
    text: type === 'keyDown' ? '1' : undefined,
    modifiers: 2, // Ctrl
  })
}
await sleep(400)
const kbAfter = await evaluate(
  `window.__TAURI_INTERNALS__.invoke('get_document_text', { tab: window.__mdTab() })`,
)
const kbLine = kbAfter.split('\n').find((l) => l.includes('第一段普通文字')) ?? ''
check('Ctrl+1 把段落变成一级标题', kbLine.startsWith('# '), `源码行=${JSON.stringify(kbLine.slice(0, 40))}`)

// ============ ③ 自动保存 ============
// 通过设置面板把间隔改成 1 秒（走真实 UI 路径）
await evaluate(`document.querySelector('#btn-settings').click()`)
await sleep(200)
const setOk = await evaluate(`(() => {
  const rows = [...document.querySelectorAll('#settings-panel .settings-row')]
  const row = rows.find((r) => r.textContent.includes('自动保存'))
  if (!row) return 'no-row'
  const input = row.querySelector('input')
  input.value = '1'
  document.querySelector('#settings-panel .settings-save').click()
  return 'ok'
})()`)
check('设置面板能改自动保存间隔', setOk === 'ok', String(setOk))
await sleep(300)

// 改文档：点一个段落 → 敲一个字（先滚进视口，否则点的是屏幕外）
const et = await findPara('needle-in-a-haystack')
check('找到要改的段落', et !== null, JSON.stringify(et))
if (et) {
  await click(et.x, et.y)
  await sleep(200)
  for (const type of ['keyDown', 'keyUp']) {
    await send('Input.dispatchKeyEvent', {
      type,
      key: 'Z',
      code: 'KeyZ',
      windowsVirtualKeyCode: 90,
      nativeVirtualKeyCode: 90,
      text: type === 'keyDown' ? 'Z' : undefined,
      modifiers: 0,
    })
  }
  await sleep(200)
  const dirty = await evaluate(
    `JSON.stringify({ title: document.title, tabs: [...document.querySelectorAll('#tabs .tab-name')].map((e) => e.textContent), timer: window.__mdAutosave() })`,
  )
  check('输入后文档变脏', /●/.test(dirty), dirty)
  // 等自动保存（间隔 1 秒）
  await sleep(2500)
  const state = await evaluate(
    `JSON.stringify({ timer: window.__mdAutosave(), stats: document.querySelector('#stats').textContent.slice(-120), title: document.title })`,
  )
  console.log('  自动保存状态：', state)
  const onDisk = readFileSync(DOC, 'utf8')
  check(
    '自动保存把改动写到磁盘',
    onDisk.includes('Z'),
    `磁盘里${onDisk.includes('Z') ? '有' : '没有'} Z`,
  )
}

// 复原设置（别把用户的自动保存间隔留在 1 秒）
if (settingsBackup !== null) writeFileSync(SETTINGS, settingsBackup)
else if (existsSync(SETTINGS)) writeFileSync(SETTINGS, '{"theme":"light"}')

const bad = results.filter((r) => !r.ok)
console.log(`\n合计 ${results.length - bad.length}/${results.length} 通过`)
ws.close()
process.exit(bad.length === 0 ? 0 : 1)
