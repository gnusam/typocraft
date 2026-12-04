/**
 * 界面组件：标签栏 + 搜索面板 + 大纲面板 + 设置面板。
 *
 * 这一层**不含业务逻辑**——数据从哪来、点了要干什么，全靠回调注入。
 * 这样它可以脱离应用单独测（纯 DOM 操作）。
 */

/** 标签页的展示信息。 */
export type TabInfo = {
  id: string
  /** 文件名（未命名的新文档用"未命名"）。 */
  title: string
  dirty: boolean
}

/** 渲染标签栏。 */
export function renderTabs(
  host: HTMLElement,
  tabs: TabInfo[],
  curId: string,
  onSelect: (id: string) => void,
  onClose: (id: string) => void,
  onNew: () => void,
): void {
  host.textContent = ''
  for (const t of tabs) {
    const el = document.createElement('div')
    el.className = 'tab' + (t.id === curId ? ' cur' : '')
    el.dataset.tab = t.id
    el.title = t.title + (t.dirty ? ' · 有未保存的修改' : '')
    const name = document.createElement('span')
    name.className = 'tab-name'
    name.textContent = t.title
    const x = document.createElement('span')
    x.className = 'tab-x'
    x.textContent = '×'
    x.title = '关闭'
    x.onclick = (e) => {
      e.stopPropagation()
      onClose(t.id)
    }
    el.onclick = () => onSelect(t.id)
    el.appendChild(name)
    if (t.dirty) {
      const dot = document.createElement('span')
      dot.className = 'tab-dot'
      dot.title = '有未保存的修改'
      el.appendChild(dot)
    }
    el.appendChild(x)
    host.appendChild(el)
  }
  // 「+」按钮：新建文档
  const add = document.createElement('div')
  add.className = 'tab-add'
  add.textContent = '+'
  add.title = '新建文档'
  add.onclick = () => onNew()
  host.appendChild(add)
}

/** 查找替换面板的回调。 */
export type SearchPanelHandlers = {
  /** 查找框内容变了（已去抖）。 */
  onQuery: (q: string) => void
  onClose: () => void
  onPrev: () => void
  onNext: () => void
  /** 替换当前命中。 */
  onReplace: () => void
  /** 替换全部命中。 */
  onReplaceAll: () => void
}

/**
 * 查找替换面板。
 *
 * 结果列表点一下 = 选中该命中（面板**不关**，还要接着替换）；
 * 「替换」改当前命中，「全部替换」改全部命中。
 */
