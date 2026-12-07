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
  history_limit: number
  history_days: number
  s3: {
    endpoint: string
    bucket: string
    region: string
    public_base: string
  }
  sync: {
    enabled: boolean
    auto: boolean
    endpoint: string
    bucket: string
    region: string
    prefix: string
    root: string
    access_key: string
    secret_key: string
    has_secret: boolean
  }
  recent: string[]
  /** 笔记库目录。空 = 还没选。 */
  notes_root: string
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

/** 阅读排版是**当前文档**的视图状态，不进全局设置。 */
export type ReadingView = {
  fontSize: number
  colWidth: number
}

/** 设置面板的回调。 */
export type SettingsPanelHandlers = {
  onSave: (s: Settings) => void
  getPrefs: () => SettingsPrefs
  onPrefsChange: (p: SettingsPrefs) => void
  /** 点主题卡时即时预览（取消/关闭时不回滚，保持“立即生效”）。 */
  onThemePreview: (theme: string) => void
  /** 「导出」组里打开导出面板。 */
  onOpenExport: () => void
  /** 「导出」组里的快捷导出（直接拉起保存对话框）。 */
  onQuickExport: (kind: 'html' | 'pdf' | 'png') => void
  /** 测试 S3 预签名服务（不真正上传文件）。 */
  onTestS3: (cfg: Settings['s3']) => Promise<string>
  /** 测试 S3 文件同步配置。 */
  onTestSync: (cfg: Settings['sync']) => Promise<string>
  onPickSyncRoot: () => Promise<string | null>
  onOpenTrash: () => void
}

/** 阅读设置独立浮层：只作用于当前文档，不进入应用设置。 */
export type ReadingPopoverHandlers = {
  getReading: () => ReadingView
  getDefaults: () => ReadingView
  getLabel: () => string
  onChange: (r: ReadingView) => void
  onReset: () => void
  isDocked: () => boolean
  onToggleDock: () => boolean
  onClose: () => void
}

