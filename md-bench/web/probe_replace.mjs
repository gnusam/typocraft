// 真窗口实测：查找替换（Ctrl+F 面板 → 替换 / 全部替换 / 上一个下一个 / 撤销）
//
// 用法：$env:CDP_PORT='9223'; node md-bench/web/probe_replace.mjs
import { writeFileSync } from 'node:fs'

const PORT = process.env.CDP_PORT ?? '9223'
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

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`)
}
const docText = () =>
  evaluate(`window.__TAURI_INTERNALS__.invoke('get_document_text', { tab: window.__mdTab() })`)
/** 面板里填查找词/替换词（走真实的 input 事件 → 触发去抖查询）。 */
const fill = (which, value) =>
  evaluate(`(() => {
    const inputs = document.querySelectorAll('#search-panel .panel-input')
    const el = inputs[${which}]
    el.value = ${JSON.stringify(value)}
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return 'ok'
  })()`)
/** 点面板里的按钮（按文字找）。 */
const clickBtn = (text) =>
  evaluate(`(() => {
    const b = [...document.querySelectorAll('#search-panel .panel-btn')].find((e) => e.textContent.includes(${JSON.stringify(text)}))
    if (!b) return 'no-btn'
    b.click()
    return 'ok'
  })()`)
const panelState = () =>
  evaluate(`(() => {
    const p = document.querySelector('#search-panel')
    const inputs = p.querySelectorAll('.panel-input')
    return JSON.stringify({
      hidden: p.hidden,
      count: p.querySelector('.panel-count')?.textContent ?? '',
      rows: p.querySelectorAll('.panel-row').length,
      cur: [...p.querySelectorAll('.panel-row')].findIndex((r) => r.classList.contains('cur')),
      display: getComputedStyle(p).display,
      focus: document.activeElement === inputs[0] ? 'find' : document.activeElement === inputs[1] ? 'replace' : (document.activeElement?.tagName ?? 'none'),
    })
  })()`)
/** 点一下正文（把焦点交回文档，Ctrl+Z 才有地方去）。 */
const focusDoc = async () => {
  const pos = JSON.parse(
    await evaluate(`(() => {
      const v = window.__md
      for (let i = 0; i < v.metaCount(); i++) {
        const m = v.metaAt(i); const el = v.nodeAt(i)
        if (!m || !el || m.kind !== 0) continue
        const p = el.querySelector('p')
        if (!p) continue
        const r = p.getBoundingClientRect()
        if (r.top < 0 || r.top > innerHeight - 40) continue
        return JSON.stringify({ x: r.left + 10, y: r.top + r.height / 2 })
      }
      return 'null'
    })()`),
  )
  if (!pos) return
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(pos.x), y: Math.round(pos.y), button: 'left', buttons: 1, clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(pos.x), y: Math.round(pos.y), button: 'left', buttons: 0, clickCount: 1 })
  await sleep(200)
}
/** 发一组真实的 Ctrl+key。 */
const ctrlKey = async (key, code, vk) => {
  for (const type of ['keyDown', 'keyUp']) {
    await send('Input.dispatchKeyEvent', {
      type,
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      text: type === 'keyDown' ? key : undefined,
      modifiers: 2, // Ctrl
    })
  }
  await sleep(300)
}

// ===== 1. 打开面板（Ctrl+F）=====
for (const type of ['keyDown', 'keyUp']) {
  await send('Input.dispatchKeyEvent', {
    type,
    key: 'f',
    code: 'KeyF',
    windowsVirtualKeyCode: 70,
    nativeVirtualKeyCode: 70,
    text: type === 'keyDown' ? 'f' : undefined,
    modifiers: 2, // Ctrl
  })
}
await sleep(400)
let st = JSON.parse(await panelState())
check('Ctrl+F 打开查找替换面板', st.hidden === false && st.display !== 'none', JSON.stringify(st))

// ===== 2. 搜 "needle"（夹具里有 2 处）=====
await fill(0, 'needle')
await sleep(700)
st = JSON.parse(await panelState())
check('搜到 2 处命中', st.rows === 2, JSON.stringify(st))
check('当前命中高亮在第 1 条', st.cur === 0, JSON.stringify(st))
check('计数显示 "1/2"', st.count === '1/2', `count=${st.count}`)

// ===== 3. 上一个 / 下一个 =====
await clickBtn('下一个')
await sleep(300)
st = JSON.parse(await panelState())
check('「下一个」跳到第 2 条', st.cur === 1, JSON.stringify(st))
await clickBtn('上一个')
await sleep(300)
st = JSON.parse(await panelState())
check('「上一个」回到第 1 条', st.cur === 0, JSON.stringify(st))

// ===== 3b. 点命中跳转：目标块必须滚进视口 =====
// bug D27：跳转曾把目标块顶出挂载窗口（对齐到滚动容器顶边 → 藏进顶栏底下 → 被卸载），
// 结果"跳到命中"跳了个寂寞（光标也落不下去）。
const hit2 = JSON.parse(
  await evaluate(`(async () => {
    const v = window.__md
    const hits = await window.__TAURI_INTERNALS__.invoke('search_document', { tab: window.__mdTab(), query: 'needle', limit: 5 })
    const u16 = hits[1].u16_start
    for (let i = v.metaCount() - 1; i >= 0; i--) {
      const m = v.metaAt(i)
      if (m && m.u16_start <= u16) return JSON.stringify({ block: i })
    }
    return JSON.stringify({ block: -1 })
  })()`),
)
await evaluate(`document.querySelectorAll('#search-panel .panel-row')[1].click()`)
await sleep(900)
const vis = JSON.parse(
  await evaluate(`(() => {
    const el = window.__md.nodeAt(${hit2.block})
    if (!el) return JSON.stringify({ mounted: false })
    const r = el.getBoundingClientRect()
    return JSON.stringify({ mounted: true, top: +r.top.toFixed(1), vh: innerHeight })
  })()`),
)
check(
  '点命中后目标块滚进视口',
  vis.mounted === true && vis.top >= 0 && vis.top < vis.vh,
  `块 ${hit2.block} ${JSON.stringify(vis)}`,
)
// 回到第 1 条命中，后面的替换步骤还要用它
await evaluate(`document.querySelectorAll('#search-panel .panel-row')[0].click()`)
await sleep(600)

// ===== 4. 替换当前命中 =====
await fill(1, '针')
await clickBtn('替换')
await sleep(700)
let text = await docText()
check('「替换」把当前命中换掉', text.includes('针-in-a-haystack'), text.slice(0, 60))
st = JSON.parse(await panelState())
check('替换后重搜，剩 1 处命中', st.rows === 1, JSON.stringify(st))
check('查找框仍然握着焦点（打字不会被抢走）', st.focus === 'find' || st.focus === 'replace', `focus=${st.focus}`)

// ===== 5. 撤销（先点一下正文把焦点交回文档）=====
await focusDoc()
await ctrlKey('z', 'KeyZ', 90)
text = await docText()
check(
  'Ctrl+Z 撤销替换',
  text.includes('needle-in-a-haystack') && !text.includes('针-in-a-haystack'),
  text.slice(0, 80),
)

// ===== 6. 全部替换 =====
// 夹具里两处 "needle"：第 1 处是 "needle-in-a-haystack"，第 2 处是 "第二处 needle 也在。"
await fill(0, 'needle')
await sleep(700)
st = JSON.parse(await panelState())
check('重搜又是 2 处命中', st.rows === 2, JSON.stringify(st))
await clickBtn('全部替换')
await sleep(1500)
text = await docText()
const zhen = (text.match(/针/g) ?? []).length
const needle = (text.match(/needle/g) ?? []).length
check('「全部替换」把所有命中换掉', zhen === 2 && needle === 0, `针×${zhen} needle×${needle}`)

// ===== 7. 全部替换的撤销（2 次）=====
await focusDoc()
for (let i = 0; i < 2; i++) await ctrlKey('z', 'KeyZ', 90)
text = await docText()
check(
  '全部替换可逐步撤销',
  (text.match(/needle/g) ?? []).length === 2,
  `needle×${(text.match(/needle/g) ?? []).length}`,
)

// ===== 8. 面板不能挡住文档（D23 回归）=====
st = JSON.parse(await panelState())
check('查找面板在但文档仍可点（面板不是全屏遮罩）', st.display !== 'none', JSON.stringify(st))
const shot = await send('Page.captureScreenshot', { format: 'png' })
writeFileSync(process.argv[2] ?? 'shot-replace.png', Buffer.from(shot.data, 'base64'))
console.log('已保存截图', process.argv[2] ?? 'shot-replace.png')

const bad = results.filter((r) => !r.ok)
console.log(`\n合计 ${results.length - bad.length}/${results.length} 通过`)
ws.close()
process.exit(bad.length === 0 ? 0 : 1)