export function createSearchPanel(h: SearchPanelHandlers) {
  const el = document.createElement('div')
  el.id = 'search-panel'
  el.hidden = true
  const bar = document.createElement('div')
  bar.className = 'panel-bar'
  const input = document.createElement('input')
  input.type = 'text'
  input.placeholder = '搜索本文档…'
  input.className = 'panel-input'
  const count = document.createElement('span')
  count.className = 'panel-count'
  const close = document.createElement('button')
  close.textContent = '×'
  close.className = 'panel-x'
  close.onclick = () => h.onClose()
  bar.appendChild(input)
  bar.appendChild(count)
  bar.appendChild(close)

  // 替换行
  const repBar = document.createElement('div')
  repBar.className = 'panel-bar'
  const replaceInput = document.createElement('input')
  replaceInput.type = 'text'
  replaceInput.placeholder = '替换为…（留空 = 删除）'
  replaceInput.className = 'panel-input'
  const repBtn = document.createElement('button')
  repBtn.textContent = '替换'
  repBtn.className = 'panel-btn'
  repBtn.onclick = () => h.onReplace()
  const repAllBtn = document.createElement('button')
  repAllBtn.textContent = '全部替换'
  repAllBtn.className = 'panel-btn'
  repAllBtn.onclick = () => h.onReplaceAll()
  repBar.appendChild(replaceInput)
  repBar.appendChild(repBtn)
  repBar.appendChild(repAllBtn)

  // 上一个 / 下一个
  const navBar = document.createElement('div')
  navBar.className = 'panel-bar'
  const prevBtn = document.createElement('button')
  prevBtn.textContent = '↑ 上一个'
  prevBtn.className = 'panel-btn'
  prevBtn.onclick = () => h.onPrev()
  const nextBtn = document.createElement('button')
  nextBtn.textContent = '↓ 下一个'
  nextBtn.className = 'panel-btn'
  nextBtn.onclick = () => h.onNext()
  navBar.appendChild(prevBtn)
  navBar.appendChild(nextBtn)

  // 点按钮**不许抢焦点**：焦点留在查找框里，用户才能接着打字。
  for (const b of [repBtn, repAllBtn, prevBtn, nextBtn]) {
    b.addEventListener('mousedown', (e) => e.preventDefault())
  }

  const list = document.createElement('div')
  list.className = 'panel-list'
  el.appendChild(bar)
  el.appendChild(repBar)
  el.appendChild(navBar)
  el.appendChild(list)

  let timer = 0
  input.oninput = () => {
    clearTimeout(timer)
    timer = window.setTimeout(() => h.onQuery(input.value), 180)
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') h.onClose()
    // Enter = 下一个命中（多数编辑器的习惯）
    if (e.key === 'Enter') {
      e.preventDefault()
      h.onNext()
    }
    e.stopPropagation()
  }
  input.onkeydown = onKey
  replaceInput.onkeydown = onKey

  /** 结果行（用来高亮当前命中）。 */
  const rows: HTMLElement[] = []

  /** 高亮当前命中（-1 = 无），并把计数改成"第几/共几"。 */
  function setCurrent(idx: number): void {
    for (let i = 0; i < rows.length; i++) {
      rows[i].classList.toggle('cur', i === idx)
    }
    if (rows.length === 0) {
      count.textContent = ''
      return
    }
    count.textContent = idx >= 0 ? `${idx + 1}/${rows.length}` : `${rows.length}`
  }

  return {
    el,
    input,
    replaceInput,
    /** 显示面板并聚焦输入框。 */
    open(): void {
      el.hidden = false
      input.focus()
      input.select()
    },
    /** 填结果：每项是 {title, detail, onPick}。 */
    setResults(items: { title: string; detail: string; onPick: () => void }[], total: number): void {
      list.textContent = ''
      rows.length = 0
      for (const it of items) {
        const row = document.createElement('div')
        row.className = 'panel-row'
        const t = document.createElement('span')
        t.className = 'panel-row-title'
        t.textContent = it.title
        const d = document.createElement('span')
        d.className = 'panel-row-detail'
        d.textContent = it.detail
        row.appendChild(t)
        row.appendChild(d)
        row.onclick = it.onPick
        list.appendChild(row)
        rows.push(row)
      }
      setCurrent(-1)
      if (total > 0) count.textContent = `${total}`
    },
    /** 高亮当前命中（-1 = 无），并把计数改成"第几/共几"。 */
    setCurrent,
    close(): void {
      el.hidden = true
    },
    get visible(): boolean {
      return !el.hidden
    },
  }
}

/** 大纲面板（详细模式左侧栏）。 */
export function createOutlinePanel(onPick: (block: number) => void) {
  const el = document.createElement('aside')
  el.id = 'outline-panel'
  el.hidden = true
  const title = document.createElement('div')
  title.className = 'panel-title'
  const label = document.createElement('span')
  label.textContent = '大纲'
  const count = document.createElement('span')
  count.className = 'outline-count'
  count.textContent = ''
  title.appendChild(label)
  title.appendChild(count)
  const list = document.createElement('div')
  list.className = 'outline-list'
  el.appendChild(title)
  el.appendChild(list)
  const rows: { block: number; el: HTMLElement }[] = []

  return {
    el,
    toggle(): void {
      el.hidden = !el.hidden
    },
    setOpen(open: boolean): void {
      el.hidden = !open
    },
    get visible(): boolean {
      return !el.hidden
    },
    /** 高亮当前块之前最近的一级标题。 */
    setCurrent(block: number): void {
      let cur = -1
      for (let i = 0; i < rows.length; i++) {
        if (rows[i].block <= block) cur = i
        else break
      }
      rows.forEach((r, i) => r.el.classList.toggle('cur', i === cur))
    },
    /** 填大纲：每项 {level, text, block}。 */
    setItems(items: { level: number; text: string; block: number }[]): void {
      list.textContent = ''
      rows.length = 0
      count.textContent = items.length ? `${items.length} 项` : ''
      if (items.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'panel-empty'
        empty.textContent = '本文档没有标题'
        list.appendChild(empty)
        return
      }
      for (const it of items) {
        const row = document.createElement('div')
        row.className = 'outline-row'
        row.dataset.level = String(Math.max(1, Math.min(6, it.level)))
        row.dataset.block = String(it.block)
        row.textContent = it.text
        row.title = it.text
        row.onclick = () => onPick(it.block)
        list.appendChild(row)
        rows.push({ block: it.block, el: row })
      }
    },
  }
}