/** 应用设置：完整设置页，左侧分区，不再和当前文档的阅读排版混在一起。 */
export function createSettingsPage(h: SettingsPanelHandlers) {
  const el = document.createElement('div')
  el.id = 'settings-page'
  el.className = 'settings-page'
  el.hidden = true

  const head = document.createElement('div')
  head.className = 'settings-page-head'
  const headText = document.createElement('div')
  const title = document.createElement('h1')
  title.textContent = '应用设置'
  const sub = document.createElement('p')
  sub.textContent = '应用级偏好，不包含当前文档的阅读排版'
  headText.appendChild(title)
  headText.appendChild(sub)
  const closeBtn = document.createElement('button')
  closeBtn.className = 'settings-page-close'
  closeBtn.type = 'button'
  closeBtn.textContent = '完成'
  closeBtn.title = '保存并关闭 (Esc)'
  closeBtn.onclick = () => finish()
  head.appendChild(headText)
  head.appendChild(closeBtn)

  const shell = document.createElement('div')
  shell.className = 'settings-shell'
  const nav = document.createElement('aside')
  nav.className = 'settings-nav'
  nav.setAttribute('aria-label', '设置分区')
  const body = document.createElement('main')
  body.className = 'settings-content'
  shell.appendChild(nav)
  shell.appendChild(body)
  el.appendChild(head)
  el.appendChild(shell)

  // 下面沿用现有表单控件，先挂到 staging，最后再按分区移动。
  const appPane = document.createElement('div')

  // ---- 应用设置 / 外观 ----
  const gAppearance = group('主题')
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
  appPane.appendChild(gAppearance)

  // ---- 应用设置 / 工作区 ----
  const gWorkspace = group('窗口布局')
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
  gWorkspace.appendChild(
    rowEl('窗口模式', hintEl('极简只留顶栏，详细展开大纲与状态栏'), modeSel),
  )
  const outlineSwitch = switchEl(() => prefs.showOutline, (v) => {
    prefs.showOutline = v
    h.onPrefsChange(prefs)
  })
  gWorkspace.appendChild(rowEl('显示大纲', hintEl('详细模式下显示左侧大纲'), outlineSwitch))
  appPane.appendChild(gWorkspace)

  // ---- 应用设置 / 编辑 ----
  const gEditor = group('编辑行为')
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
  appPane.appendChild(gEditor)

  // ---- 应用设置 / 版本历史 ----
  const gHistory = group('保留规则')
  const historyLimit = document.createElement('select')
  for (const n of [50, 100, 200, 500]) {
    const o = document.createElement('option')
    o.value = String(n)
    o.textContent = `${n} 版`
    historyLimit.appendChild(o)
  }
  const historyDays = document.createElement('select')
  for (const [value, label] of [
    ['0', '永久'],
    ['30', '30 天'],
    ['90', '90 天'],
    ['365', '365 天'],
  ]) {
    const o = document.createElement('option')
    o.value = value
    o.textContent = label
    historyDays.appendChild(o)
  }
  gHistory.appendChild(rowEl('每个文件保留', hintEl('超出后删最旧的'), historyLimit))
  gHistory.appendChild(rowEl('保留时长', hintEl('超过天数的旧版本清理'), historyDays))
  appPane.appendChild(gHistory)

  // ---- 应用设置 / 图片与文件 ----
  const gFiles = group('图片与附件')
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
  appPane.appendChild(gFiles)

  // ---- 应用设置 / S3 上传 ----
  const gS3 = document.createElement('section')
  gS3.className = 'settings-group settings-s3'
  const s3Head = document.createElement('div')
  s3Head.className = 'settings-s3-head'
  const s3Label = document.createElement('p')
  s3Label.className = 'settings-group-label'
  s3Label.textContent = 'S3 图片上传'
  const s3Badge = document.createElement('span')
  s3Badge.className = 'settings-badge'
  s3Head.appendChild(s3Label)
  s3Head.appendChild(s3Badge)
  gS3.appendChild(s3Head)

  const s3Endpoint = s3Field('预签名服务地址', 'https://api.example.com/presign')
  const s3Bucket = s3Field('存储桶（Bucket）', 'my-bucket')
  const s3Region = s3Field('区域（Region）', 'ap-northeast-1')
  const s3Public = s3Field('公开访问 URL 前缀', 'https://cdn.example.com')
  gS3.appendChild(s3Endpoint.el)
  const s3Grid = document.createElement('div')
  s3Grid.className = 'settings-field-grid'
  s3Grid.appendChild(s3Bucket.el)
  s3Grid.appendChild(s3Region.el)
  gS3.appendChild(s3Grid)
  gS3.appendChild(s3Public.el)

  const s3Note = document.createElement('p')
  s3Note.className = 'settings-note'
  s3Note.textContent = '密钥只留在预签名服务，本地不存 AWS 密钥。测试只发起预签名请求，不上传文件。'
  gS3.appendChild(s3Note)

  const s3TestRow = document.createElement('div')
  s3TestRow.className = 'settings-test-row'
  const s3Test = document.createElement('button')
  s3Test.type = 'button'
  s3Test.className = 'settings-test'
  s3Test.textContent = '测试连接'
  const s3Result = document.createElement('span')
  s3Result.className = 'settings-test-result'
  s3TestRow.appendChild(s3Test)
  s3TestRow.appendChild(s3Result)
  gS3.appendChild(s3TestRow)
  appPane.appendChild(gS3)

  // ---- 应用设置 / S3 文件同步 ----
  const syncDetails = document.createElement('details')
  syncDetails.className = 'settings-advanced settings-sync'
  const syncSummary = document.createElement('summary')
  const syncSummaryText = document.createElement('span')
  syncSummaryText.textContent = 'S3 文件同步'
  const syncBadge = document.createElement('span')
  syncBadge.className = 'settings-badge'
  syncSummary.appendChild(syncSummaryText)
  syncSummary.appendChild(syncBadge)
  syncDetails.appendChild(syncSummary)
  const syncBody = document.createElement('div')
  syncBody.className = 'settings-sync-body'
  syncDetails.appendChild(syncBody)

  let syncEnabledOn = false
  let syncAutoOn = false
  let syncHasSecret = false
  const syncEnable = switchEl(() => syncEnabledOn, (v) => {
    syncEnabledOn = v
    paintSyncState()
  })
  syncBody.appendChild(rowEl('启用文件同步', hintEl('手动或自动同步当前文件'), syncEnable))
  const syncAuto = switchEl(() => syncAutoOn, (v) => {
    syncAutoOn = v
  })
  syncBody.appendChild(rowEl('保存后自动同步', hintEl('只同步当前文档；失败不阻塞保存'), syncAuto))

  const syncRoot = syncField('本地同步根目录', '例如 /Users/me/Notes')
  const syncRootBtn = document.createElement('button')
  syncRootBtn.type = 'button'
  syncRootBtn.className = 'settings-inline-action'
  syncRootBtn.textContent = '选择文件夹…'
  syncRootBtn.onclick = () => {
    void h.onPickSyncRoot().then((p) => {
      if (p) {
        syncRoot.input.value = p
        paintSyncState()
      }
    })
  }
  syncRoot.el.appendChild(syncRootBtn)
  const syncEndpoint = syncField('S3 API 地址', 'https://s3.example.com')
  const syncBucket = syncField('存储桶（Bucket）', 'my-notes')
  const syncRegion = syncField('区域（Region）', 'us-east-1')
  const syncPrefix = syncField('远端路径前缀', 'notes/（可空）')
  const syncAccess = syncField('Access Key ID', '')
  const syncSecret = syncField('Secret Access Key', '已保存在系统钥匙串时留空', 'password')
  syncBody.appendChild(syncRoot.el)
  syncBody.appendChild(syncEndpoint.el)
  const syncGrid = document.createElement('div')
  syncGrid.className = 'settings-field-grid'
  syncGrid.appendChild(syncBucket.el)
  syncGrid.appendChild(syncRegion.el)
  syncBody.appendChild(syncGrid)
  syncBody.appendChild(syncPrefix.el)
  syncBody.appendChild(syncAccess.el)
  syncBody.appendChild(syncSecret.el)

  const syncNote = document.createElement('p')
  syncNote.className = 'settings-note'
  syncNote.textContent =
    '只同步当前文件。S3 地址填服务端点（如 s3.us-east-1.amazonaws.com），不是 bucket 域名；对象按“前缀 + 文件相对同步根目录的路径”保存。密钥保存在本机设置文件；本地未改会取回远端，双方都改时另存 remote 副本，不覆盖本地。'
  syncBody.appendChild(syncNote)

  const syncTestRow = document.createElement('div')
  syncTestRow.className = 'settings-test-row'
  const syncTest = document.createElement('button')
  syncTest.type = 'button'
  syncTest.className = 'settings-test'
  syncTest.textContent = '测试连接'
  const syncResult = document.createElement('span')
  syncResult.className = 'settings-test-result'
  syncTestRow.appendChild(syncTest)
  syncTestRow.appendChild(syncResult)
  syncBody.appendChild(syncTestRow)
  appPane.appendChild(syncDetails)


  // ---- 应用设置 / 导出 ----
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
  appPane.appendChild(gExport)

  // ---- 分区导航 ----
  const categories: { id: string; label: string; hint: string; items: HTMLElement[] }[] = [
    { id: 'appearance', label: '外观与工作区', hint: '主题、窗口、大纲', items: [gAppearance, gWorkspace] },
    { id: 'editor', label: '编辑器', hint: '自动保存、拼写检查', items: [gEditor] },
    { id: 'files', label: '文件与图片', hint: '附件位置、S3 图片上传', items: [gFiles, gS3] },
    { id: 'sync', label: '同步', hint: 'S3 文件同步、自动同步', items: [syncDetails] },
    { id: 'history', label: '版本与回收站', hint: '保留策略、文件恢复', items: [gHistory] },
    { id: 'export', label: '导出', hint: '默认格式、快速导出', items: [gExport] },
  ]
  const categoriesEl: HTMLElement[] = []
  const navButtons: HTMLButtonElement[] = []
  let activeCategory = 'appearance'

  for (const cat of categories) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'settings-nav-item'
    btn.dataset.category = cat.id
    const label = document.createElement('span')
    label.className = 'settings-nav-label'
    label.textContent = cat.label
    const hint = document.createElement('span')
    hint.className = 'settings-nav-hint'
    hint.textContent = cat.hint
    btn.appendChild(label)
    btn.appendChild(hint)
    btn.onclick = () => setCategory(cat.id)
    nav.appendChild(btn)
    navButtons.push(btn)

    const section = document.createElement('section')
    section.className = 'settings-category'
    section.dataset.category = cat.id
    const catHead = document.createElement('div')
    catHead.className = 'settings-category-head'
    const h2 = document.createElement('h2')
    h2.textContent = cat.label
    catHead.appendChild(h2)
    section.appendChild(catHead)
    for (const item of cat.items) section.appendChild(item)
    if (cat.id === 'history') {
      const openTrash = document.createElement('button')
      openTrash.type = 'button'
      openTrash.className = 'settings-reset'
      openTrash.textContent = '打开回收站…'
      openTrash.onclick = () => {
        el.hidden = true
        h.onOpenTrash()
      }
      section.appendChild(rowEl('文件回收站', hintEl('恢复或彻底删除已删除的文件'), openTrash))
    }
    body.appendChild(section)
    categoriesEl.push(section)
  }

  function setCategory(id: string): void {
    activeCategory = id
    for (const b of navButtons) {
      const on = b.dataset.category === id
      b.classList.toggle('active', on)
      b.setAttribute('aria-current', on ? 'page' : 'false')
    }
    for (const section of categoriesEl) {
      section.hidden = section.dataset.category !== id
    }
    body.scrollTop = 0
  }

  // ---- 底部 ----
  const foot = document.createElement('div')
  foot.className = 'settings-page-foot'
  const note = document.createElement('span')
  note.className = 'settings-page-note'
  note.textContent = '设置保存在本机'
  const actions = document.createElement('div')
  actions.className = 'settings-actions'
  const resetBtn = document.createElement('button')
  resetBtn.type = 'button'
  resetBtn.className = 'settings-reset'
  resetBtn.textContent = '重置应用设置'
  resetBtn.id = 'settings-reset'
  resetBtn.onclick = () => {
    if (window.confirm('把应用设置恢复为默认值？阅读排版不会被重置。')) {
      resetApp()
      markDirty()
    }
  }
  const saveBtn = document.createElement('button')
  saveBtn.type = 'button'
  saveBtn.className = 'settings-save'
  saveBtn.textContent = '完成'
  saveBtn.onclick = () => finish()
  actions.appendChild(resetBtn)
  actions.appendChild(saveBtn)
  foot.appendChild(note)
  foot.appendChild(actions)
  el.appendChild(foot)

  let prefs: SettingsPrefs = { ...h.getPrefs() }
  let defaultFontSize = 16.5
  let s3TestSeq = 0
  let settingsDirty = false

  function updateDirty(): void {
    note.textContent = settingsDirty ? '有未保存更改 · 完成或 Esc 保存' : '设置保存在本机'
    note.classList.toggle('has-unsaved', settingsDirty)
    saveBtn.classList.toggle('has-unsaved', settingsDirty)
  }

  function markDirty(): void {
    if (settingsDirty) return
    settingsDirty = true
    updateDirty()
  }

  el.addEventListener('input', markDirty)
  el.addEventListener('change', markDirty)
  el.addEventListener('click', (e) => {
    const target = e.target as HTMLElement
    if (target.closest('.switch, .theme-card')) markDirty()
  })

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

  function s3Field(labelText: string, placeholder: string): { el: HTMLElement; input: HTMLInputElement } {
    const wrap = document.createElement('div')
    wrap.className = 'settings-field'
    const label = document.createElement('label')
    const l = document.createElement('span')
    l.textContent = labelText
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'settings-input settings-input-wide'
    input.placeholder = placeholder
    input.spellcheck = false
    label.appendChild(l)
    label.appendChild(input)
    wrap.appendChild(label)
    input.addEventListener('input', () => {
      s3Result.textContent = '未测试'
      s3Result.className = 'settings-test-result'
      paintS3State()
    })
    return { el: wrap, input }
  }

  function syncField(
    labelText: string,
    placeholder: string,
    type: 'text' | 'password' = 'text',
  ): { el: HTMLElement; input: HTMLInputElement } {
    const wrap = document.createElement('div')
    wrap.className = 'settings-field'
    const label = document.createElement('label')
    const l = document.createElement('span')
    l.textContent = labelText
    const input = document.createElement('input')
    input.type = type
    input.className = 'settings-input settings-input-wide'
    input.placeholder = placeholder
    input.spellcheck = false
    input.autocomplete = 'off'
    label.appendChild(l)
    label.appendChild(input)
    wrap.appendChild(label)
    input.addEventListener('input', paintSyncState)
    return { el: wrap, input }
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

  function paintSwitch(b: HTMLButtonElement, on: boolean): void {
    b.classList.toggle('on', on)
    b.setAttribute('aria-checked', on ? 'true' : 'false')
  }

  function paintPrefs(): void {
    modeSel.value = prefs.mode
    paintSwitch(spell, prefs.spellcheck)
    paintSwitch(outlineSwitch, prefs.showOutline)
    paintSwitch(autoUpload, prefs.autoUpload)
    exportSel.value = prefs.exportFormat
  }

  function readS3(): Settings['s3'] {
    return {
      endpoint: s3Endpoint.input.value.trim(),
      bucket: s3Bucket.input.value.trim(),
      region: s3Region.input.value.trim(),
      public_base: s3Public.input.value.trim(),
    }
  }

  function paintS3State(): void {
    const cfg = readS3()
    const configured = !!cfg.endpoint && !!cfg.bucket && !!cfg.region
    s3Badge.textContent = configured ? '已配置' : '未配置'
    s3Badge.classList.toggle('on', configured)
    s3Test.disabled = !configured
    autoUpload.disabled = !configured
    if (!configured) paintSwitch(autoUpload, false)
    else paintSwitch(autoUpload, prefs.autoUpload)
  }

  function readSync(): Settings['sync'] {
    return {
      enabled: syncEnabledOn,
      auto: syncAutoOn,
      endpoint: syncEndpoint.input.value.trim(),
      bucket: syncBucket.input.value.trim(),
      region: syncRegion.input.value.trim(),
      prefix: syncPrefix.input.value.trim(),
      root: syncRoot.input.value.trim(),
      access_key: syncAccess.input.value.trim(),
      secret_key: syncSecret.input.value,
      has_secret: syncHasSecret || !!syncSecret.input.value,
    }
  }

  function paintSyncState(): void {
    const cfg = readSync()
    const testable =
      !!cfg.endpoint && !!cfg.bucket && !!cfg.region && !!cfg.access_key && (!!cfg.secret_key || cfg.has_secret)
    const configured = testable && !!cfg.root
    syncBadge.textContent = cfg.enabled ? (configured ? '已启用' : '配置不完整') : '未启用'
    syncBadge.classList.toggle('on', cfg.enabled && configured)
    paintSwitch(syncEnable, syncEnabledOn)
    paintSwitch(syncAuto, syncAutoOn)
    syncTest.disabled = !testable
    syncAuto.disabled = !cfg.enabled
  }

  syncTest.onclick = () => {
    syncTest.disabled = true
    syncTest.textContent = '测试中…'
    syncResult.textContent = '测试中…'
    syncResult.className = 'settings-test-result'
    h.onTestSync(readSync())
      .then((msg) => {
        syncResult.textContent = msg
        syncResult.className = 'settings-test-result ok'
      })
      .catch((e) => {
        const msg = String(e?.message ?? e).replace(/^Error:\s*/, '')
        syncResult.textContent = msg
        syncResult.className = 'settings-test-result err'
      })
      .finally(() => {
        syncTest.disabled = false
        syncTest.textContent = '测试连接'
        paintSyncState()
      })
  }

  function resetApp(): void {
    theme = 'light'
    prefs = {
      mode: 'detailed',
      colWidth: 744,
      spellcheck: false,
      autoUpload: true,
      showOutline: true,
      exportFormat: 'html',
    }
    imgFolder.value = ''
    autosave.value = '0'
    historyLimit.value = '100'
    historyDays.value = '90'
    s3Endpoint.input.value = ''
    s3Bucket.input.value = ''
    s3Region.input.value = ''
    s3Public.input.value = ''
    syncEnabledOn = false
    syncAutoOn = false
    syncHasSecret = false
    syncRoot.input.value = ''
    syncEndpoint.input.value = ''
    syncBucket.input.value = ''
    syncRegion.input.value = ''
    syncPrefix.input.value = ''
    syncAccess.input.value = ''
    syncSecret.input.value = ''
    syncResult.textContent = ''
    paintTheme()
    paintPrefs()
    paintS3State()
    paintSyncState()
    h.onThemePreview(theme)
    h.onPrefsChange(prefs)
  }

  let notesRoot = ''

  function collect(): Settings {
    return {
      theme,
      font_size: defaultFontSize,
      image_folder: imgFolder.value.trim(),
      autosave_secs: Number(autosave.value) || 0,
      history_limit: Number(historyLimit.value) || 100,
      history_days: Number(historyDays.value) || 0,
      s3: readS3(),
      sync: readSync(),
      recent: [],
      notes_root: notesRoot,
    }
  }

  s3Test.onclick = () => {
    const seq = ++s3TestSeq
    s3Test.disabled = true
    s3Test.textContent = '测试中…'
    s3Result.textContent = '测试中…'
    s3Result.className = 'settings-test-result'
    h.onTestS3(readS3())
      .then((msg) => {
        if (seq !== s3TestSeq) return
        s3Result.textContent = msg
        s3Result.className = 'settings-test-result ok'
      })
      .catch((e) => {
        if (seq !== s3TestSeq) return
        const msg = String(e?.message ?? e).replace(/^Error:\s*/, '')
        s3Result.textContent = msg
        s3Result.className = 'settings-test-result err'
      })
      .finally(() => {
        if (seq !== s3TestSeq) return
        s3Test.disabled = false
        s3Test.textContent = '测试连接'
      })
  }

  function finish(): void {
    settingsDirty = false
    updateDirty()
    h.onSave(collect())
  }

  return {
    el,
    show(s: Settings, category?: string): void {
      if (category) activeCategory = category
      theme = s.theme || 'light'
      defaultFontSize = s.font_size > 0 ? s.font_size : 16.5
      prefs = { ...h.getPrefs() }
      imgFolder.value = s.image_folder ?? ''
      autosave.value = String(s.autosave_secs ?? 0)
      historyLimit.value = String(s.history_limit || 100)
      historyDays.value = String(s.history_days ?? 90)
      s3Endpoint.input.value = s.s3?.endpoint ?? ''
      s3Bucket.input.value = s.s3?.bucket ?? ''
      s3Region.input.value = s.s3?.region ?? ''
      s3Public.input.value = s.s3?.public_base ?? ''
      s3Result.textContent = '未测试'
      s3Result.className = 'settings-test-result'
      syncEnabledOn = !!s.sync?.enabled
      syncAutoOn = !!s.sync?.auto
      syncHasSecret = !!s.sync?.has_secret || !!s.sync?.secret_key
      syncRoot.input.value = s.sync?.root ?? ''
      syncEndpoint.input.value = s.sync?.endpoint ?? ''
      syncBucket.input.value = s.sync?.bucket ?? ''
      syncRegion.input.value = s.sync?.region ?? ''
      syncPrefix.input.value = s.sync?.prefix ?? ''
      syncAccess.input.value = s.sync?.access_key ?? ''
      syncSecret.input.value = s.sync?.secret_key ?? ''
      syncResult.textContent = '未测试'
      syncResult.className = 'settings-test-result'
      syncDetails.open = !!s.sync?.enabled || !!s.sync?.endpoint
      notesRoot = s.notes_root ?? ''
      paintTheme()
      paintPrefs()
      paintS3State()
      paintSyncState()
      setCategory(activeCategory)
      settingsDirty = false
      updateDirty()
      el.hidden = false
      requestAnimationFrame(() => {
        navButtons.find((b) => b.dataset.category === activeCategory)?.focus({ preventScroll: true })
      })
    },
    close(): void {
      el.hidden = true
    },
    /** Esc / 返回时也保存：设置页没有“取消”这个语义，避免静默丢字段。 */
    requestClose(): void {
      finish()
    },
    get visible(): boolean {
      return !el.hidden
    },
    collect,
  }
}

