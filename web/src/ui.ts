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
    const name = document.createElement('span')
    name.className = 'tab-name'
    name.textContent = (t.dirty ? '● ' : '') + t.title
    name.onclick = () => onSelect(t.id)
    const x = document.createElement('span')
    x.className = 'tab-x'
    x.textContent = '×'
    x.title = '关闭'
    x.onclick = (e) => {
      e.stopPropagation()
      onClose(t.id)
    }
    el.appendChild(name)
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

/** 大纲面板（侧栏）。 */
export function createOutlinePanel(onPick: (block: number) => void) {
  const el = document.createElement('aside')
  el.id = 'outline-panel'
  el.hidden = true
  const title = document.createElement('div')
  title.className = 'panel-title'
  title.textContent = '大纲'
  const list = document.createElement('div')
  list.className = 'outline-list'
  el.appendChild(title)
  el.appendChild(list)

  return {
    el,
    toggle(): void {
      el.hidden = !el.hidden
    },
    get visible(): boolean {
      return !el.hidden
    },
    /** 填大纲：每项 {level, text, block}。 */
    setItems(items: { level: number; text: string; block: number }[]): void {
      list.textContent = ''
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
        row.style.paddingLeft = `${8 + (it.level - 1) * 14}px`
        row.textContent = it.text
        row.onclick = () => onPick(it.block)
        list.appendChild(row)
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

/** 设置面板。 */
export function createSettingsPanel(
  onSave: (s: Settings) => void,
  onOpenRecent: (index: number) => void,
) {
  const el = document.createElement('div')
  el.id = 'settings-panel'
  el.hidden = true
  const box = document.createElement('div')
  box.className = 'settings-box'
  const title = document.createElement('div')
  title.className = 'panel-title'
  title.textContent = '设置'

  const fields: HTMLInputElement[] = []
  const mk = (label: string, value: string, type = 'text') => {
    const row = document.createElement('label')
    row.className = 'settings-row'
    const l = document.createElement('span')
    l.textContent = label
    const i = document.createElement('input')
    i.type = type
    i.value = value
    fields.push(i)
    row.appendChild(l)
    row.appendChild(i)
    box.appendChild(row)
    return i
  }

  const themeSel = document.createElement('select')
  const themeRow = document.createElement('label')
  themeRow.className = 'settings-row'
  const themeLabel = document.createElement('span')
  themeLabel.textContent = '主题'
  for (const [v, t] of [
    ['light', '浅色'],
    ['dark', '深色'],
    ['auto', '跟随系统'],
  ]) {
    const o = document.createElement('option')
    o.value = v
    o.textContent = t
    themeSel.appendChild(o)
  }
  themeRow.appendChild(themeLabel)
  themeRow.appendChild(themeSel)
  box.appendChild(themeRow)

  const fontInput = mk('字号（px，0 = 默认）', '0', 'number')
  const imgFolder = mk('图片目录（相对文档，空 = 默认）', '')
  const autosave = mk('自动保存间隔（秒，0 = 关）', '0', 'number')
  const s3Endpoint = mk('S3 预签名服务地址', '')
  const s3Bucket = mk('S3 bucket', '')
  const s3Region = mk('S3 region', '')
  const s3Public = mk('公开访问 URL 前缀', '')

  const recentBox = document.createElement('div')
  recentBox.className = 'settings-recent'

  const saveBtn = document.createElement('button')
  saveBtn.textContent = '保存'
  saveBtn.className = 'settings-save'
  const closeBtn = document.createElement('button')
  closeBtn.textContent = '关闭'
  closeBtn.className = 'settings-close'
  closeBtn.onclick = () => el.hidden = true

  box.appendChild(title)
  box.appendChild(themeRow)
  // 输入框**已经在** mk() 里连同它的行加进 box 了 —— 这里再 append 一次
  // 会把输入框从行里**拽出来**（行里只剩标签），布局就散了。
  const recentTitle = document.createElement('div')
  recentTitle.className = 'settings-sub'
  recentTitle.textContent = '最近打开'
  box.appendChild(recentTitle)
  box.appendChild(recentBox)
  const actions = document.createElement('div')
  actions.className = 'settings-actions'
  actions.appendChild(saveBtn)
  actions.appendChild(closeBtn)
  box.appendChild(actions)
  el.appendChild(box)

  el.onclick = (e) => {
    if (e.target === el) el.hidden = true
  }

  /** 收集面板上的值。 */
  function collect(): Settings {
    return {
      theme: themeSel.value,
      font_size: Number(fontInput.value) || 0,
      image_folder: imgFolder.value,
      autosave_secs: Number(autosave.value) || 0,
      s3: {
        endpoint: s3Endpoint.value.trim(),
        bucket: s3Bucket.value.trim(),
        region: s3Region.value.trim(),
        public_base: s3Public.value.trim(),
      },
      recent: [],
    }
  }
  // 「保存」按钮必须真的调 onSave —— 少了这一句，面板改了等于没改。
  saveBtn.onclick = () => onSave(collect())

  return {
    el,
    show(s: Settings): void {
      themeSel.value = s.theme || 'light'
      const inputs = [fontInput, imgFolder, autosave, s3Endpoint, s3Bucket, s3Region, s3Public]
      const values = [
        String(s.font_size ?? 0),
        s.image_folder ?? '',
        String(s.autosave_secs ?? 0),
        s.s3?.endpoint ?? '',
        s.s3?.bucket ?? '',
        s.s3?.region ?? '',
        s.s3?.public_base ?? '',
      ]
      inputs.forEach((i, k) => (i.value = values[k]))
      recentBox.textContent = ''
      ;(s.recent ?? []).forEach((p, index) => {
        const row = document.createElement('div')
        row.className = 'settings-recent-row'
        row.textContent = p
        row.onclick = () => onOpenRecent(index)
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
  desc.textContent = '导出整篇文档（PNG 会临时全量渲染成一张长图）'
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
  mk('导出 PDF（系统打印）', 'pdf')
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