/** 应用设置的形状（与 Rust 侧 `app/settings.rs` 的 `Settings` 对应）。 */
export type Settings = {
  theme: string
  font_size: number
  image_folder: string
  autosave_secs: number
  s3: {
    endpoint: string
    bucket: string
    region: string
    public_base: string
  }
  recent: string[]
}

/** 窗口模式：极简只留顶栏与多标签；详细展开上下文栏、大纲、设置停靠与状态栏。 */
export type WindowMode = 'minimal' | 'detailed'

/** 前端本地偏好（不进 Rust Settings；存在 localStorage，换机器不迁移）。 */
export type SettingsPrefs = {
  mode: WindowMode
  colWidth: number
  spellcheck: boolean
  autoUpload: boolean
  showOutline: boolean
  /** 快速导出（更多菜单）用的默认格式。 */
  exportFormat: 'html' | 'pdf' | 'png'
}

/** 设置面板的回调。 */
export type SettingsPanelHandlers = {
  onSave: (s: Settings) => void
  onOpenRecent: (index: number) => void
  getPrefs: () => SettingsPrefs
  onPrefsChange: (p: SettingsPrefs) => void
  /** 点主题卡时即时预览（取消/关闭时不回滚，保持“立即生效”）。 */
  onThemePreview: (theme: string) => void
  /** 点字号分段时即时预览（需要虚拟滚动器重新校准）。 */
  onFontPreview: (px: number) => void
  /** 「导出」组里打开导出面板。 */
  onOpenExport: () => void
  /** 「导出」组里的快捷导出（直接拉起保存对话框）。 */
  onQuickExport: (kind: 'html' | 'pdf' | 'png') => void
}