/** 当前文档的阅读排版浮层：和应用设置彻底分开。 */
export function createReadingPopover(h: ReadingPopoverHandlers) {
  const el = document.createElement('div')
  el.id = 'reading-popover'
  el.hidden = true
  el.setAttribute('role', 'dialog')
  el.setAttribute('aria-label', '阅读设置')

  const box = document.createElement('div')
  box.className = 'reading-popover-box'
  const head = document.createElement('div')
  head.className = 'reading-popover-head'
  const headText = document.createElement('div')
  const kicker = document.createElement('span')
  kicker.className = 'reading-kicker'
  kicker.textContent = '当前文档'
  const name = document.createElement('strong')
  name.className = 'reading-doc-name'
  headText.appendChild(kicker)
  headText.appendChild(name)
  const pin = document.createElement('button')
  pin.type = 'button'
  pin.className = 'reading-pin'
  pin.onclick = () => {
    docked = h.onToggleDock()
    paintDock()
  }
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'settings-page-close'
  close.textContent = '×'
  close.title = '关闭阅读设置'
  close.onclick = () => h.onClose()
  const headActions = document.createElement('span')
  headActions.className = 'reading-head-actions'
  headActions.appendChild(pin)
  headActions.appendChild(close)
  head.appendChild(headText)
  head.appendChild(headActions)

  const body = document.createElement('div')
  body.className = 'reading-popover-body'
  const g = document.createElement('div')
  g.className = 'reading-group'
  const fontLabel = document.createElement('div')
  fontLabel.className = 'reading-group-label'
  fontLabel.textContent = '正文字号'
  const fontSeg = document.createElement('div')
  fontSeg.className = 'reading-font-seg'
  const buttons: { value: number; el: HTMLButtonElement }[] = []
  for (const [value, label] of [
    [15, '小'],
    [16.5, '标准'],
    [18, '大'],
    [20, '特大'],
  ] as const) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = label
    b.onclick = () => {
      reading = { ...reading, fontSize: value }
      paint()
      h.onChange({ ...reading })
    }
    fontSeg.appendChild(b)
    buttons.push({ value, el: b })
  }
  g.appendChild(fontLabel)
  g.appendChild(fontSeg)
  body.appendChild(g)

  const widthRow = document.createElement('label')
  widthRow.className = 'reading-row'
  const widthText = document.createElement('span')
  widthText.textContent = '版心宽度'
  const widthSel = document.createElement('select')
  for (const w of [680, 744, 820]) {
    const o = document.createElement('option')
    o.value = String(w)
    o.textContent = `${w}px`
    widthSel.appendChild(o)
  }
  widthSel.onchange = () => {
    reading = { ...reading, colWidth: Number(widthSel.value) }
    paint()
    h.onChange({ ...reading })
  }
  widthRow.appendChild(widthText)
  widthRow.appendChild(widthSel)
  body.appendChild(widthRow)

  const preview = document.createElement('div')
  preview.className = 'reading-preview'
  const previewLabel = document.createElement('span')
  previewLabel.className = 'reading-preview-label'
  previewLabel.textContent = '排版预览'
  const previewText = document.createElement('p')
  previewText.className = 'reading-preview-text'
  previewText.textContent = '正文示例：一行字，两行字，看看当前字号和版心的阅读节奏。'
  const previewMeta = document.createElement('span')
  previewMeta.className = 'reading-preview-meta'
  preview.appendChild(previewLabel)
  preview.appendChild(previewText)
  preview.appendChild(previewMeta)
  body.appendChild(preview)

  const foot = document.createElement('div')
  foot.className = 'reading-popover-foot'
  const note = document.createElement('span')
  note.textContent = '只影响当前文档；切换文件各自恢复'
  const reset = document.createElement('button')
  reset.type = 'button'
  reset.className = 'settings-reset'
  reset.textContent = '恢复默认'
  reset.onclick = () => {
    reading = { ...h.getDefaults() }
    paint()
    h.onReset()
  }
  foot.appendChild(note)
  foot.appendChild(reset)
  box.appendChild(head)
  box.appendChild(body)
  box.appendChild(foot)
  el.appendChild(box)

  let reading = h.getReading()
  let docked = h.isDocked()

  function paintDock(): void {
    pin.textContent = docked ? '浮动' : '停靠'
    pin.title = docked ? '改为浮动面板' : '停靠到编辑区右侧'
  }

  function paint(): void {
    docked = h.isDocked()
    paintDock()
    for (const b of buttons) b.el.classList.toggle('on', b.value === reading.fontSize)
    widthSel.value = String(reading.colWidth)
    previewText.style.fontSize = `${reading.fontSize}px`
    const scale = reading.colWidth === 680 ? 82 : reading.colWidth === 744 ? 90 : 100
    previewText.style.width = `${scale}%`
    previewMeta.textContent = `${reading.fontSize}px · 版心 ${reading.colWidth}px`
  }

  return {
    el,
    show(): void {
      reading = { ...h.getReading() }
      name.textContent = h.getLabel()
      paint()
      el.hidden = false
    },
    refresh(): void {
      if (el.hidden) return
      reading = { ...h.getReading() }
      name.textContent = h.getLabel()
      paint()
    },
    close(): void {
      el.hidden = true
    },
    get visible(): boolean {
      return !el.hidden
    },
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

/** 历史版本记录（Rust `HistoryVersion`）。 */
export type HistoryVersionInfo = {
  id: string
  ts: number
  size: number
  source: string
}

export type HistoryPanelHandlers = {
  list: (path: string) => Promise<HistoryVersionInfo[]>
  read: (path: string, id: string) => Promise<string>
  restore: (path: string, id: string) => Promise<void>
  remove: (path: string, id: string) => Promise<void>
  capture: (path: string) => Promise<void>
  current: (path: string) => Promise<string>
}

function historySize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function historySource(source: string): string {
  if (source === 'manual') return '手动'
  if (source === 'save-as') return '另存前'
  return '保存前'
}

export type CommandItem = {
  id: string
  label: string
  hint?: string
  group: string
  run: () => void
}

/** 可搜索命令面板：Ctrl/Cmd+K。 */
export function createCommandPalette(initialCommands: CommandItem[]) {
  let commands = initialCommands
  const el = document.createElement('div')
  el.id = 'command-palette'
  el.hidden = true
  el.setAttribute('role', 'dialog')
  el.setAttribute('aria-label', '命令面板')

  const box = document.createElement('div')
  box.className = 'command-box'
  const input = document.createElement('input')
  input.type = 'text'
  input.className = 'command-input'
  input.placeholder = '搜索命令：设置、阅读、同步、历史…'
  input.spellcheck = false
  input.setAttribute('aria-label', '搜索命令')
  const list = document.createElement('div')
  list.className = 'command-list'
  list.setAttribute('role', 'listbox')
  const foot = document.createElement('div')
  foot.className = 'command-foot'
  foot.textContent = '↑↓ 选择 · Enter 执行 · Esc 关闭'
  box.appendChild(input)
  box.appendChild(list)
  box.appendChild(foot)
  el.appendChild(box)

  let filtered: CommandItem[] = []
  let active = 0

  function close(): void {
    el.hidden = true
  }

  function run(item: CommandItem): void {
    close()
    item.run()
  }

  function render(): void {
    list.textContent = ''
    if (filtered.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'command-empty'
      empty.textContent = '没有匹配的命令'
      list.appendChild(empty)
      return
    }
    let lastGroup = ''
    filtered.forEach((item, i) => {
      if (item.group !== lastGroup) {
        lastGroup = item.group
        const g = document.createElement('p')
        g.className = 'command-group'
        g.textContent = item.group
        list.appendChild(g)
      }
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'command-row'
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', i === active ? 'true' : 'false')
      if (i === active) row.classList.add('active')
      const label = document.createElement('span')
      label.textContent = item.label
      row.appendChild(label)
      if (item.hint) {
        const hint = document.createElement('kbd')
        hint.textContent = item.hint
        row.appendChild(hint)
      }
      row.onclick = () => run(item)
      list.appendChild(row)
    })
    const selected = list.querySelectorAll('.command-row')[active] as HTMLElement | undefined
    selected?.scrollIntoView({ block: 'nearest' })
  }

  function filter(): void {
    const q = input.value.trim().toLowerCase()
    filtered = commands.filter((c) => {
      if (!q) return true
      return `${c.group} ${c.label} ${c.hint ?? ''}`.toLowerCase().includes(q)
    })
    active = 0
    render()
  }

  input.addEventListener('input', filter)
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      active = Math.min(filtered.length - 1, active + 1)
      render()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      active = Math.max(0, active - 1)
      render()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const item = filtered[active]
      if (item) run(item)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      close()
    }
  })
  el.addEventListener('mousedown', (e) => {
    if (e.target === el) close()
  })

  return {
    el,
    setCommands(next: CommandItem[]): void {
      commands = next
      if (!el.hidden) filter()
    },
    open(): void {
      el.hidden = false
      input.value = ''
      filter()
      requestAnimationFrame(() => input.focus())
    },
    close,
    get visible(): boolean {
      return !el.hidden
    },
  }
}

/** 版本历史弹窗：本地快照列表 + 源码预览 + 恢复。 */
export function createHistoryPanel(h: HistoryPanelHandlers) {
  const el = document.createElement('div')
  el.id = 'history-panel'
  el.hidden = true

  const box = document.createElement('div')
  box.className = 'history-box'
  const head = document.createElement('div')
  head.className = 'history-head'
  const headText = document.createElement('div')
  const title = document.createElement('h3')
  title.textContent = '版本历史'
  const sub = document.createElement('p')
  sub.className = 'history-sub'
  headText.appendChild(title)
  headText.appendChild(sub)
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'settings-close'
  close.textContent = '×'
  close.title = '关闭'
  close.onclick = () => hide()
  head.appendChild(headText)
  head.appendChild(close)

  const toolbar = document.createElement('div')
  toolbar.className = 'history-toolbar'
  const capture = document.createElement('button')
  capture.type = 'button'
  capture.className = 'history-action'
  capture.textContent = '保存当前版本'
  const refresh = document.createElement('button')
  refresh.type = 'button'
  refresh.className = 'history-action ghost'
  refresh.textContent = '刷新'
  const count = document.createElement('span')
  count.className = 'history-count'
  toolbar.appendChild(capture)
  toolbar.appendChild(refresh)
  toolbar.appendChild(count)

  const body = document.createElement('div')
  body.className = 'history-body'
  const list = document.createElement('div')
  list.className = 'history-list'
  const preview = document.createElement('div')
  preview.className = 'history-preview'
  preview.hidden = true
  const previewHead = document.createElement('div')
  previewHead.className = 'history-preview-head'
  const previewTitle = document.createElement('span')
  const previewRestore = document.createElement('button')
  previewRestore.type = 'button'
  previewRestore.className = 'history-action'
  previewRestore.textContent = '恢复此版本'
  const previewCompare = document.createElement('button')
  previewCompare.type = 'button'
  previewCompare.className = 'history-action ghost'
  previewCompare.textContent = '对比当前'
  const previewClose = document.createElement('button')
  previewClose.type = 'button'
  previewClose.className = 'history-action ghost'
  previewClose.textContent = '关闭预览'
  previewHead.appendChild(previewTitle)
  previewHead.appendChild(previewCompare)
  previewHead.appendChild(previewRestore)
  previewHead.appendChild(previewClose)
  const previewText = document.createElement('pre')
  previewText.className = 'history-preview-text'
  const compare = document.createElement('div')
  compare.className = 'history-compare'
  compare.hidden = true
  const compareLeft = document.createElement('pre')
  const compareRight = document.createElement('pre')
  compare.appendChild(compareLeft)
  compare.appendChild(compareRight)
  preview.appendChild(previewHead)
  preview.appendChild(previewText)
  preview.appendChild(compare)
  body.appendChild(list)
  body.appendChild(preview)

  const foot = document.createElement('div')
  foot.className = 'history-foot'
  const footNote = document.createElement('span')
  footNote.textContent = '版本只在本机 · 保留策略见设置'
  foot.appendChild(footNote)

  box.appendChild(head)
  box.appendChild(toolbar)
  box.appendChild(body)
  box.appendChild(foot)
  el.appendChild(box)

  let path = ''
  let versions: HistoryVersionInfo[] = []
  let previewId = ''

  function hide(): void {
    el.hidden = true
    preview.hidden = true
    compare.hidden = true
    previewId = ''
  }

  function dateLabel(ts: number): string {
    const d = new Date(ts)
    return d.toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  }

  function render(previewTextValue = ''): void {
    list.textContent = ''
    count.textContent = versions.length ? `${versions.length} 个版本` : ''
    if (versions.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'history-empty'
      empty.textContent = '还没有版本。保存一次当前文件后，下一次保存前会自动留一版。'
      list.appendChild(empty)
      return
    }
    for (const v of versions) {
      const row = document.createElement('div')
      row.className = 'history-row'
      if (v.id === previewId) row.classList.add('on')
      const when = document.createElement('span')
      when.className = 'history-time'
      when.textContent = dateLabel(v.ts)
      const meta = document.createElement('span')
      meta.className = 'history-meta'
      meta.textContent = `${historySource(v.source)} · ${historySize(v.size)}`
      const actions = document.createElement('span')
      actions.className = 'history-row-actions'
      const view = document.createElement('button')
      view.type = 'button'
      view.textContent = '预览'
      view.onclick = (e) => {
        e.stopPropagation()
        void openPreview(v.id)
      }
      const restore = document.createElement('button')
      restore.type = 'button'
      restore.textContent = '恢复'
      restore.onclick = (e) => {
        e.stopPropagation()
        void restoreVersion(v.id)
      }
      const del = document.createElement('button')
      del.type = 'button'
      del.textContent = '删除'
      del.className = 'danger'
      del.onclick = (e) => {
        e.stopPropagation()
        void removeVersion(v.id)
      }
      actions.appendChild(view)
      actions.appendChild(restore)
      actions.appendChild(del)
      row.appendChild(when)
      row.appendChild(meta)
      row.appendChild(actions)
      row.onclick = () => void openPreview(v.id)
      list.appendChild(row)
    }
    if (previewTextValue) previewText.textContent = previewTextValue
  }

  async function load(): Promise<void> {
    if (!path) return
    try {
      versions = await h.list(path)
      render()
    } catch (e) {
      versions = []
      list.textContent = ''
      const err = document.createElement('div')
      err.className = 'history-empty'
      err.textContent = `读取版本失败：${String(e)}`
      list.appendChild(err)
    }
  }

  async function openPreview(id: string): Promise<void> {
    try {
      previewId = id
      preview.hidden = false
      previewText.hidden = false
      compare.hidden = true
      previewTitle.textContent = '历史版本预览'
      const text = await h.read(path, id)
      if (previewId !== id) return
      previewText.textContent = text
      previewRestore.onclick = () => void restoreVersion(id)
      render()
    } catch (e) {
      footNote.textContent = `读取版本失败：${String(e)}`
    }
  }

  async function compareVersion(id: string): Promise<void> {
    try {
      const [oldText, nowText] = await Promise.all([h.read(path, id), h.current(path)])
      const left = oldText.split(/\r?\n/)
      const right = nowText.split(/\r?\n/)
      const renderSide = (target: HTMLElement, lines: string[], other: string[]) => {
        target.textContent = ''
        lines.forEach((line, i) => {
          const row = document.createElement('span')
          row.className = i < other.length && other[i] === line ? 'same' : 'changed'
          row.textContent = `${String(i + 1).padStart(4, ' ')}  ${line}\n`
          target.appendChild(row)
        })
      }
      renderSide(compareLeft, left, right)
      renderSide(compareRight, right, left)
      previewText.hidden = true
      compare.hidden = false
      previewTitle.textContent = '历史版本 ↔ 当前（左侧历史，右侧当前）'
    } catch (e) {
      footNote.textContent = `对比失败：${String(e)}`
    }
  }

  async function restoreVersion(id: string): Promise<void> {
    if (!window.confirm('恢复这个版本？当前内容会变成未保存修改，可以撤销。')) return
    try {
      await h.restore(path, id)
      footNote.textContent = '已恢复到编辑器，尚未写盘；确认后按保存'
      preview.hidden = true
      previewId = ''
      await load()
    } catch (e) {
      footNote.textContent = `恢复失败：${String(e)}`
    }
  }

  async function removeVersion(id: string): Promise<void> {
    if (!window.confirm('删除这个历史版本？')) return
    try {
      await h.remove(path, id)
      if (previewId === id) preview.hidden = true
      await load()
      footNote.textContent = '版本已删除'
    } catch (e) {
      footNote.textContent = `删除失败：${String(e)}`
    }
  }

  capture.onclick = async () => {
    if (!path) return
    try {
      await h.capture(path)
      await load()
      footNote.textContent = '已保存当前版本'
    } catch (e) {
      footNote.textContent = `保存版本失败：${String(e)}`
    }
  }
  refresh.onclick = () => void load()
  previewCompare.onclick = () => {
    if (previewId) void compareVersion(previewId)
  }
  previewClose.onclick = () => {
    preview.hidden = true
    compare.hidden = true
    previewId = ''
    render()
  }
  el.onclick = (e) => {
    if (e.target === el) hide()
  }

  return {
    el,
    show(docPath: string, label: string): void {
      path = docPath
      sub.textContent = label
      preview.hidden = true
      previewId = ''
      el.hidden = false
      void load()
    },
    close: hide,
    get visible(): boolean {
      return !el.hidden
    },
  }
}