/** 设置面板：详细模式是右侧停靠栏，极简模式是浮层。 */
export function createSettingsPanel(h: SettingsPanelHandlers) {
  const el = document.createElement('div')
  el.id = 'settings-panel'
  el.hidden = true

  const head = document.createElement('div')
  head.className = 'settings-head'
  const headText = document.createElement('div')
  const title = document.createElement('h3')
  title.textContent = '设置'
  const sub = document.createElement('p')
  sub.className = 'sub'
  sub.textContent = '改动立即生效，保存在本机'
  headText.appendChild(title)
  headText.appendChild(sub)
  const closeBtn = document.createElement('button')
  closeBtn.className = 'settings-close'
  closeBtn.type = 'button'
  closeBtn.textContent = '×'
  closeBtn.title = '收起设置 (Esc)'
  closeBtn.onclick = () => (el.hidden = true)
  head.appendChild(headText)
  head.appendChild(closeBtn)

  const body = document.createElement('div')
  body.className = 'settings-body'

  // ---- 外观 ----
  const gAppearance = group('外观')
  const cards = document.createElement('div')
  cards.className = 'theme-cards'
  let theme = 'light'
  const themeCards: { value: string; el: HTMLButtonElement }[] = []
  for (const [value, label] of [
    ['light', '浅色'],
    ['dark', '深色'],
    ['auto', '跟随系统'],
  ]) {
    const card = document.createElement('button')
    card.type = 'button'
    card.className = 'theme-card'
    card.dataset.theme = value
    const prev = document.createElement('span')
    prev.className = 'prev'
    for (let i = 0; i < 3; i++) prev.appendChild(document.createElement('i'))
    const cap = document.createElement('span')
    cap.className = 'cap'
    cap.textContent = label
    card.appendChild(prev)
    card.appendChild(cap)
    card.onclick = () => {
      theme = value
      paintTheme()
      h.onThemePreview(value)
    }
    cards.appendChild(card)
    themeCards.push({ value, el: card })
  }
  gAppearance.appendChild(cards)

  let fontSize = 0
  const fontSeg = document.createElement('span')
  fontSeg.className = 'settings-seg'
  const fontHint = document.createElement('span')
  fontHint.className = 'hint'
  fontHint.textContent = '16.5px · 行高 1.8'
  const fontButtons: { value: number; el: HTMLButtonElement }[] = []
  for (const [value, label] of [
    [15, '小'],
    [16.5, '标准'],
    [18, '大'],
  ] as const) {
    const b = document.createElement('button')
    b.type = 'button'
    b.dataset.font = String(value)
    b.textContent = label
    b.onclick = () => {
      fontSize = value
      paintFont()
      h.onFontPreview(value)
    }
    fontSeg.appendChild(b)
    fontButtons.push({ value, el: b })
  }
  gAppearance.appendChild(
    rowEl('正文字号', fontHint, fontSeg),
  )

  const colWidth = document.createElement('select')
  for (const w of [680, 744, 820]) {
    const o = document.createElement('option')
    o.value = String(w)
    o.textContent = `${w}px`
    colWidth.appendChild(o)
  }
  colWidth.onchange = () => {
    prefs.colWidth = Number(colWidth.value)
    h.onPrefsChange(prefs)
  }
  body.appendChild(gAppearance)

  // ---- 编辑器 ----
  const gEditor = group('编辑器')
  const modeSel = document.createElement('select')
  for (const [value, label] of [
    ['minimal', '极简模式'],
    ['detailed', '详细模式'],
  ]) {
    const o = document.createElement('option')
    o.value = value
    o.textContent = label
    modeSel.appendChild(o)
  }
  modeSel.onchange = () => {
    prefs.mode = modeSel.value === 'minimal' ? 'minimal' : 'detailed'
    h.onPrefsChange(prefs)
  }
  const modeHint = document.createElement('span')
  modeHint.className = 'hint'
  modeHint.textContent = '极简模式 / 详细模式'
  gEditor.appendChild(rowEl('窗口模式', modeHint, modeSel))
  gEditor.appendChild(rowEl('版心宽度', null, colWidth))

  const autosave = document.createElement('select')
  for (const secs of [0, 10, 30, 60]) {
    const o = document.createElement('option')
    o.value = String(secs)
    o.textContent = secs === 0 ? '关闭' : `${secs} 秒`
    autosave.appendChild(o)
  }
  gEditor.appendChild(rowEl('自动保存', hintEl('停止输入后触发'), autosave))

  const spell = switchEl(() => prefs.spellcheck, (v) => {
    prefs.spellcheck = v
    h.onPrefsChange(prefs)
  })
  gEditor.appendChild(rowEl('拼写检查', hintEl('代理输入框的浏览器拼写检查'), spell))
  body.appendChild(gEditor)

  // ---- 图片与文件 ----
  const gFiles = group('图片与文件')
  const imgFolder = document.createElement('input')
  imgFolder.type = 'text'
  imgFolder.placeholder = './assets'
  imgFolder.className = 'settings-input'
  gFiles.appendChild(rowEl('图片保存位置', hintEl('相对文档目录，空 = 默认'), imgFolder))

  const autoUpload = switchEl(() => prefs.autoUpload, (v) => {
    prefs.autoUpload = v
    h.onPrefsChange(prefs)
  })
  gFiles.appendChild(rowEl('粘贴图片时自动上传', hintEl('配置 S3 后生效'), autoUpload))
  body.appendChild(gFiles)

  // ---- 导出 ----
  const gExport = group('导出')
  const exportSel = document.createElement('select')
  for (const [value, label] of [
    ['html', 'HTML'],
    ['pdf', 'PDF'],
    ['png', 'PNG'],
  ]) {
    const o = document.createElement('option')
    o.value = value
    o.textContent = label
    exportSel.appendChild(o)
  }
  exportSel.onchange = () => {
    prefs.exportFormat = exportSel.value as SettingsPrefs['exportFormat']
    h.onPrefsChange(prefs)
  }
  gExport.appendChild(rowEl('默认格式', hintEl('更多菜单里的快速导出'), exportSel))
  const quick = document.createElement('span')
  quick.className = 'quick-export'
  for (const kind of ['html', 'pdf', 'png'] as const) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = kind.toUpperCase()
    b.title = `导出 ${kind.toUpperCase()}`
    b.onclick = () => h.onQuickExport(kind)
    quick.appendChild(b)
  }
  gExport.appendChild(rowEl('快速导出', hintEl('直接选择保存位置'), quick))
  const exportBtn = document.createElement('button')
  exportBtn.type = 'button'
  exportBtn.className = 'settings-reset'
  exportBtn.textContent = '打开导出面板…'
  exportBtn.onclick = () => h.onOpenExport()
  gExport.appendChild(rowEl('导出文档', null, exportBtn))
  body.appendChild(gExport)

  // ---- 高级：S3 + 最近打开 ----
  const advanced = document.createElement('details')
  advanced.className = 'settings-advanced'
  const summary = document.createElement('summary')
  summary.textContent = '高级：S3 上传与最近打开'
  advanced.appendChild(summary)

  const s3 = {
    endpoint: mkInput('S3 预签名服务地址', ''),
    bucket: mkInput('S3 bucket', ''),
    region: mkInput('S3 region', ''),
    public_base: mkInput('公开访问 URL 前缀', ''),
  }
  for (const k of Object.keys(s3) as (keyof typeof s3)[]) {
    advanced.appendChild(rowEl(s3[k].label, null, s3[k].input))
  }
  const recentTitle = document.createElement('p')
  recentTitle.className = 'settings-group-label'
  recentTitle.textContent = '最近打开'
  advanced.appendChild(recentTitle)
  const recentBox = document.createElement('div')
  recentBox.className = 'settings-recent'
  advanced.appendChild(recentBox)
  body.appendChild(advanced)

  // ---- 底部 ----
  const foot = document.createElement('div')
  foot.className = 'settings-foot'
  const note = document.createElement('span')
  note.className = 'note'
  note.textContent = '偏好保存在本机'
  const actions = document.createElement('div')
  actions.className = 'settings-actions'
  const resetBtn = document.createElement('button')
  resetBtn.type = 'button'
  resetBtn.className = 'settings-reset'
  resetBtn.textContent = '重置'
  resetBtn.id = 'settings-reset'
  resetBtn.onclick = () => reset()
  const saveBtn = document.createElement('button')
  saveBtn.type = 'button'
  saveBtn.className = 'settings-save'
  saveBtn.textContent = '完成'
  saveBtn.onclick = () => h.onSave(collect())
  actions.appendChild(resetBtn)
  actions.appendChild(saveBtn)
  foot.appendChild(note)
  foot.appendChild(actions)

  el.appendChild(head)
  el.appendChild(body)
  el.appendChild(foot)

  let prefs: SettingsPrefs = { ...h.getPrefs() }
  let recent: string[] = []

  function group(labelText: string): HTMLElement {
    const g = document.createElement('section')
    g.className = 'settings-group'
    const l = document.createElement('p')
    l.className = 'settings-group-label'
    l.textContent = labelText
    g.appendChild(l)
    return g
  }

  function hintEl(text: string): HTMLElement {
    const s = document.createElement('span')
    s.className = 'hint'
    s.textContent = text
    return s
  }

  function rowEl(labelText: string, hint: HTMLElement | null, control: HTMLElement): HTMLElement {
    const row = document.createElement('div')
    row.className = 'settings-row'
    const label = document.createElement('span')
    label.textContent = labelText
    if (hint) label.appendChild(hint)
    row.appendChild(label)
    row.appendChild(control)
    return row
  }

  function mkInput(labelText: string, value: string) {
    const input = document.createElement('input')
    input.type = 'text'
    input.value = value
    input.className = 'settings-input'
    return { label: labelText, input }
  }

  function switchEl(get: () => boolean, set: (v: boolean) => void): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'switch'
    b.setAttribute('role', 'switch')
    b.onclick = () => {
      const next = !get()
      set(next)
      paintSwitch(b, next)
    }
    return b
  }

  function paintTheme(): void {
    for (const c of themeCards) c.el.classList.toggle('on', c.value === theme)
  }

  function paintFont(): void {
    for (const b of fontButtons) b.el.classList.toggle('on', b.value === fontSize)
    fontHint.textContent = `${fontSize}px · 行高 1.8`
  }

  function paintSwitch(b: HTMLButtonElement, on: boolean): void {
    b.classList.toggle('on', on)
    b.setAttribute('aria-checked', on ? 'true' : 'false')
  }

  function paintPrefs(): void {
    modeSel.value = prefs.mode
    colWidth.value = String(prefs.colWidth)
    paintSwitch(spell, prefs.spellcheck)
    paintSwitch(autoUpload, prefs.autoUpload)
    exportSel.value = prefs.exportFormat
  }

  function reset(): void {
    theme = 'light'
    fontSize = 16.5
    prefs = { mode: 'detailed', colWidth: 744, spellcheck: false, autoUpload: true, showOutline: true, exportFormat: 'html' }
    imgFolder.value = ''
    autosave.value = '0'
    s3.endpoint.input.value = ''
    s3.bucket.input.value = ''
    s3.region.input.value = ''
    s3.public_base.input.value = ''
    paintTheme()
    paintFont()
    paintPrefs()
    h.onThemePreview(theme)
    h.onFontPreview(fontSize)
    h.onPrefsChange(prefs)
  }

  function collect(): Settings {
    return {
      theme,
      font_size: fontSize,
      image_folder: imgFolder.value.trim(),
      autosave_secs: Number(autosave.value) || 0,
      s3: {
        endpoint: s3.endpoint.input.value.trim(),
        bucket: s3.bucket.input.value.trim(),
        region: s3.region.input.value.trim(),
        public_base: s3.public_base.input.value.trim(),
      },
      recent: [],
    }
  }

  return {
    el,
    show(s: Settings): void {
      theme = s.theme || 'light'
      fontSize = s.font_size > 0 ? s.font_size : 16.5
      prefs = { ...h.getPrefs() }
      imgFolder.value = s.image_folder ?? ''
      autosave.value = String(s.autosave_secs ?? 0)
      s3.endpoint.input.value = s.s3?.endpoint ?? ''
      s3.bucket.input.value = s.s3?.bucket ?? ''
      s3.region.input.value = s.s3?.region ?? ''
      s3.public_base.input.value = s.s3?.public_base ?? ''
      paintTheme()
      paintFont()
      paintPrefs()
      recent = s.recent ?? []
      recentBox.textContent = ''
      recent.forEach((p, index) => {
        const row = document.createElement('div')
        row.className = 'settings-recent-row'
        row.textContent = p
        row.title = p
        row.onclick = () => h.onOpenRecent(index)
        recentBox.appendChild(row)
      })
      el.hidden = false
    },
    close(): void {
      el.hidden = true
    },
    get visible(): boolean {
      return !el.hidden
    },
    collect,
  }
}