/** 回收站条目（Rust `app::trash::TrashEntry`）。 */
export type TrashEntryInfo = {
  id: string
  original_path: string
  name: string
  deleted_at: number
  size: number
}

export type TrashPanelHandlers = {
  list: () => Promise<TrashEntryInfo[]>
  restore: (id: string) => Promise<string>
  purge: (id: string) => Promise<void>
  open: (path: string) => Promise<void>
}

function trashSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 文件回收站：软删除文件、恢复、彻底删除。 */
export function createTrashPanel(h: TrashPanelHandlers) {
  const el = document.createElement('div')
  el.id = 'trash-panel'
  el.hidden = true
  const box = document.createElement('div')
  box.className = 'trash-box'
  const head = document.createElement('div')
  head.className = 'trash-head'
  const text = document.createElement('div')
  const title = document.createElement('h3')
  title.textContent = '回收站'
  const sub = document.createElement('p')
  sub.textContent = '移入回收站的文件不参与同步；可恢复或彻底删除'
  text.appendChild(title)
  text.appendChild(sub)
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'settings-close'
  close.textContent = '×'
  close.onclick = () => hide()
  head.appendChild(text)
  head.appendChild(close)

  const list = document.createElement('div')
  list.className = 'trash-list'
  const foot = document.createElement('div')
  foot.className = 'trash-foot'
  const count = document.createElement('span')
  foot.appendChild(count)
  box.appendChild(head)
  box.appendChild(list)
  box.appendChild(foot)
  el.appendChild(box)

  function hide(): void {
    el.hidden = true
  }

  function label(ts: number): string {
    return new Date(ts).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  }

  async function load(): Promise<void> {
    list.textContent = ''
    let entries: TrashEntryInfo[] = []
    try {
      entries = await h.list()
    } catch (e) {
      const err = document.createElement('div')
      err.className = 'trash-empty'
      err.textContent = `读取回收站失败：${String(e)}`
      list.appendChild(err)
      return
    }
    count.textContent = entries.length ? `${entries.length} 项` : ''
    if (entries.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'trash-empty'
      empty.textContent = '回收站是空的。删除当前文件后会先来到这里。'
      list.appendChild(empty)
      return
    }
    for (const entry of entries) {
      const row = document.createElement('div')
      row.className = 'trash-row'
      const info = document.createElement('div')
      info.className = 'trash-info'
      const name = document.createElement('span')
      name.className = 'trash-name'
      name.textContent = entry.name
      const path = document.createElement('span')
      path.className = 'trash-path'
      path.textContent = entry.original_path
      const meta = document.createElement('span')
      meta.className = 'trash-meta'
      meta.textContent = `${label(entry.deleted_at)} · ${trashSize(entry.size)}`
      info.appendChild(name)
      info.appendChild(path)
      info.appendChild(meta)
      const actions = document.createElement('div')
      actions.className = 'trash-actions'
      const restore = document.createElement('button')
      restore.type = 'button'
      restore.className = 'history-action'
      restore.textContent = '恢复'
      restore.onclick = async () => {
        try {
          const path = await h.restore(entry.id)
          await load()
          await h.open(path)
          hide()
        } catch (e) {
          foot.textContent = `恢复失败：${String(e)}`
        }
      }
      const purge = document.createElement('button')
      purge.type = 'button'
      purge.className = 'history-action ghost'
      purge.textContent = '彻底删除'
      purge.onclick = async () => {
        if (!window.confirm(`彻底删除「${entry.name}」？此操作不可恢复。`)) return
        try {
          await h.purge(entry.id)
          await load()
        } catch (e) {
          foot.textContent = `删除失败：${String(e)}`
        }
      }
      actions.appendChild(restore)
      actions.appendChild(purge)
      row.appendChild(info)
      row.appendChild(actions)
      list.appendChild(row)
    }
  }

  el.onclick = (e) => {
    if (e.target === el) hide()
  }

  return {
    el,
    show(): void {
      el.hidden = false
      void load()
    },
    close: hide,
    refresh: load,
    get visible(): boolean {
      return !el.hidden
    },
  }
}