/** 导出面板（HTML / PDF / PNG）。 */
export function createExportPanel(onPick: (kind: 'html' | 'pdf' | 'png') => void) {
  const el = document.createElement('div')
  el.id = 'export-panel'
  el.hidden = true
  const box = document.createElement('div')
  box.className = 'settings-box'
  const title = document.createElement('div')
  title.className = 'panel-title'
  title.textContent = '导出'
  box.appendChild(title)
  const desc = document.createElement('div')
  desc.className = 'settings-sub'
  desc.textContent = '导出整篇文档（PDF 直接写盘；PNG 临时全量渲染成一张长图）'
  box.appendChild(desc)
  const actions = document.createElement('div')
  actions.className = 'settings-actions'
  const mk = (label: string, kind: 'html' | 'pdf' | 'png') => {
    const b = document.createElement('button')
    b.textContent = label
    b.onclick = () => {
      el.hidden = true
      onPick(kind)
    }
    actions.appendChild(b)
  }
  mk('导出 HTML', 'html')
  mk('导出 PDF', 'pdf')
  mk('导出 PNG', 'png')
  const close = document.createElement('button')
  close.textContent = '关闭'
  close.onclick = () => (el.hidden = true)
  actions.appendChild(close)
  box.appendChild(actions)
  el.appendChild(box)
  el.onclick = (e) => {
    if (e.target === el) el.hidden = true
  }
  return {
    el,
    show(): void {
      el.hidden = false
    },
    close(): void {
      el.hidden = true
    },
    get visible(): boolean {
      return !el.hidden
    },
  }
}

/** 右键菜单项。 */
export type ContextMenuItem =
  | { label: string; hint?: string; onPick: () => void }
  | { sep: true }

/**
 * 右键上下文菜单（段落命令 + 常用操作）。
 *
 * 按下菜单项时**不能**让焦点离开代理 textarea —— 焦点一丢，
 * 键盘输入就打到 body 上去了（用户会以为编辑器坏了）。
 * 所以这里在 mousedown 上 preventDefault。
 */
export function createContextMenu(items: ContextMenuItem[]) {
  const el = document.createElement('div')
  el.id = 'ctx-menu'
  el.hidden = true
  for (const it of items) {
    if ('sep' in it) {
      const s = document.createElement('div')
      s.className = 'ctx-sep'
      el.appendChild(s)
      continue
    }
    const row = document.createElement('div')
    row.className = 'ctx-item'
    const label = document.createElement('span')
    label.textContent = it.label
    row.appendChild(label)
    if (it.hint) {
      const hint = document.createElement('span')
      hint.className = 'ctx-hint'
      hint.textContent = it.hint
      row.appendChild(hint)
    }
    row.onclick = () => {
      hide()
      it.onPick()
    }
    el.appendChild(row)
  }
  el.addEventListener('mousedown', (e) => e.preventDefault())

  function hide(): void {
    el.hidden = true
  }

  // 点外面 / 按 Esc / 滚动 → 关掉
  document.addEventListener('mousedown', (e) => {
    if (!el.hidden && !el.contains(e.target as Node)) hide()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hide()
  })
  window.addEventListener('scroll', hide, true)

  return {
    el,
    /** 在屏幕坐标 (x, y) 处弹出（越界时往里收）。 */
    show(x: number, y: number): void {
      el.hidden = false
      el.style.left = '0px'
      el.style.top = '0px'
      const w = el.offsetWidth
      const h = el.offsetHeight
      el.style.left = `${Math.max(8, Math.min(x, window.innerWidth - w - 8))}px`
      el.style.top = `${Math.max(8, Math.min(y, window.innerHeight - h - 8))}px`
    },
    hide,
    get visible(): boolean {
      return !el.hidden
    },
  }
}

/** 上传队列面板（图片传到 S3 时的进度）。 */
export function createUploadPanel() {
  const el = document.createElement('div')
  el.id = 'upload-panel'
  el.hidden = true
  const title = document.createElement('div')
  title.className = 'panel-title'
  title.textContent = '上传队列'
  const list = document.createElement('div')
  list.className = 'upload-list'
  el.appendChild(title)
  el.appendChild(list)

  return {
    el,
    /** 更新队列：每项 {name, state, progress, error}。 */
    setTasks(tasks: { name: string; state: string; progress: number; error?: string }[]): void {
      list.textContent = ''
      el.hidden = tasks.length === 0
      for (const t of tasks) {
        const row = document.createElement('div')
        row.className = 'upload-row'
        const n = document.createElement('span')
        n.className = 'upload-name'
        n.textContent = t.name
        const s = document.createElement('span')
        s.className = 'upload-state'
        s.textContent = t.error ? `失败：${t.error}` : t.state
        row.appendChild(n)
        row.appendChild(s)
        list.appendChild(row)
      }
    },
  }
}
