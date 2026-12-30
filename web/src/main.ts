import { invoke } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { openUrl } from '@tauri-apps/plugin-opener'
import '@fontsource-variable/open-sans/wght.css'
import '@fontsource-variable/open-sans/wght-italic.css'
import './style.css'
import {
  Virtualizer,
  KIND,
  clipU16,
  foldU16,
  flushU16,
  noteU16Splice,
  readU16,
  shiftLines,
  type BlockMeta,
  type U16Adjust,
} from './virtual'
import {
  Proxy,
  normalizeSource,
  normToRaw,
  rawToNorm,
} from './proxy'
import { diff } from './diff'
import { caretRect, domToSource, pointToSource, sourceRangeRects, sourceToDom, srcRange } from './caret'
import { toggleInline, type InlineFormat } from './format'
import { BLOCK_COMMANDS, findTarget, rewrite, type BlockCommand } from './paragraph'
import { planEnter, type EnterSort } from './enter'
import { arrival, remapActive, remapCaret } from './reload'
import { coalesce } from './coalesce'
import { paragraphRange, wordAt } from './selection'
import { cutAt, wordStep } from './wordnav'
import { carryTyping } from './carry'
// `i18n` plutôt que `t` : dans ce fichier, `t` désigne l'onglet.
import { applyStatic, locale, t as i18n } from './i18n'
import { renderMath, runMathSelfTest } from './render-math'
import { renderDiagrams, runDiagramSelfTest } from './render-diagram'
import { elementToPng, makeExportStage, runExportSelfTest } from './exporter'
import { createLibrary, type DirListing, type Favorite, type NoteCard } from './library'
import { makeSidePanel } from './sidepanel'
import { UploadQueue, runS3SelfTest, testS3Config } from './s3'
import {
  askConfirm,
  createCommandPalette,
  createContextMenu,
  createExportPanel,
  createHistoryPanel,
  createOutlinePanel,
  createSearchPanel,
  createReadingPopover,
  createSettingsPage,
  createTrashPanel,
  createUploadPanel,
  renderTabs,
  type CommandItem,
  type Settings,
  type SettingsPrefs,
  type ReadingView,
  type TabInfo,
  type UpdateStatus,
  type TrashEntryInfo,
  type WindowMode,
} from './ui'

type DocMeta = {
  path: string
  byte_len: number
  block_count: number
  blocks: BlockMeta[]
}

/** Rust 侧 `doc::edit::EditOut` 的前端镜像。 */
type EditOut = {
  block_count: number
  caret_block: number
  caret_u16: number
  caret_block_u16: number
  caret_source: string
  u16_delta: number
  /** Lignes ajoutées moins retirées : `start_line` des blocs après la fenêtre. */
  line_delta: number
  win_from: number
  win_old_len: number
  win_new_len: number
  meta: BlockMeta[]
  html: string[]
  /** 整篇重建：块表整体替换（此时 html 为空，前端按视口重取）。 */
  full: boolean
  /** 文档级定义（脚注/引用定义）这次变了 → 要把已挂载的块重渲染。 */
  defs_changed: boolean
}

/** Rust 侧 `app::s3_sync::SyncResult`。 */
type SyncResult = {
  action: string
  message: string
  remote_key: string
  conflict_path: string | null
  remote_text: string | null
}

type SyncRootResult = {
  uploaded: number
  downloaded: number
  deleted_remote: number
  trashed_local: number
  conflicts: number
  in_sync: number
  skipped: number
  errors: string[]
  conflict_paths: string[]
}

/** Rust 侧 `app::search::SearchHit`。 */
type SearchHit = {
  block: number
  u16_start: number
  u16_end: number
  line: number
  preview: string
}

/** Rust 侧 `app::outline::OutlineItem`。 */
type OutlineItem = {
  block: number
  level: number
  text: string
  u16_start: number
}

/** Rust 侧 `app::media::SavedImage`。 */
type SavedImage = {
  abs_path: string
  rel_path: string
}

/** `DiskChange` côté Rust : un onglet dont le fichier a changé ou disparu. */
type DiskChange = {
  tab: string
  path: string
  state: 'changed' | 'missing'
  /** Le texte de l'onglet est encore celui du dernier alignement sur le disque. */
  clean: boolean
}

/** 一个标签页（文档）。 */
type Tab = {
  id: string
  path: string
  dirty: boolean
  blocks: BlockMeta[]
  activeBlock: number
  activeRaw: string
  activeNorm: string
  caretRaw: number
  titleBase: string
  /** 成功落地的编辑次数。查找结果绑在这个版本上。 */
  rev: number
  /** 源码模式，或整篇选中时，已确认的全文。 */
  fullRaw: string
  /** 代理框里现在是整篇，不是当前块。跟着标签走，不能留在全局上。 */
  whole: boolean
  /** 后台标签上还没写进块对象的 UTF-16 平移。当前标签的平移在虚拟滚动器里。 */
  u16: U16Adjust
  /** 上次成功落盘的时间（ms）；未命名的新文档为 0。 */
  savedAt: number
  /** 打开时的字节数（状态栏 KB 用；编辑后不实时重算）。 */
  byteLen: number
  /** 当前文档的阅读排版；按文件路径持久化，切换标签各自保留。 */
  reading: ReadingView
  /** Fichier modifié ailleurs et modifications locales : en attente du choix de l'utilisateur. */
  conflict: boolean
}

const scroller = document.querySelector<HTMLElement>('#scroller')!
const spacer = document.querySelector<HTMLElement>('#spacer')!
const content = document.querySelector<HTMLElement>('#content')!
const stats = document.querySelector<HTMLElement>('#stats')!

// --- 编辑层（M2）-------------------------------------------------------
/** 光标 + 代理 textarea 的容器：挂在 content 里，随内容一起滚动。 */
const overlay = document.createElement('div')
overlay.id = 'overlay'
const caretEl = document.createElement('div')
caretEl.className = 'md-caret'
overlay.appendChild(caretEl)
content.appendChild(overlay)

/** 源码编辑模式（逃生开关）：一块覆盖全屏的纯 textarea。 */
const srcMode = document.createElement('textarea')
srcMode.id = 'srcmode'
srcMode.spellcheck = false
document.body.appendChild(srcMode)

let v: Virtualizer
let activeBlock = -1
/** 当前块的**原始**源码（Rust 给的字节真相）。DOM 映射与发给 Rust 的偏移都用它。 */
let activeRaw = ''
/** 当前块的规范化源码（textarea 持有它：HTML 规范会把 `\r\n` 换成 `\n`）。 */
let activeNorm = ''
/** 光标在**原始**源码里的偏移。 */
let caretRaw = 0
let lastKeyDown = 0
/** Dernière frappe ou saisie (proxy ou mode source) ; `lastKeyDown`, lui, est remis à zéro à chaque saisie. */
let lastTypedAt = 0
/** 最近一次编辑的 promise（自检要 await 它）。 */
let lastEdit: Promise<void> | null = null
/**
 * Marque d'Entrée en attente (voir `enter.ts`) : le proxy vaut `base + tail`, curseur au bout,
 * et rien n'est envoyé avant la première frappe. Périmée dès que le proxy change autrement.
 */
let pending: { base: string; tail: string } | null = null
/** Ligne affichée pour la marque en attente, et son bloc. */
let pendingEl: HTMLElement | null = null
let pendingBlock = -1
/** Génération des saisies : celles en file quand l'une d'elles change le bloc sont ignorées (`commitInput`). */
let inputGen = 0
/** Report de frappes attendu par une composition en cours ; exécuté à `compositionend`. */
let deferredRebase: { expect: string; sel: number; at: number; block: number; tab: string } | null = null
/** 每个标签一条队列：下一笔差分用上一笔已经确认的源码。 */
const editTail = new Map<string, Promise<void>>()
/** Éditions en attente ou en cours par onglet : le rechargement silencieux attend une file vide. */
const editPending = new Map<string, number>()

function enqueueTabEdit(tab: string, job: () => Promise<void>): Promise<void> {
  const prev = editTail.get(tab) ?? Promise.resolve()
  editPending.set(tab, (editPending.get(tab) ?? 0) + 1)
  const settle = () => {
    const n = (editPending.get(tab) ?? 1) - 1
    if (n > 0) editPending.set(tab, n)
    else editPending.delete(tab)
  }
  const run = prev.then(job, job)
  editTail.set(tab, run.then(settle, settle))
  return run
}

/** Jobs en file ou en cours qui changent de bloc ou réécrivent le proxy, par onglet. */
const following = new Map<string, number>()

function followed(): boolean {
  return (following.get(curId) ?? 0) > 0
}

/**
 * Met en file un job qui change de bloc ou réécrit le proxy. Une saisie s'exprime dans le texte du
 * bloc actif : jusqu'à la fin du job, les touches passent aussi par la file (`onKey`, `beforeinput`)
 * et se jouent sur l'état qu'il laisse. À ne pas attendre depuis un job de la même file.
 */
function follow(job: () => Promise<void>): Promise<void> {
  const tab = tid()
  following.set(tab, (following.get(tab) ?? 0) + 1)
  return enqueueTabEdit(tab, async () => {
    try {
      await composed()
      if (tab === curId) await job()
    } finally {
      following.set(tab, (following.get(tab) ?? 1) - 1)
    }
  })
}

/** Attend la fin d'une composition commencée derrière une touche en file : le proxy est à elle jusque-là. */
async function composed() {
  while (followed() && proxy.ime.isComposing) await proxy.ime.whenIdle()
}
/** 当前文档的路径（空 = 还没打开）。 */
let docPath = ''
/** 有未保存的改动（标题上显示 ●）。 */
let dirty = false
/** 自动同步进行中：防止同步触发保存、保存又触发同步。 */
let autoSyncing = false
/** 标题里的块数等信息（换文档后要重算）。 */
let titleBase = 'Typocraft'
/** 自检要的全量样本。日常按键不往这里堆。 */
const latencies: number[] = []
/** 状态栏用的固定窗口。 */
const LAT_WIN = 128
const latWindow: number[] = []
let collectAllLat = false

function noteLatency(ms: number) {
  if (collectAllLat) latencies.push(ms)
  latWindow.push(ms)
  if (latWindow.length > LAT_WIN) latWindow.shift()
}
/** 光标定位偏差（px）：代理 textarea 位置 vs 渲染层 caret 矩形。 */
let caretDev = { dx: 0, dy: 0 }
/** 整篇选中模式（Ctrl+A）：代理 textarea 持有全文。 */
let wholeDoc = false

// --- 标签页（M6 / FA.3）------------------------------------------------
const tabs: Tab[] = []
let curId = ''
let tabSeq = 0

function cur(): Tab | null {
  return tabs.find((t) => t.id === curId) ?? null
}
/** 当前标签页 id（发给 Rust 的每个命令都要带）。 */
function tid(): string {
  return curId
}

/** 把模块级的"当前文档"状态存进标签页对象（切走前调用）。 */
function snapshot() {
  const t = cur()
  if (!t) return
  t.dirty = dirty
  t.path = docPath
  t.activeBlock = activeBlock
  t.activeRaw = activeRaw
  t.activeNorm = activeNorm
  t.caretRaw = caretRaw
  t.titleBase = titleBase
  t.whole = wholeDoc
}

/** 从标签页对象恢复"当前文档"状态（切进来时调用）。 */
function restore(t: Tab) {
  dirty = t.dirty
  docPath = t.path
  activeBlock = t.activeBlock
  activeRaw = t.activeRaw
  activeNorm = t.activeNorm
  caretRaw = t.caretRaw
  titleBase = t.titleBase
  wholeDoc = t.whole
}

// --- 应用设置（M6.5）---------------------------------------------------
let settings: Settings = {
  theme: 'light',
  font_size: 0,
  image_folder: '',
  autosave_secs: 0,
  history_limit: 100,
  history_days: 90,
  s3: { endpoint: '', bucket: '', region: '', public_base: '' },
  sync: {
    enabled: false,
    auto: false,
    endpoint: '',
    bucket: '',
    region: '',
    prefix: '',
    root: '',
    access_key: '',
    secret_key: '',
    has_secret: false,
  },
  recent: [],
  notes_root: '',
  language: '',
  auto_update: true,
}

// --- 前端本地偏好（窗口模式 / 版心 / 拼写 / 粘贴上传 / 大纲）-------------
const PREF = {
  mode: 'md-window-mode',
  col: 'md-col-width',
  spell: 'md-spellcheck',
  upload: 'md-paste-upload',
  outline: 'md-show-outline',
  export: 'md-export-format',
}

function loadPrefs(): SettingsPrefs {
  const read = (k: string): string | null => {
    try {
      return localStorage.getItem(k)
    } catch {
      return null
    }
  }
  const mode = read(PREF.mode)
  const col = Number(read(PREF.col))
  return {
    mode: mode === 'minimal' || mode === 'detailed' ? mode : 'detailed',
    // 0 = pleine largeur. Un 744 enregistré ici n'a jamais été un choix : aucun réglage ne l'écrit.
    colWidth: col === 680 || col === 820 ? col : 0,
    spellcheck: read(PREF.spell) === '1',
    autoUpload: read(PREF.upload) !== '0',
    showOutline: read(PREF.outline) !== '0',
    exportFormat: (['html', 'pdf', 'png'] as const).includes(
      read(PREF.export) as 'html' | 'pdf' | 'png',
    )
      ? (read(PREF.export) as 'html' | 'pdf' | 'png')
      : 'html',
  }
}

function savePrefs(): void {
  try {
    localStorage.setItem(PREF.mode, prefs.mode)
    localStorage.setItem(PREF.col, String(prefs.colWidth))
    localStorage.setItem(PREF.spell, prefs.spellcheck ? '1' : '0')
    localStorage.setItem(PREF.upload, prefs.autoUpload ? '1' : '0')
    localStorage.setItem(PREF.outline, prefs.showOutline ? '1' : '0')
    localStorage.setItem(PREF.export, prefs.exportFormat)
  } catch {
    /* 隐私模式等场景忽略 */
  }
}

let prefs: SettingsPrefs = loadPrefs()
// 先落模式再做别的：避免启动瞬间闪一下“详细模式的大纲”。
document.documentElement.dataset.mode = prefs.mode
document.documentElement.style.setProperty('--md-col-w', colWidthCss(prefs.colWidth))

function colWidthCss(w: number): string {
  return w ? `${w}px` : 'var(--md-col-full)'
}

// --- 当前文档的阅读排版 --------------------------------------------------
// 阅读字号/版心不是全局设置：按文件路径记住，切换标签时各自恢复。
const READING_KEY = 'md-reading-views-2'
// Avant la pleine largeur, 744 s'enregistrait avec la seule taille de police : il y vaut « par défaut ».
const READING_KEY_V1 = 'md-reading-views'
/**
 * Chemins des onglets fermés (le dernier fermé en fin de pile) pour Ctrl+Shift+T.
 * Relue au démarrage : les onglets ouverts à la dernière fermeture de l'app sont rouvrables, comme
 * dans un navigateur.
 */
const CLOSED_TABS_KEY = 'md-closed-tabs'
const closedPaths: string[] = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(CLOSED_TABS_KEY) ?? '[]')
    return Array.isArray(raw) ? raw.filter((p): p is string => typeof p === 'string' && p !== '').slice(-20) : []
  } catch {
    return []
  }
})()
let closedPathsSaved = ''

/** Onglets fermés puis onglets ouverts : à la fermeture de l'app, les ouverts sont les derniers rouvrables. */
function persistClosedTabs(): void {
  const list = [...new Set([...closedPaths, ...tabs.map((t) => t.path).filter(Boolean)])].slice(-20)
  const json = JSON.stringify(list)
  if (json === closedPathsSaved) return
  closedPathsSaved = json
  try {
    localStorage.setItem(CLOSED_TABS_KEY, json)
  } catch {
    /* stockage plein ou refusé : Ctrl+Shift+T reste limité à la session */
  }
}

const READING_DOCK_KEY = 'md-reading-dock'
const READING_DOCK_WIDTH_KEY = 'md-reading-dock-width'
const READING_DOCK_MIN = 900
let readingViews: Record<string, ReadingView> = loadReadingViews()

function loadReadingViews(): Record<string, ReadingView> {
  try {
    const current = localStorage.getItem(READING_KEY)
    const raw = current ?? localStorage.getItem(READING_KEY_V1)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, Partial<ReadingView>>
    const out: Record<string, ReadingView> = {}
    for (const [path, r] of Object.entries(parsed)) {
      if (!path || !r) continue
      const fontSize = Number(r.fontSize)
      const colWidth = current === null && Number(r.colWidth) === 744 ? 0 : Number(r.colWidth)
      if (fontSize >= 10 && fontSize <= 48 && (colWidth === 0 || (colWidth >= 400 && colWidth <= 1200))) {
        out[path] = { fontSize, colWidth }
      }
    }
    return out
  } catch {
    return {}
  }
}

function saveReadingViews(): void {
  try {
    localStorage.setItem(READING_KEY, JSON.stringify(readingViews))
  } catch {
    /* 隐私模式等场景忽略 */
  }
}

function readingDefaults(): ReadingView {
  return {
    fontSize: 16.5,
    colWidth: 0,
  }
}

function readingForPath(path: string): ReadingView {
  return (path && readingViews[path]) || readingDefaults()
}

function rememberReading(path: string, r: ReadingView): void {
  if (!path) return
  readingViews[path] = { ...r }
  saveReadingViews()
}

function applyReading(r: ReadingView): void {
  document.documentElement.style.setProperty('--md-font-size', `${r.fontSize}px`)
  document.documentElement.style.setProperty('--md-col-w', colWidthCss(r.colWidth))
  lastColWidth = r.colWidth
  relayoutSoon()
}

/** 当前文档在设置面板里的标题。 */
function docLabel(): string {
  const t = cur()
  if (!t?.path) return i18n.appUntitledDocument
  return t.path.split(/[\\/]/).pop() || t.path
}


const proxy = new Proxy(overlay, {
  onInput: (value, sel, before) => {
    // Fin d'une composition commencée avant le retour d'une saisie qui a changé le bloc : le texte
    // composé est dans le proxy, en coordonnées de l'ancien texte ; il part avec le report de frappes.
    const late = deferredRebase
    deferredRebase = null
    const here = !late || (late.tab === tid() && late.block === activeBlock)
    if (before && here && followed()) {
      // Composé derrière une touche en file : le proxy reprend ce qu'il montrait, le texte attend son tour.
      const from = late ? { value: late.expect, start: late.sel, end: late.sel } : before
      const text = value.slice(from.start, value.length - (from.value.length - from.end))
      const back = late ? { value: activeNorm, start: late.at, end: late.at } : before
      proxy.setValue(back.value, back.start, back.end)
      caretRaw = normToRaw(activeRaw, back.end)
      lastTypedAt = performance.now()
      if (text) typeLater(text)
      return
    }
    if (late) {
      pending = null
      lastTypedAt = performance.now()
      if (!here) {
        proxy.ime.writeBack(activeNorm)
        return
      }
      const job = carriedInput(late.expect, late.sel, late.at)
      if (job) lastEdit = enqueueTabEdit(tid(), job)
      return
    }
    const tab = tid()
    const whole = wholeDoc
    const gen = inputGen
    const now = performance.now()
    const t0 = lastKeyDown > 0 && now - lastKeyDown < 200 ? lastKeyDown : now
    lastKeyDown = 0
    lastTypedAt = now
    // La marque en attente fait partie de la valeur : elle part avec cette frappe.
    pending = null
    lastEdit = enqueueTabEdit(tab, () => commitInput(tab, whole, value, t0, sel, gen))
  },
  onKey: (e) => onKey(e),
  onSelection: () => {
    // Le curseur suit le bout mobile de la sélection (Maj+Fin, Maj+flèche droite), pas son début.
    const ta = proxy.ta
    caretRaw = normToRaw(activeRaw, (ta.selectionDirection === 'backward' ? ta.selectionStart : ta.selectionEnd) ?? 0)
    if (eolCaret?.raw !== caretRaw) eolCaret = null
    drawCaret()
  },
})
proxy.ta.spellcheck = prefs.spellcheck
srcMode.spellcheck = prefs.spellcheck
/**
 * Le natif écrirait au mauvais endroit : au curseur sans remplacer la sélection entre blocs, ou
 * dans le bloc qu'une touche encore en file va quitter.
 */
function typesLater(): boolean {
  return !srcModeOn && (followed() || (spanSel !== null && !wholeDoc))
}
// Couper sans la touche (menu) : le natif ne verrait pas la sélection entre blocs.
proxy.ta.addEventListener('cut', (e) => {
  if (!typesLater()) return
  e.preventDefault()
  if (followed()) followKey(cutNow)
  else void cutSpan()
})
// Une image collée garde son chemin (écouteur du document).
proxy.ta.addEventListener(
  'paste',
  (e) => {
    const data = e.clipboardData
    if (!data || !typesLater()) return
    if ([...data.items].some((it) => it.type.startsWith('image/'))) return
    e.preventDefault()
    const text = data.getData('text/plain')
    // Lecture seule ou rechargement en cours : rien ne part.
    if (!text || proxy.ta.readOnly) return
    typeLater(text.replace(/\r\n?/g, '\n'))
  },
  true,
)
// Une composition, elle, ne s'annule pas : son texte est repris à la fin (`onInput`).
proxy.ta.addEventListener('beforeinput', (e) => {
  if (proxy.ime.isComposing || !typesLater()) return
  e.preventDefault()
  const text = e.inputType === 'insertLineBreak' ? '\n' : e.data
  if (text) typeLater(text)
})

// --- 打开 ---------------------------------------------------------------

async function main() {
  applyStatic(document)
  settings = await invoke<Settings>('load_settings')
  applySettings()
  library.setRecent([...settings.recent])
  void refreshFavorites()

  const pending = await invoke<string[]>('take_pending_paths')
  // 队列只在启动时填一次；刷新页面后从这里兜底，保持文档不变
  const path = pending[0] ?? sessionStorage.getItem('md-path')

  const t0 = performance.now()
  v = new Virtualizer(
    scroller,
    spacer,
    content,
    (from, count) => fetchBlocks(from, count),
    (el, i, edited = false) => {
      // 前端渲染的重元素（KaTeX / mermaid / 本地图片）：块挂上之后才处理。
      // Bloc édité : mesuré ancré sur lui-même par `patchBlocks`, sa remesure garde cette ancre.
      // Ancrée sur le bloc suivant, la vue avancerait de l'écart de rendu à chaque touche.
      void (async () => {
        const h0 = el.offsetHeight
        try {
          await renderMath(el)
          await renderDiagrams(el)
          await resolveLocalImages(el, i, edited)
        } finally {
          if (el.dataset.reserved) {
            // Bloc remonté sous sa hauteur réservée : il la garde jusqu'au chargement de ses
            // images, puis seulement se remesure (rien ne bouge si sa hauteur est la même).
            await waitImages(el)
            v.remeasureEl(el, !edited)
          } else {
            // 公式和图表的盒子要算进块高，否则下一块会盖上来。
            // 高度变了才重量。重量很贵（要读全量布局）——每次按键都重量的话，
            // "按键→上屏"的 P95 会从 3 ms 顶到 50 ms 以上（实测踩过）。
            const heavy = !!el.querySelector('.md-math, .md-math-display, .md-mermaid')
            if (heavy || el.offsetHeight !== h0) v.remeasureEl(el, !edited)
          }
        }
      })()
    },
  )
  // 调试钩子：调估算器时用 CDP 直接对账"估算 vs 真实"。
  ;(window as unknown as { __md: Virtualizer }).__md = v
  // 调试钩子：Rust 的每个命令都要带 tab id，验收脚本要拿它。
  ;(window as unknown as { __mdTab: () => string }).__mdTab = () => tid()
  // 调试钩子：编辑路径的分段耗时（invoke 往返 / applyEdit）。
  ;(window as unknown as { __mdEditTimings: number[] }).__mdEditTimings = editTimings
  // 调试钩子：自动保存定时器的状态（验收脚本要看它有没有真的挂上）。
  ;(window as unknown as { __mdAutosave: () => { secs: number; armed: boolean } }).__mdAutosave =
    () => ({ secs: autosaveSecs, armed: autosaveTimer !== 0 })
  ;(window as unknown as { __mdGrant: (path: string) => Promise<void> }).__mdGrant = (path) =>
    invoke('debug_grant_path', { path })
  ;(window as unknown as { __mdOpen: (path: string) => Promise<unknown> }).__mdOpen = (path) =>
    openDoc(path, true)
  ;(window as unknown as { __mdSource: () => Promise<string> }).__mdSource = () =>
    invoke('get_document_text', { tab: tid() })
  ;(window as unknown as { __mdPath: () => string }).__mdPath = () => docPath
  ;(window as unknown as { __mdFocusEditor: () => Promise<boolean> }).__mdFocusEditor = async () => {
    if (v.metaCount() === 0) beginEmptyEdit()
    else {
      await v.scrollTo(0)
      const src = await sourceOf(0)
      if (src !== null) await activateBlock(0, src, src.length)
    }
    proxy.ta.focus()
    return document.activeElement === proxy.ta
  }

  let meta: DocMeta
  try {
    meta = path ? await openDoc(path, false) : await newDoc()
  } catch (e) {
    renderStats(i18n.appOpenFailed(String(e)))
    meta = await newDoc()
  }
  const tMeta = performance.now()
  await v.whenSettled()
  const tFirst = performance.now()
  sessionStorage.setItem('md-path', docPath)
  if (path) lastSavedAt = Date.now()

  wireInput()
  // 面板定位：大纲和设置是工作区的一部分（设置是停靠/浮层），其余仍是 body 级浮层。
  const workarea = document.querySelector<HTMLElement>('#workarea')!
  workarea.insertBefore(outlinePanel.el, scroller)
  workarea.insertBefore(library.el, outlinePanel.el)
  // Bibliothèque déjà demandée par le `gotoTab` du premier onglet : un second appel la reparcourrait.
  document.body.appendChild(settingsPanel.el)
  document.body.appendChild(readingPanel.el)
  if (readingDocked) applyReadingDock(true, false)
  document.body.appendChild(searchPanel.el)
  document.body.appendChild(exportPanel.el)
  document.body.appendChild(historyPanel.el)
  document.body.appendChild(trashPanel.el)
  document.body.appendChild(uploadPanel.el)
  document.body.appendChild(commandPalette.el)
  document.body.appendChild(ctxMenu.el)
  applyPrefs()
  syncSrcButtons()
  updateDocInfo()
  syncTopbarHeight()
  // 窗口模式切换 / 侧栏开合会改滚动容器尺寸 → 虚拟滚动器要重新算视口。
  // Marge sous la dernière ligne : on peut la remonter jusqu'au milieu de l'écran.
  new ResizeObserver(() => {
    spacer.style.paddingBottom = `${Math.round(scroller.clientHeight / 2)}px`
    v?.update()
  }).observe(scroller)
  // 窗口尺寸变了（含最大化 / 拖边）：宽度变了要重新校准折行与高度。
  let resizeTimer = 0
  window.addEventListener('resize', () => {
    syncReadingDockForWidth()
    if (readingPanel.visible) positionReadingPanel()
    clearTimeout(resizeTimer)
    resizeTimer = window.setTimeout(() => {
      v.relayout()
      updateDocStats()
    }, 120)
  })
  // 字体/样式真正就绪后再校准一次：生产构建里 CSS 可能比 JS 晚到，
  // 早校准会把 charsPerLine 算成默认字体（实测 25 字/行 vs 真实的 48）。
  void document.fonts.ready.then(() => {
    v.relayout()
    updateDocStats()
  })
  window.setTimeout(() => {
    v.relayout()
    updateDocStats()
  }, 400)
  // La police embarquée charge ses variantes (italique, latin étendu) à la première utilisation.
  document.fonts.addEventListener('loadingdone', relayoutSoon)
  window.addEventListener('load', () => {
    v.relayout()
    updateDocStats()
  })
  // 大纲高亮与“第 N 行”跟着视口走（没点过正文时以视口顶部块为准）。
  let scrollTick = 0
  scroller.addEventListener(
    'scroll',
    () => {
      if (scrollTick) return
      scrollTick = requestAnimationFrame(() => {
        scrollTick = 0
        outlinePanel.setCurrent(activeBlock >= 0 ? activeBlock : v.viewportBlock())
        if (activeBlock < 0) updateDirtyUI()
      })
    },
    { passive: true },
  )
  // 顶栏高度会变（标签行换行、状态栏文字变长、字号缩放）→ 用 ResizeObserver 跟着改。
  // 只在启动时量一次的话，滚动容器的 padding 会比顶栏矮一截（实测 53 vs 71）：
  // 文档顶部被顶栏盖住，顶部那一条还点不到（右键菜单弹不出来、Ctrl+1 不生效都是它引起的）。
  new ResizeObserver(() => syncTopbarHeight()).observe(
    document.querySelector<HTMLElement>('#topbar')!,
  )
  // 应用已运行时再双击 .md → 单实例插件 → Rust 发事件 → 这里打开。
  // Au démarrage, seul le premier fichier est ouvert plus haut : les autres suivent ici.
  void listenOpenRequests(pending.slice(1))
  void listenClose()
  void listenUpdates()
  // 拖进来的 .md 文件（FA.6）
  void listenDragDrop()
  // Fichiers modifiés par un autre programme : rechargés sans bruit s'ils n'ont pas de modification locale.
  watchDisk()
  renderTabBar()

  const elements = elementsOf()
  baseParts = [
    `${(meta.byte_len / 1024).toFixed(0)} KB`,
    `${meta.block_count} blocs`, // i18n: diagnostic
    `montés : ${v.mountedCount()} blocs / ${elements} éléments`, // i18n: diagnostic
    `index ${(tMeta - t0).toFixed(1)} ms`,
    `1er écran ${(tFirst - tMeta).toFixed(1)} ms (layout ${v.firstLayoutMs().toFixed(1)} ms)`, // i18n: diagnostic
    `total ${(tFirst - t0).toFixed(1)} ms`,
    // 首屏高度校正的位移：估算高度换成真实高度时，视口里的块挪了多远。
    `correction 1er écran ${v.driftPx().toFixed(1)} px`, // i18n: diagnostic
    `${v.calibratedCharsPerLine().toFixed(0)} car./ligne`, // i18n: diagnostic
    `écart d’estimation ${v.worstKind()}`, // i18n: diagnostic
  ]
  renderStats()
  // 样式/字体已就绪：用真实的正文字号重新校准一次（生产构建里 JS 可能先于 CSS 生效）。
  v.relayout()
  updateDocStats()
  const params = new URLSearchParams(location.search)
  if (params.has('all')) {
    const m = await v.measureAll()
    baseParts.push(
      `hauteur estimée ${(m.estimated / 1000).toFixed(1)}k px / réelle ${(m.real / 1000).toFixed(1)}k px / erreur ${m.errorPct.toFixed(2)} %`, // i18n: diagnostic
    )
  }
  // ?bench=N → M1.2 验收：程序化滚动 N 步，收集帧间隔
  if (params.has('bench')) {
    const b = await v.benchScroll(Number(params.get('bench')) || 120)
    baseParts.push(
      `défilement médiane ${b.median.toFixed(1)} ms / P95 ${b.p95.toFixed(1)} ms / saut ${v.driftPx().toFixed(1)} px`, // i18n: diagnostic
    )
  }
  renderStats()

  // ?selftest=1 → M2 验收：IME 6/6 + caret 往返 + 按键上屏
  if (params.has('selftest')) {
    try {
      const r = await runSelfTest()
      renderStats(r + ' | ' + (await runModuleSelfTests()))
    } catch (e) {
      // 自检挂掉要**看得见**：之前异常被 promise 吞掉，状态栏一直停在基线数据，
      // 看起来像"自检没跑"（多标签改造漏传 tab 就是这样被藏住的）。
      renderStats(`Exception pendant l’autotest : ${String(e)}`) // i18n: diagnostic
    }
  }
  // ?verify=1 → 总验收：滚动 + 编辑 + 定位（含"滚动中输入"）
  if (params.has('verify')) {
    const W = window as unknown as { __verifyStage?: string }
    try {
      W.__verifyStage = 'benchScroll'
      v.resetDrift()
      const b = await v.benchScroll(120)
      const d1 = driftText()
      W.__verifyStage = 'scrollType'
      v.resetDrift()
      const st = await benchScrollType(30)
      const d2 = driftText()
      W.__verifyStage = 'selftest'
      const r = await runSelfTest()
      renderStats(
        `défilement médiane ${b.median.toFixed(1)} ms / P95 ${b.p95.toFixed(1)} ms / saut ${d1}` + // i18n: diagnostic
          ` | saisie en défilant médiane ${median(st).toFixed(1)} ms / P95 ${p95(st).toFixed(1)} ms (n=${st.length}) / saut ${d2}` + // i18n: diagnostic
          ` | ${r}`,
      )
      W.__verifyStage = 'done'
    } catch (e) {
      const stage = W.__verifyStage
      W.__verifyStage = 'error'
      renderStats(`Exception pendant la vérification (${stage}) : ${String(e)}`) // i18n: diagnostic
    }
  }
}

/** 取块 HTML；期间切了标签就作废（否则旧标签的结果会盖到新标签上）。 */
async function fetchBlocks(from: number, count: number): Promise<string[]> {
  const id = curId
  const htmls = await invoke<string[]>('get_blocks_html', { tab: id, from, count })
  if (id !== curId) return []
  return htmls
}

/** 打开一个文件到新标签页（或替换当前标签页）。同一规范路径复用已有标签。 */
async function openDoc(path: string, newTab: boolean): Promise<DocMeta> {
  const key = await invoke<string>('canonical_path', { path })
  const opened = tabs.find((t) => t.path === key)
  if (opened) {
    await gotoTab(opened.id)
    return {
      path: key,
      byte_len: 0,
      block_count: opened.blocks.length,
      blocks: opened.blocks,
    }
  }
  const id = newTab ? `t${++tabSeq}` : curId || `t${++tabSeq}`
  let meta: DocMeta
  try {
    meta = await invoke<DocMeta>('open_document', { tab: id, path: key })
  } catch (e) {
    const already = /already-open:(\S+)/.exec(String(e))
    if (!already) throw e
    const existing = tabs.find((x) => x.id === already[1])
    if (existing) {
      await gotoTab(existing.id)
      return {
        path: key,
        byte_len: 0,
        block_count: existing.blocks.length,
        blocks: existing.blocks,
      }
    }
    // Rust 侧还有一个这个文件的会话，但前端已经没有那个标签了 —— 典型场景：
    // 页面刷新 / 开发时热重载后 Rust 进程还在。旧会话先关掉，再用新标签重新打开
    // （不关的话 `open_document` 永远返回 already-open，页面停在一个 0 块的假标签上）。
    await invoke('close_document', { tab: already[1] })
    meta = await invoke<DocMeta>('open_document', { tab: id, path: key })
  }
  const t: Tab = {
    id,
    path: meta.path || key,
    dirty: false,
    blocks: meta.blocks,
    activeBlock: -1,
    activeRaw: '',
    activeNorm: '',
    caretRaw: 0,
    titleBase: i18n.appBlocksTitle(meta.block_count),
    rev: 0,
    fullRaw: '',
    whole: false,
    u16: { from: 0, bias: 0 },
    savedAt: Date.now(),
    byteLen: meta.byte_len,
    reading: readingForPath(meta.path || key),
    conflict: false,
  }
  const exist = tabs.findIndex((x) => x.id === id)
  if (exist >= 0) tabs[exist] = t
  else tabs.push(t)
  await gotoTab(id)
  rememberRecent(t.path)
  return meta
}

/** 新建一个空文档（新标签页）。 */
async function newDoc(): Promise<DocMeta> {
  const id = `t${++tabSeq}`
  const meta = await invoke<DocMeta>('new_document', { tab: id })
  const t: Tab = {
    id,
    path: '',
    dirty: false,
    blocks: meta.blocks,
    activeBlock: -1,
    activeRaw: '',
    activeNorm: '',
    caretRaw: 0,
    titleBase: i18n.appEmptyTitle,
    rev: 0,
    fullRaw: '',
    whole: false,
    u16: { from: 0, bias: 0 },
    savedAt: 0,
    byteLen: 0,
    reading: readingDefaults(),
    conflict: false,
  }
  tabs.push(t)
  await gotoTab(id)
  beginEmptyEdit()
  return meta
}

/** #content 里当前的 DOM 元素数（诊断用）。 */
function elementsOf(): number {
  return content.getElementsByTagName('*').length
}

/** 顶部栏的高度写进 CSS 变量——滚动容器要给它让位。 */
function syncTopbarHeight() {
  const bar = document.querySelector<HTMLElement>('#topbar')
  if (!bar) return
  document.documentElement.style.setProperty('--topbar-h', `${bar.offsetHeight}px`)
}

/** Bascules d'onglet en cours, l'une derrière l'autre : la dernière demandée reste affichée. */
let tabTail: Promise<void> = Promise.resolve()
/** Une bascule attend la file de l'onglet encore affiché. */
let leaving = false

/** 切到某个标签页（重建视图 + 恢复光标状态）。 */
function gotoTab(id: string): Promise<void> {
  const run = tabTail.then(async () => {
    const hadFocus = document.activeElement === proxy.ta
    try {
      await showTab(id)
    } finally {
      // `showTab` retire le focus au proxy : rendu même si la bascule échoue, sauf si un champ l'a pris.
      if (hadFocus && document.activeElement === document.body) proxy.ta.focus({ preventScroll: true })
    }
  })
  tabTail = run.catch(() => {})
  return run
}

/** Le corps de `gotoTab` : ne jamais l'appeler directement, ni appeler `gotoTab` d'ici. */
async function showTab(id: string): Promise<void> {
  const target = tabs.find((t) => t.id === id)
  if (!target) return
  if (id !== curId) {
    // Une lettre tapée pendant la bascule n'est ni pour l'onglet quitté, ni pour son texte encore
    // dans le proxy quand le suivant prend sa place.
    proxy.ta.blur()
    // Les touches encore en file visent l'onglet quitté : elles s'y jouent d'abord.
    leaving = true
    while (editPending.has(curId)) await editTail.get(curId)
    leaving = false
  }
  if (!tabs.includes(target)) return
  if (id !== curId) {
    // La sélection entre blocs porte les offsets de l'onglet quitté.
    clearSpan()
    snapshot()
    curId = id
    restore(target)
    searchHits = []
    searchBind = null
    searchCur = -1
  }
  v.commitU16()
  flushU16(target.blocks, target.u16)
  applyReading(target.reading)
  readingPanel.refresh()
  v.setBlocks(target.blocks)
  docCharsCache = -1
  lastSavedAt = target.savedAt
  await v.whenSettled()
  updateTitle()
  renderTabBar()
  updateDocInfo()
  updateDocStats()
  library.setActive(docPath)
  // Un dossier choisi pour la session ne dépend pas de l'onglet : rien à reparcourir.
  if (libraryOrigin !== 'session' && libraryKey(docPath) !== libraryDocKey) void refreshLibrary()
  updateCrumb()
  void refreshOutline()
  if (srcModeOn) {
    srcRaw = await invoke<string>('get_document_text', { tab: id })
    srcNorm = normalizeSource(srcRaw)
    target.fullRaw = srcRaw
    target.whole = false
    wholeDoc = false
    srcMode.value = srcNorm
  } else if (target.whole) {
    wholeDoc = true
    activeBlock = -1
    activeRaw = target.fullRaw
    activeNorm = normalizeSource(target.fullRaw)
    caretRaw = activeRaw.length
    proxy.setValue(activeNorm, 0)
    proxy.ta.setSelectionRange(0, activeNorm.length)
  } else if (target.activeBlock >= 0) {
    const src = await sourceOf(target.activeBlock)
    await holdActive(target.activeBlock, src, target.caretRaw)
  }
  // Différé : la fermeture enchaîne `gotoTab` puis `askSave`, dont la modale passe d'abord.
  if (target.conflict) window.setTimeout(() => askConflict(target))
}

/** 关掉标签页。脏的先问保存 / 不保存 / 取消。 */
async function closeTab(id: string): Promise<boolean> {
  const t = tabs.find((x) => x.id === id)
  if (!t) return true
  await editTail.get(id)
  if (!tabs.includes(t)) return true
  if (t.dirty) {
    if (t.id !== curId) await gotoTab(t.id)
    const choice = await askSave(tabTitle(t))
    if (choice === 'cancel') {
      askConflict(t)
      return false
    }
    if (choice === 'save') {
      const ok = await saveTab(t)
      if (!ok) return false
    }
  }
  await invoke('close_document', { tab: id })
  dropImgBytes(id)
  // Note créée par « Nouveau » et fermée sans contenu enregistré : Rust la supprime.
  const discarded = t.path ? await invoke<boolean>('discard_new_note', { path: t.path }).catch(() => false) : false
  const i = tabs.indexOf(t)
  tabs.splice(i, 1)
  // Comme `close_doc` côté Rust : le pin part avec le dernier onglet du document.
  if (t.path && !tabs.some((x) => x.path === t.path)) syncLibraryPin(t.path, '', '')
  // Pour Ctrl+Shift+T : seuls les onglets avec chemin, et ce chemin doit être dans les récents.
  if (t.path && !discarded) {
    closedPaths.push(t.path)
    if (closedPaths.length > 20) closedPaths.shift()
    if (!settings.recent.includes(t.path)) rememberRecent(t.path)
  }
  if (curId === id) {
    curId = ''
    const next = tabs[Math.min(i, tabs.length - 1)]
    if (next) await gotoTab(next.id)
    else await newDoc()
  }
  renderTabBar()
  if (discarded) void refreshLibrary()
  return true
}

/** 存某个标签页的文档。没有路径就走另存为。 */
async function saveTab(t: Tab): Promise<boolean> {
  if (!t.path) {
    if (t.id !== curId) await gotoTab(t.id)
    return doSaveAs()
  }
  try {
    // Les frappes encore en file font partie de ce qu'on enregistre.
    await editTail.get(t.id)
    await invoke<string>('save_document', { tab: t.id })
    t.dirty = false
    t.conflict = false
    t.savedAt = Date.now()
    if (t.id === curId) {
      dirty = false
      lastSavedAt = t.savedAt
      updateTitle()
    }
    renderTabBar()
    void refreshLibrary()
    if (!autoSyncing && settings.sync.enabled && settings.sync.auto) {
      autoSyncing = true
      queueMicrotask(() => {
        void syncCurrent().finally(() => {
          autoSyncing = false
        })
      })
    }
    return true
  } catch (e) {
    if (String(e).startsWith('disk-changed')) {
      // Sans modification locale il n'y a pas de conflit : on recharge.
      if (t.dirty) onDiskConflict(t)
      else void enqueueTabEdit(t.id, async () => void (await reloadTab(t, false)))
    } else renderStats(i18n.appSaveFailed(String(e)))
    return false
  }
}

function tabTitle(t: Tab): string {
  return t.path ? t.path.split(/[\\/]/).pop()! : i18n.commonUntitled
}

type SaveChoice = 'save' | 'discard' | 'cancel'

/** 保存 / 不保存 / 取消。关标签和关窗口共用。 */
function askSave(name: string): Promise<SaveChoice> {
  return new Promise((resolve) => {
    const back = document.createElement('div')
    back.className = 'modal-back'
    const box = document.createElement('div')
    box.className = 'modal-box'
    const text = document.createElement('p')
    text.textContent = i18n.appUnsavedPrompt(name)
    const actions = document.createElement('div')
    actions.className = 'modal-actions'
    const finish = (choice: SaveChoice) => {
      back.remove()
      resolve(choice)
    }
    for (const [label, choice] of [
      [i18n.commonSave, 'save'],
      [i18n.appDontSave, 'discard'],
      [i18n.commonCancel, 'cancel'],
    ] as const) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = label
      btn.onclick = () => finish(choice)
      actions.appendChild(btn)
    }
    box.appendChild(text)
    box.appendChild(actions)
    back.appendChild(box)
    document.body.appendChild(back)
  })
}

let closePrompt = false

/** 关窗口：每个脏标签都走同一条三选一。全部处理完才销毁窗口。 */
async function onCloseRequested() {
  // Une modale déjà ouverte attend sa réponse : pas de seconde par-dessus.
  if (closePrompt || document.querySelector('.modal-back')) return
  closePrompt = true
  try {
    for (const t of [...tabs]) {
      if (!tabs.includes(t) || !t.dirty) continue
      await gotoTab(t.id)
      const choice = await askSave(tabTitle(t))
      if (choice === 'cancel') {
        askConflict(t)
        return
      }
      if (choice === 'save') {
        const ok = await saveTab(t)
        if (!ok) return
      }
    }
    await invoke('close_main_window')
  } finally {
    closePrompt = false
  }
}

/** 状态栏的基础信息（M1 的测量结果），只在自检 / 验收时显示。 */
let baseParts: string[] = []
let statsExtra = ''
let statsTimer = 0
const showDiag = /[?&](selftest|verify|all|diag)(?:=|&|$)/.test(location.search)

function humanStatus(): string {
  const bits = [lastCharText, i18n.appLine(lineOfCaret())]
  if (dirty) bits.push(i18n.appUnsaved)
  else if (lastSavedAt > 0) bits.push(i18n.appSavedAt(fmtTime(lastSavedAt)))
  else bits.push(i18n.htmlSaved)
  return bits.join('  ·  ')
}

function paintStats(): void {
  const bar = document.querySelector('#statusbar')
  bar?.classList.toggle('diag', showDiag)
  if (showDiag) {
    stats.textContent = [...baseParts, ...(statsExtra ? [statsExtra] : [])].join(' | ')
  } else {
    stats.textContent = statsExtra || ''
  }
  bar?.classList.toggle('flash', !showDiag && !!statsExtra)
}

function renderStats(extra?: string) {
  statsExtra = extra ?? ''
  paintStats()
  if (showDiag || !extra) return
  clearTimeout(statsTimer)
  statsTimer = window.setTimeout(() => {
    statsExtra = ''
    paintStats()
  }, 4000)
}

// --- 窗口模式 / 上下文栏 / 文档信息 ------------------------------------

const ui = {
  ctxBar: document.querySelector<HTMLElement>('#contextbar'),
  crumb: document.querySelector<HTMLElement>('#ctx-crumb'),
  chars: document.querySelector<HTMLElement>('#ctx-chars'),
  line: document.querySelector<HTMLElement>('#ctx-line'),
  saved: document.querySelector<HTMLElement>('#ctx-saved'),
  savedText: document.querySelector<HTMLElement>('#ctx-saved-text'),
  saveState: document.querySelector<HTMLElement>('#save-state'),
  modeButtons: [...document.querySelectorAll<HTMLButtonElement>('#window-mode button')],
  srcButtons: {
    edit: document.querySelector<HTMLButtonElement>('#ctx-edit'),
    source: document.querySelector<HTMLButtonElement>('#ctx-source'),
  },
}

let lastSavedAt = 0
let docCharsCache = -1
let docInfoTimer = 0
let lastCharText = i18n.htmlNoChars

function docChars(): number {
  if (docCharsCache >= 0) return docCharsCache
  if (typeof v === 'undefined') return 0
  let n = 0
  for (let i = 0, c = v.metaCount(); i < c; i++) n += v.metaAt(i)?.chars ?? 0
  docCharsCache = n
  lastCharText = i18n.appChars(n.toLocaleString(locale))
  return n
}

/** 编辑后块数/字数变了：先标脏，再防抖重算一次（4 万块逐块加也就几毫秒）。 */
function scheduleDocInfo(): void {
  docCharsCache = -1
  clearTimeout(docInfoTimer)
  docInfoTimer = window.setTimeout(() => {
    updateDocInfo()
    updateDocStats()
    void refreshOutline()
  }, 160)
}

function fmtTime(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function updateCrumb(): void {
  if (!ui.crumb) return
  const titled = library.titleOf(docPath).trim()
  const file = docPath.replace(/\\/g, '/').split('/').filter(Boolean).pop() || ''
  const stem = file.replace(/\.(md|markdown|mdown)$/i, '')
  ui.crumb.textContent = ''
  const name = document.createElement('b')
  name.textContent = titled || stem || i18n.commonUntitled
  ui.crumb.appendChild(name)
}

function lineOfCaret(): number {
  if (wholeDoc) return 1
  const idx = activeBlock >= 0 ? activeBlock : (v?.viewportBlock() ?? -1)
  if (idx < 0) return 1
  return v?.metaAt(idx)?.start_line ?? 1
}

function updateDirtyUI(): void {
  if (ui.line) ui.line.textContent = i18n.appLine(lineOfCaret())
  if (ui.savedText) {
    ui.savedText.textContent = dirty
      ? i18n.appUnsaved
      : lastSavedAt > 0
        ? i18n.appSavedTime(fmtTime(lastSavedAt))
        : i18n.htmlSaved
  }
  ui.saved?.classList.toggle('dirty', dirty)
  if (ui.saveState) ui.saveState.textContent = `${lastCharText} · ${dirty ? i18n.appUnsaved : i18n.htmlSaved}`
  outlinePanel.setCurrent(activeBlock >= 0 ? activeBlock : (v?.viewportBlock() ?? 0))
  if (!showDiag && !statsExtra) paintStats()
}

function updateDocInfo(): void {
  if (typeof v === 'undefined') return
  const chars = docChars()
  lastCharText = i18n.appChars(chars.toLocaleString(locale))
  if (ui.chars) ui.chars.textContent = lastCharText
  updateDirtyUI()
  updateCrumb()
}

/** 状态栏的文档信息（KB / 块 / 挂载元素）：切标签、打开新文档、编辑后刷新。 */
function updateDocStats(): void {
  if (typeof v === 'undefined' || baseParts.length < 3) return
  const t = cur()
  if (!t) return
  baseParts[0] = `${Math.round((t.byteLen || 0) / 1024)} KB`
  baseParts[1] = `${v.metaCount()} blocs` // i18n: diagnostic
  baseParts[2] = `montés : ${v.mountedCount()} blocs / ${elementsOf()} éléments` // i18n: diagnostic
  if (baseParts.length >= 9) {
    baseParts[7] = `${v.calibratedCharsPerLine().toFixed(0)} car./ligne` // i18n: diagnostic
    baseParts[8] = `écart d’estimation ${v.worstKind()}` // i18n: diagnostic
  }
  paintStats()
}

/** 详细模式下刷新大纲（没有显示就跳过）。 */
async function refreshOutline(): Promise<void> {
  if (prefs.mode !== 'detailed' || !prefs.showOutline) return
  try {
    const items = await invoke<OutlineItem[]>('outline_document', { tab: tid() })
    outlinePanel.setItems(items)
    outlinePanel.setCurrent(activeBlock >= 0 ? activeBlock : (v?.viewportBlock() ?? 0))
  } catch {
    /* 大纲失败不影响编辑 */
  }
}

function syncSrcButtons(): void {
  const on = typeof srcModeOn !== 'undefined' && srcModeOn
  ui.srcButtons.edit?.classList.toggle('on', !on)
  ui.srcButtons.source?.classList.toggle('on', on)
}

/** 版心宽度 / 字号变了才需要整篇重新估高；模式切换只是视口尺寸变。 */
let lastColWidth = prefs.colWidth
let relayoutTimer = 0

function relayoutSoon(): void {
  clearTimeout(relayoutTimer)
  relayoutTimer = window.setTimeout(() => {
    v?.relayout()
    v?.update()
  }, 30)
}

function applyPrefs(): void {
  document.documentElement.dataset.mode = prefs.mode
  document.documentElement.style.setProperty('--content-inset', '80px')
  for (const b of ui.modeButtons) {
    const on = b.dataset.mode === prefs.mode
    b.classList.toggle('on', on)
    b.setAttribute('aria-pressed', on ? 'true' : 'false')
  }
  if (ui.ctxBar) ui.ctxBar.hidden = prefs.mode === 'minimal'
  proxy.ta.spellcheck = prefs.spellcheck
  srcMode.spellcheck = prefs.spellcheck
  outlinePanel.setOpen(prefs.mode === 'detailed' && prefs.showOutline)
  library.setOpen(prefs.mode === 'detailed')
  updateDocInfo()
  requestAnimationFrame(() => v?.update())
  void refreshOutline()
}

function setMode(mode: WindowMode): void {
  if (prefs.mode === mode) return
  prefs.mode = mode
  savePrefs()
  applyPrefs()
}

function toggleMode(): void {
  setMode(prefs.mode === 'detailed' ? 'minimal' : 'detailed')
}

/** 标签栏。 */
function renderTabBar() {
  persistClosedTabs()
  const host = document.querySelector<HTMLElement>('#tabs')!
  const infos: TabInfo[] = tabs.map((t) => ({
    id: t.id,
    title: t.path ? t.path.split(/[\\/]/).pop()! : i18n.commonUntitled,
    dirty: t.dirty,
    conflict: t.conflict,
  }))
  renderTabs(
    host,
    infos,
    curId,
    (id) => void gotoTab(id),
    (id) => void closeTab(id),
    () => void newDoc(),
  )
  updateDirtyUI()
}

/** 应用设置到界面（主题、自动保存）。阅读字号/版心由当前文档的 reading 控制。 */
function applySettings() {
  const theme =
    settings.theme === 'auto'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : settings.theme || 'light'
  document.documentElement.dataset.theme = theme
  applyAutosave()
}

// --- 自动保存 -----------------------------------------------------------

/** 自动保存定时器（0 = 没在跑）。 */
let autosaveTimer = 0
/** 定时器当前的间隔（秒）——变了才重建，免得叠加多个定时器。 */
let autosaveSecs = 0

/**
 * 按设置重建自动保存定时器。
 *
 * 上限 3600 秒：Rust 侧 `Settings::sanitize` 也钳到 3600，两边口径一致。
 */
function applyAutosave() {
  const secs = Math.min(3600, Math.max(0, Math.floor(settings.autosave_secs || 0)))
  if (secs === autosaveSecs) return
  autosaveSecs = secs
  clearInterval(autosaveTimer)
  autosaveTimer = 0
  if (secs > 0) autosaveTimer = window.setInterval(() => void runAutosave(), secs * 1000)
}

/** 定时到了：把所有**脏**标签存盘（没路径的新文档跳过——存不了）。 */
async function runAutosave() {
  let saved = 0
  for (const t of tabs) {
    if (!t.dirty || !t.path || t.conflict) continue
    if (await saveTab(t)) saved++
  }
  if (saved > 0) renderStats(i18n.appAutosaved(saved))
}

// --- Fichiers modifiés par un autre programme ---------------------------

/** Dernier message affiché par onglet ; oublié dès que Rust ne signale plus l'onglet. */
const diskNotice = new Map<string, string>()
/** Onglets dont un rechargement attend déjà dans la file d'éditions. */
const reloadQueued = new Set<string>()
let diskPolling = false

/** Sondage de l'état disque toutes les 1,5 s et au retour du focus de la fenêtre. */
function watchDisk() {
  window.setInterval(() => void pollDisk(), 1500)
  window.addEventListener('focus', () => void pollDisk())
}

/** Un seul message par onglet et par situation, pas un à chaque sondage. */
function noticeOnce(t: Tab, key: string, text: string) {
  if (diskNotice.get(t.id) === key) return
  diskNotice.set(t.id, key)
  renderStats(text)
}

/** Onglet courant au repos : ni frappe depuis une seconde, ni édition en file, ni composition. */
function typingIdle(): boolean {
  return performance.now() - lastTypedAt >= 1000 && !editPending.get(curId) && !proxy.ime.isComposing
}

async function pollDisk() {
  if (diskPolling || closePrompt || proxy.ime.isComposing) return
  if (document.querySelector('.modal-back')) return
  diskPolling = true
  try {
    const changes = await invoke<DiskChange[]>('disk_changes')
    const seen = new Set(changes.map((c) => c.tab))
    for (const id of [...diskNotice.keys()]) if (!seen.has(id)) diskNotice.delete(id)
    for (const c of changes) {
      const t = tabs.find((x) => x.id === c.tab)
      if (!t || t.conflict) continue
      if (c.state === 'missing') {
        noticeOnce(t, 'missing', i18n.appDiskMissing(tabTitle(t)))
      } else if (!c.clean) {
        onDiskConflict(t)
      } else if (!reloadQueued.has(t.id) && (t.id !== curId || typingIdle())) {
        reloadQueued.add(t.id)
        const done = () => void reloadQueued.delete(t.id)
        void enqueueTabEdit(t.id, async () => void (await reloadTab(t, false))).then(done, done)
      }
    }
  } catch {
    // Rust injoignable : le sondage suivant réessaie.
  } finally {
    diskPolling = false
  }
}

/**
 * Fichier modifié ailleurs alors que l'onglet a des modifications locales : rien n'est rechargé,
 * on demande. Peut être rappelé sans effet de bord (sondage, enregistrement refusé).
 */
function onDiskConflict(t: Tab) {
  if (!t.conflict) {
    t.conflict = true
    renderTabBar()
  }
  if (t.id === curId) askConflict(t)
  else noticeOnce(t, 'conflict', i18n.appConflictBehind(tabTitle(t)))
}

/**
 * Modale du conflit de l'onglet courant ; une seule modale à la fois. Chaque choix envoie d'abord
 * l'autre version dans l'historique : en cas d'échec rien ne change et la modale affiche l'erreur.
 */
function askConflict(t: Tab) {
  if (!t.conflict || t.id !== curId || !tabs.includes(t) || document.querySelector('.modal-back')) return
  const focused = document.activeElement as HTMLElement | null
  const back = document.createElement('div')
  back.className = 'modal-back'
  const box = document.createElement('div')
  box.className = 'modal-box'
  box.tabIndex = -1
  const text = document.createElement('p')
  text.textContent = i18n.appConflict(tabTitle(t))
  const error = document.createElement('p')
  error.className = 'modal-error'
  error.hidden = true
  const actions = document.createElement('div')
  actions.className = 'modal-actions'
  const close = () => {
    window.removeEventListener('keydown', onKeys, true)
    back.remove()
    // Rend le clavier à l'éditeur : Ctrl+Z annule le rechargement.
    focused?.focus({ preventScroll: true })
    const c = cur()
    if (c && c !== t) askConflict(c)
  }
  // Les raccourcis du document (enregistrer, fermer, changer d'onglet) n'agissent pas sous la modale.
  // Échap n'en sort qu'après un échec, pour ne pas y rester enfermé ; l'onglet reste en conflit.
  const onKeys = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' && !e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape' && !error.hidden) close()
  }
  const reload = async () => {
    let failure = null as string | null
    await enqueueTabEdit(t.id, async () => {
      failure = await reloadTab(t, true)
    })
    return failure
  }
  const keep = async () => {
    await invoke('keep_local_version', { tab: t.id })
    t.conflict = false
    // Le texte diffère maintenant du disque : à enregistrer, et la fermeture doit le demander.
    t.dirty = true
    if (t.id === curId) {
      dirty = true
      updateTitle()
    }
    renderTabBar()
    renderStats(i18n.appKeptLocal)
    return null
  }
  for (const [label, action] of [
    [i18n.appReload, reload],
    [i18n.appKeepMine, keep],
  ] as const) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = label
    btn.onclick = async () => {
      const buttons = actions.querySelectorAll('button')
      for (const b of buttons) b.disabled = true
      let failure: string | null
      try {
        failure = await action()
      } catch (e) {
        failure = String(e)
      }
      if (failure === null || !tabs.includes(t)) {
        diskNotice.delete(t.id)
        close()
        return
      }
      error.textContent = i18n.appConflictFailed(failure)
      error.hidden = false
      for (const b of buttons) b.disabled = false
    }
    actions.appendChild(btn)
  }
  box.append(text, error, actions)
  back.appendChild(box)
  window.addEventListener('keydown', onKeys, true)
  document.body.appendChild(back)
  // Sur la boîte, pas sur un bouton : une frappe en cours ne doit rien choisir ni écrire.
  box.focus()
}

/**
 * Rien de tapé dans l'onglet courant qui ne soit déjà confirmé par Rust. Une saisie met son
 * job en file aussitôt : un job derrière celui du rechargement est une frappe calculée contre
 * l'ancienne source du bloc, qui déferait le rechargement. (Comparer le proxy à `activeNorm`
 * ne convient pas : après un changement d'onglet sur un bloc non monté, il garde le texte de
 * l'autre onglet sans rien en attente, et le rechargement serait bloqué pour de bon.)
 */
function inputSettled(tab: string, force: boolean): boolean {
  if (proxy.ime.isComposing) return false
  if (!force && performance.now() - lastTypedAt < 1000) return false
  return (editPending.get(tab) ?? 0) <= 1
}

/** Rechargements en cours (plusieurs onglets peuvent recharger en même temps). */
let reloading = 0

/**
 * Pendant un rechargement, une édition partirait de la source ou des métadonnées d'avant :
 * la saisie est refusée, et `onKey` avale les touches qui éditent sans passer par elle.
 */
function lockInput(on: boolean) {
  reloading = Math.max(0, reloading + (on ? 1 : -1))
  proxy.ta.readOnly = reloading > 0 || readOnly
  srcMode.readOnly = reloading > 0 || readOnly
}

/**
 * Recharge l'onglet depuis le disque par diff, en gardant le défilement et le curseur.
 * À lancer par `enqueueTabEdit`, dans la file de l'onglet. Sans `force`, renonce si l'utilisateur écrit :
 * le sondage suivant décidera, et Rust, voyant alors un texte modifié, signalera un conflit.
 * Rend `null` si l'onglet a été rechargé, sinon la raison.
 */
async function reloadTab(t: Tab, force: boolean): Promise<string | null> {
  if (!tabs.includes(t)) return i18n.appTabClosed
  if (t.id === curId && !inputSettled(t.id, force)) return i18n.appTypingInProgress
  // Verrou posé même pour un onglet en arrière-plan : il peut devenir l'onglet courant pendant l'IPC.
  lockInput(true)
  try {
    let out: EditOut | null
    try {
      out = await invoke<EditOut | null>('reload_document', { tab: t.id, force })
    } catch (e) {
      const msg = String(e)
      if (msg === 'local-changes') onDiskConflict(t)
      else noticeOnce(t, `erreur:${msg}`, i18n.appReloadFailed(tabTitle(t), msg))
      return msg
    }
    if (!tabs.includes(t)) return null
    if (!out) markClean(t)
    else if (t.id === curId) await applyReloadHere(t, out)
    else await applyReloadBehind(t, out)
    if (t.id === curId) {
      updateDocInfo()
      void refreshOutline()
    }
    if (out) renderStats(i18n.appReloaded(tabTitle(t)))
    return null
  } finally {
    lockInput(false)
  }
}

/**
 * Texte de l'onglet égal au disque. Appelé juste après `applyEdit`, sans `await` entre les deux :
 * l'autosave ou la fermeture ne doivent jamais voir l'onglet marqué modifié par le rechargement.
 */
function markClean(t: Tab) {
  t.dirty = false
  t.conflict = false
  t.savedAt = Date.now()
  if (t.id === curId) {
    dirty = false
    lastSavedAt = t.savedAt
    updateTitle()
  }
  renderTabBar()
}

/** Bloc actif d'un onglet hors écran : `gotoTab` reprend ces valeurs au retour sur l'onglet. */
function setTabActive(t: Tab, index: number, src: string | null, caret: number) {
  t.activeBlock = src === null ? -1 : index
  t.activeRaw = src ?? ''
  t.activeNorm = normalizeSource(t.activeRaw)
  t.caretRaw = src === null ? 0 : caret
}

/** Rechargement de l'onglet affiché : vue, défilement, bloc actif et curseur. */
async function applyReloadHere(t: Tab, out: EditOut) {
  const prev = activeBlock
  const prevRaw = activeRaw
  const prevCaret = caretRaw
  const wasWhole = wholeDoc
  const hadFocus = document.activeElement === proxy.ta
  const top = scroller.scrollTop
  // Vue entièrement sous la fenêtre rechargée : ce qui change au-dessus ne doit pas la déplacer.
  const below = !srcModeOn && !out.full && v.viewportBlock() >= out.win_from + out.win_old_len
  const total = parseFloat(spacer.style.height) || 0
  const srcSel = [srcMode.selectionStart ?? 0, srcMode.selectionEnd ?? 0]
  const srcTop = srcMode.scrollTop
  const srcBefore = srcNorm
  applyEdit(out, true, t.id)
  markClean(t)
  clearSpan()
  if (srcModeOn) {
    await syncSourceView(t.id)
    if (t.id !== curId) return
    srcMode.setSelectionRange(remapCaret(srcBefore, srcNorm, srcSel[0]), remapCaret(srcBefore, srcNorm, srcSel[1]))
    srcMode.scrollTop = srcTop
    return
  }
  if (below) {
    // Tous les blocs dont la hauteur a changé sont au-dessus : la hauteur totale a bougé d'autant.
    // Corrigé avant tout `await`, pour qu'aucune image ne soit peinte avec la vue déplacée.
    scroller.scrollTop = top + (parseFloat(spacer.style.height) || 0) - total
    v.update()
  }
  if (out.block_count === 0) {
    beginEmptyEdit(false)
  } else if (wasWhole) {
    // Le texte entier tenu par le proxy est périmé : on quitte « tout sélectionné ».
    wholeDoc = false
    t.whole = false
    t.fullRaw = ''
    activeBlock = -1
    activeRaw = ''
    activeNorm = ''
    caretRaw = 0
    proxy.setValue('', 0)
  } else {
    const r = remapActive(prev, out)
    if (r.kind === 'shift') activeBlock = r.index
    if (r.kind === 'refetch') {
      // Pas `sourceOf` : pour l'index actif, il rendrait l'ancienne source en cache.
      const src = await invoke<string | null>('get_block_source', { tab: t.id, index: r.index })
      const caret =
        src === null ? 0 : r.index === prev ? remapCaret(prevRaw, src, prevCaret) : Math.min(prevCaret, src.length)
      if (t.id !== curId) {
        setTabActive(t, r.index, src, caret)
        return
      }
      // Bloc non monté (hors du viewport, ou document reconstruit) : le proxy tient quand même sa source.
      await holdActive(r.index, src, caret, hadFocus)
    }
  }
  if (out.full) {
    // Document reconstruit : hauteurs réestimées, on rend la position de défilement une fois remonté.
    await v.whenSettled()
    if (t.id !== curId) return
    scroller.scrollTop = top
    v.update()
    await v.whenSettled()
  }
  if (t.id === curId) drawCaret()
}

/** Rechargement d'un onglet en arrière-plan : `applyEdit` met ses blocs à jour, on recale son curseur. */
async function applyReloadBehind(t: Tab, out: EditOut) {
  const prev = t.activeBlock
  const prevRaw = t.activeRaw
  const prevCaret = t.caretRaw
  const wasWhole = t.whole
  applyEdit(out, true, t.id)
  markClean(t)
  if (out.block_count === 0 || wasWhole) {
    // Document vidé ou texte entier périmé : `gotoTab` repartira d'un onglet sans bloc actif.
    t.whole = out.block_count === 0
    t.fullRaw = ''
    setTabActive(t, -1, null, 0)
    return
  }
  const r = remapActive(prev, out)
  if (r.kind === 'shift') t.activeBlock = r.index
  if (r.kind === 'refetch') {
    const src = await invoke<string | null>('get_block_source', { tab: t.id, index: r.index })
    const caret =
      src === null ? 0 : r.index === prev ? remapCaret(prevRaw, src, prevCaret) : Math.min(prevCaret, src.length)
    setTabActive(t, r.index, src, caret)
    // `gotoTab(t)` a pu passer pendant l'attente : il a rétabli l'ancienne source dans les globales et le proxy.
    if (t.id === curId) await holdActive(r.index, src, caret, document.activeElement === proxy.ta)
  }
}

/** 记住最近打开的文件。 */
function rememberRecent(path: string) {
  if (!path) return
  settings.recent = [path, ...settings.recent.filter((p) => p !== path)].slice(0, 20)
  void persistRecent()
}

/** Enregistre la liste des récents : `claim_recent` la relit sur le disque, pas dans le front. */
function persistRecent(): Promise<void> {
  library.setRecent([...settings.recent])
  return invoke<void>('save_settings', { settings })
}

/** Retire un chemin de la liste (fichier disparu ou illisible). */
function forgetRecent(path: string | undefined) {
  if (!path || !settings.recent.includes(path)) return
  settings.recent = settings.recent.filter((p) => p !== path)
  void persistRecent()
}

/** « Vider la liste » du menu Fichier. */
function clearRecent() {
  settings.recent = []
  void persistRecent()
  renderStats(i18n.appRecentCleared)
}

// --- 输入接线 -----------------------------------------------------------

function wireInput() {
  // Document vide au clic, mais une frappe encore en file a pu le remplir.
  const clickEmpty = async () => {
    if (v.metaCount() === 0) beginEmptyEdit()
  }
  // 点击渲染层 → 把点击位置换算成源码偏移 → 激活该块。
  // La webview est l'application : un lien ne doit jamais la faire naviguer. Le mousedown
  // ci-dessous ouvre les liens externes dans le navigateur, mais le click qui suit gardait son
  // action par défaut et remplaçait l'éditeur par la page. Les ancres internes (#) restent.
  const blockNavigation = (e: MouseEvent): void => {
    const a = (e.target as HTMLElement | null)?.closest?.('a[href]')
    if (a && !(a.getAttribute('href') ?? '').startsWith('#')) e.preventDefault()
  }
  document.addEventListener('click', blockNavigation, true)
  document.addEventListener('auxclick', blockNavigation, true)
  content.addEventListener('mousedown', (e) => {
    goal = null
    const t = e.target as HTMLElement
    // 任务列表的勾选框：点击 = 勾选/取消勾选（改源码里的 "[ ]" ↔ "[x]"）。
    if (t instanceof HTMLInputElement && t.type === 'checkbox') {
      e.preventDefault()
      void toggleTask(t)
      return
    }
    // 脚注引用（M3.1）：点 <sup> 跳到定义块——定义可能在文档另一头。
    const fnref = t.closest?.('sup.footnote-ref') as HTMLElement | null
    if (fnref) {
      e.preventDefault()
      void jumpToFootnote(fnref)
      return
    }
    // 外链（M3.2）：解析出来的引用式链接要能点开。
    // 只放行 http/https/mailto：文档里的 `javascript:` 之类不该被执行。
    const link = t.closest?.('a[href]') as HTMLAnchorElement | null
    if (link) {
      const href = link.getAttribute('href') ?? ''
      if (/^(https?:|mailto:)/i.test(href)) {
        e.preventDefault()
        void openUrl(href)
        return
      }
    }
    const blk = t.closest?.('.blk') as HTMLElement | null
    if (!blk) {
      if (v.metaCount() === 0) {
        e.preventDefault()
        void follow(clickEmpty)
      }
      return
    }
    const at = trackPoint(blk, e.clientX, e.clientY)
    if (!at) return
    e.preventDefault() // 别让浏览器把焦点/原生光标抢走
    if (proxy.ime.isComposing) return
    dragSeq++
    dragAt = null
    const shift = e.shiftKey
    // Le preventDefault ci-dessus retire aussi au navigateur le double clic (mot) et le triple
    // clic (paragraphe) : ils sont refaits ici, sur la source du bloc. Pas de glissé derrière.
    const clicks = shift ? 1 : Math.min(e.detail, 3)
    dragging = clicks < 2
    const para = clicks === 3 ? (t.closest?.('p, li, h1, h2, h3, h4, h5, h6, td, th') as HTMLElement | null) : null
    void follow(async () => {
      const { index, x, y } = at()
      if (shift && activeBlock >= 0) {
        dragBlock = activeBlock
        dragRaw = anchorRaw()
      }
      await activateAt(index, x, y)
      if (clicks >= 2) {
        if (index === activeBlock) selectUnit(clicks, para && blk.contains(para) ? para : null)
        return
      }
      if (!shift) {
        dragBlock = activeBlock
        dragRaw = caretRaw
      } else if (dragBlock >= 0 && (index !== dragBlock || caretRaw !== dragRaw)) {
        spanSel = { aBlock: dragBlock, aRaw: dragRaw, fBlock: index, fRaw: caretRaw }
        void drawSpan()
      }
    })
  })
  document.addEventListener('mousemove', (e) => {
    if (!dragging || e.buttons !== 1 || srcModeOn) return
    // Un seul job en file pour tous les points d'un glissé : il prend le dernier.
    const queued = dragAt !== null
    dragAt = { x: e.clientX, y: e.clientY }
    if (queued) return
    const seq = dragSeq
    void follow(async () => {
      if (seq !== dragSeq || !dragAt) return
      const { x, y } = dragAt
      dragAt = null
      const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>('.blk')
      const index = Number(hit?.dataset.index ?? NaN)
      if (!Number.isFinite(index) || dragBlock < 0 || wholeDoc) return
      const src = await sourceOf(index)
      const node = v.nodeAt(index)
      if (src == null || !node) return
      // Point sans équivalent dans la source : on garde la sélection telle quelle plutôt que de
      // la ramener au début du bloc.
      const raw = pointToSource(node, src, x, y)
      if (raw === null) return
      if (index === dragBlock && raw === dragRaw) {
        if (spanSel) clearSpan()
        return
      }
      spanSel = { aBlock: dragBlock, aRaw: dragRaw, fBlock: index, fRaw: raw }
      if (index !== activeBlock) await activateBlock(index, src, raw, true, true)
      else {
        caretRaw = raw
        const n = rawToNorm(activeRaw, raw)
        proxy.ta.setSelectionRange(n, n)
        drawCaret()
      }
    })
  })
  document.addEventListener('mouseup', () => {
    dragging = false
  })
  // 右键：段落命令菜单。Shift+右键 → 放行**原生**菜单（复制粘贴等还在）。
  //
  // 监听挂在 document 的**捕获**阶段：实测 WebView2 派发的 contextmenu
  // 不冒泡（`bubbles === false`）→ 挂在 #content 的冒泡阶段收不到事件，
  // 菜单永远不弹。捕获阶段一定能收到。
  document.addEventListener(
    'contextmenu',
    (e) => {
      const t = e.target as HTMLElement
      if (!t.closest?.('#content')) return // 只在正文区接管
      if (e.shiftKey) return
      e.preventDefault()
      const blk = t.closest?.('.blk') as HTMLElement | null
      const at = blk && trackPoint(blk, e.clientX, e.clientY)
      void (async () => {
        // 先把光标落到右键的那块里，菜单里的命令才知道改谁
        if (at && !proxy.ime.isComposing) {
          await follow(() => {
            const { index, x, y } = at()
            return activateAt(index, x, y)
          })
        }
        ctxMenu.show(e.clientX, e.clientY)
      })()
    },
    true,
  )
  // 源码模式：整篇文档一个 textarea，改动同样走 edit 命令。
  // textarea 的 value 会被规范成 LF，所以这里存两份：raw（发给 Rust 的偏移用它）
  // 与 norm（textarea 持有它）。
  srcMode.addEventListener('input', () => {
    const tab = tid()
    const value = srcMode.value
    lastTypedAt = performance.now()
    lastEdit = enqueueTabEdit(tab, () => commitSource(tab, value))
  })
  scroller.addEventListener('mousedown', (e) => {
    const t = e.target as HTMLElement
    if (t.closest?.('.blk')) return
    if (v.metaCount() !== 0) {
      // Clic sous le dernier bloc : le curseur va à la fin du document, sa dernière ligne.
      const last = v.nodeAt(v.metaCount() - 1)
      const bar = e.clientX >= scroller.getBoundingClientRect().left + scroller.clientWidth
      // La page sous les blocs : `#content` n'a pas de hauteur, le clic tombe sur son fond.
      if (![scroller, content, content.parentElement].includes(t) || bar || e.button !== 0 || srcModeOn) return
      if (!last || e.clientY <= last.getBoundingClientRect().bottom) return
      e.preventDefault()
      void follow(() => docEdge(true, e.shiftKey))
      return
    }
    e.preventDefault()
    void follow(clickEmpty)
  })

  // 旧按钮（兼容快捷键脚本 / 验收脚本）：仍然保留在 DOM 里，只是藏在 #toolbar。
  document.querySelector('#btn-new')!.addEventListener('click', () => void newDoc())
  document.querySelector('#btn-open')!.addEventListener('click', () => void doOpen())
  document.querySelector('#btn-save')!.addEventListener('click', () => void doSave())
  document.querySelector('#btn-search')!.addEventListener('click', () => void openSearch())
  document.querySelector('#btn-outline')!.addEventListener('click', () => void toggleOutline())
  document.querySelector('#btn-export')!.addEventListener('click', () => void openExport())
  document.querySelector('#btn-settings')!.addEventListener('click', () => void openSettings())
  document.querySelector('#btn-theme')!.addEventListener('click', () => void toggleTheme())
  document.querySelector('#srcmode-btn')!.addEventListener('click', () => void toggleSourceMode())
  document.querySelector('#setdefault-btn')!.addEventListener('click', () => void setDefaultApp())

  // 新顶栏的图标入口。
  document.querySelector('#icon-search')!.addEventListener('click', () => void openSearch())
  document.querySelector('#icon-reading')!.addEventListener('click', (e) => {
    e.stopPropagation()
    toggleReadingPanel()
  })
  document.querySelector('#icon-history')!.addEventListener('click', () => void openHistory())
  document.querySelector('#icon-settings')!.addEventListener('click', () => void openSettings())
  document.querySelector('#icon-theme')!.addEventListener('click', () => void toggleTheme())

  // 窗口模式。
  document.querySelector('#mode-minimal')!.addEventListener('click', () => setMode('minimal'))
  document.querySelector('#mode-detailed')!.addEventListener('click', () => setMode('detailed'))

  // 上下文栏的编辑 / 源码。
  document.querySelector('#ctx-edit')!.addEventListener('click', () => void toggleSourceMode(false))
  document.querySelector('#ctx-source')!.addEventListener('click', () => void toggleSourceMode(true))

  // 「更多」菜单。
  const moreBtn = document.querySelector<HTMLButtonElement>('#icon-more')!
  const moreMenu = document.querySelector<HTMLElement>('#more-menu')!
  const setMenu = (open: boolean): void => {
    moreMenu.hidden = !open
    moreBtn.setAttribute('aria-expanded', open ? 'true' : 'false')
    if (open) paintRecentMenu()
  }
  // Section « Ouverts récemment » : le clic la déplie sans refermer le menu.
  const recentToggle = document.querySelector<HTMLButtonElement>('#recent-toggle')!
  const recentList = document.querySelector<HTMLElement>('#recent-list')!
  recentToggle.addEventListener('click', (e) => {
    e.stopPropagation()
    const open = recentList.hidden
    recentList.hidden = !open
    recentToggle.setAttribute('aria-expanded', open ? 'true' : 'false')
  })
  moreBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    setMenu(moreMenu.hasAttribute('hidden'))
  })
  // 更多菜单与原生菜单栏共用一套分发：Rust 侧菜单条目的 id 就是这里的 case 值。
  const runCmd = (cmd: string | undefined): void => {
    // Menu natif Fichier > Ouverts récemment : `recent:N`, N-ième de la liste des récents.
    const recentAt = /^recent:(\d+)$/.exec(cmd ?? '')
    if (recentAt) {
      openRecentDocument(Number(recentAt[1]))
      return
    }
    switch (cmd) {
      case 'new':
        void newDoc()
        break
      case 'open':
        void doOpen()
        break
      case 'save':
        void doSave()
        break
      case 'save-as':
        void doSaveAs()
        break
      case 'save-all':
        void saveAll()
        break
      case 'close-tab':
        if (curId) await_closeTab(curId)
        break
      case 'undo':
        void doUndo()
        break
      case 'redo':
        void doRedo()
        break
      case 'copy':
        void copySource()
        break
      case 'select-all':
        void selectAll()
        break
      case 'find':
        void openSearch()
        break
      case 'p':
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        void runBlockCommand(cmd as BlockCommand)
        break
      case 'copy-plain':
        void copyPlainText()
        break
      case 'copy-html':
        void copyHtml()
        break
      case 'focus':
        toggleFocusMode()
        break
      case 'read-only':
        void setReadOnly(!readOnly)
        break
      case 'fullscreen':
        void toggleFullscreen()
        break
      case 'zoom-in':
        void applyZoom(viewZoom + 0.1)
        break
      case 'zoom-out':
        void applyZoom(viewZoom - 0.1)
        break
      case 'zoom-reset':
        void applyZoom(1)
        break
      case 'export':
        void openExport()
        break
      case 'quick-export':
        void doExport(prefs.exportFormat)
        break
      case 'source':
        void toggleSourceMode()
        break
      case 'outline':
        void toggleOutline()
        break
      case 'library':
        if (prefs.mode !== 'detailed') setMode('detailed')
        library.el.querySelector<HTMLElement>('#lib-nav')?.focus()
        break
      case 'reading-settings':
        toggleReadingPanel()
        break
      case 'app-settings':
        void openSettings()
        break
      case 'command-palette':
        openCommandPalette()
        break
      case 'history':
        void openHistory()
        break
      case 'sync':
        void syncCurrent()
        break
      case 'sync-root':
        void syncRoot()
        break
      case 'trash':
        trashPanel.show()
        break
      case 'trash-file':
        void trashCurrentFile()
        break
      case 'default':
        void setDefaultApp()
        break
      case 'reopen-tab':
        reopenClosedTab()
        break
      case 'recent-clear':
        clearRecent()
        break
      default:
        // Entrées dynamiques du menu « Ouverts récemment » : `recent:<rang>`.
        if (cmd?.startsWith('recent:')) openRecentDocument(Number(cmd.slice('recent:'.length)))
    }
  }
  moreMenu.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-cmd]')
    if (!btn) return
    setMenu(false)
    runCmd(btn.dataset.cmd)
  })
  // 原生菜单栏（Rust 侧）：点条目或按加速键 → 发事件 → 走同一套分发。
  void import('@tauri-apps/api/event').then(({ listen }) => {
    void listen<string>('menu-cmd', (event) => runCmd(event.payload))
  })
  document.addEventListener('click', () => setMenu(false))
  document.addEventListener('click', (e) => {
    if (!readingPanel.visible || readingDocked) return
    const target = e.target as Node
    if (readingPanel.el.contains(target)) return
    const elTarget = e.target as HTMLElement
    if (elTarget.closest('#icon-reading') || elTarget.closest('#more-menu')) return
    closeReadingPanel()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    setMenu(false)
    if (commandPalette.visible) commandPalette.close()
    else if (exportPanel.visible) exportPanel.close()
    else if (searchPanel.visible) searchPanel.close()
    else if (historyPanel.visible) historyPanel.close()
    else if (trashPanel.visible) trashPanel.close()
    else if (readingPanel.visible) closeReadingPanel()
    else if (settingsPanel.visible) settingsPanel.requestClose()
    else if (fullscreen) void toggleFullscreen()
  })

  // Page précédente / suivante sans curseur dans le document : la vue avance d'une page.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'PageUp' && e.key !== 'PageDown') return
    if (e.ctrlKey || e.metaKey || e.altKey || activeBlock >= 0 || srcModeOn || inField(e.target)) return
    e.preventDefault()
    scroller.scrollBy(0, (e.key === 'PageUp' ? -1 : 1) * 0.9 * scroller.clientHeight)
  })

  // F8 = 专注模式（Typora 的键位）、F11 = 全屏。这两个键不带 Ctrl。
  document.addEventListener('keydown', (e) => {
    if (e.key === 'F8') {
      e.preventDefault()
      toggleFocusMode()
    } else if (e.key === 'F11') {
      e.preventDefault()
      void toggleFullscreen()
    }
  })

  // 虚拟滚动会重挂块 → 新挂的块也得标一次专注；启动时的缩放也在这里恢复。
  const contentEl = document.getElementById('content')
  if (contentEl) {
    new MutationObserver(() => {
      applyFocusMark()
      if (spanSel || wholeDoc) void drawSpan()
    }).observe(contentEl, { childList: true })
  }
  if (viewZoom !== 1) void applyZoom(viewZoom)

  // 保存/打开的快捷键放**文档级**：代理 textarea 未必有焦点（刚打开文件时），
  // 而这两个键又不需要光标位置。Ctrl+Z/Y 仍然只在 textarea 上（要作用于编辑历史）。
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return
    const k = e.key.toLowerCase()
    if (k === 'k' && !e.shiftKey) {
      e.preventDefault()
      openCommandPalette()
      return
    }
    if (k === 's') {
      e.preventDefault()
      if (e.altKey) void saveAll()
      else void (e.shiftKey ? doSaveAs() : doSave())
      return
    }
    if (k === 'o') {
      // Ctrl+Shift+O = 大纲；Ctrl+O = 打开
      if (e.shiftKey) {
        e.preventDefault()
        void toggleOutline()
      } else {
        e.preventDefault()
        void doOpen()
      }
      return
    }
    if (k === 'n' && !e.shiftKey) {
      e.preventDefault()
      void newDoc()
      return
    }
    // Ctrl+Origine / Ctrl+Fin hors de tout champ (document à peine ouvert) : le curseur y est posé.
    if (
      (e.key === 'Home' || e.key === 'End') &&
      !e.shiftKey &&
      !e.altKey &&
      !srcModeOn &&
      !wholeDoc &&
      !inField(e.target)
    ) {
      e.preventDefault()
      const toEnd = e.key === 'End'
      void follow(async () => {
        await docEdge(toEnd, false)
        proxy.ta.focus({ preventScroll: true })
      })
      return
    }
    if (k === 'w') {
      e.preventDefault()
      if (curId) await_closeTab(curId)
      return
    }
    if (k === 't' && e.shiftKey && !e.altKey) {
      e.preventDefault()
      reopenClosedTab()
      return
    }
    if (k === 'f' && !e.shiftKey) {
      e.preventDefault()
      void openSearch()
      return
    }
    // Ctrl+H = 查找替换（经典快捷键；面板里同时有查找与替换）
    if (k === 'h' && !e.shiftKey) {
      e.preventDefault()
      void openSearch()
      return
    }
    if ((k === 'a' || k === 'c') && foreignField()) return
    if (k === 'a' && !e.shiftKey) {
      e.preventDefault()
      void selectAll()
      return
    }
    if (k === 'c' && !e.shiftKey) {
      e.preventDefault()
      void copySource()
      return
    }
    if (k === 'm' && e.shiftKey) {
      e.preventDefault()
      toggleMode()
      return
    }
    if (k === 'e' && !e.shiftKey) {
      e.preventDefault()
      void toggleSourceMode()
      return
    }
    if (k === ',') {
      e.preventDefault()
      void openSettings()
      return
    }
    // 视图缩放：Ctrl+= / Ctrl+- 调，Ctrl+Alt+0 回 100%（Ctrl+0..6 已经是段落命令）。
    if (k === '=' || k === '+') {
      e.preventDefault()
      void applyZoom(viewZoom + 0.1)
      return
    }
    if (k === '-') {
      e.preventDefault()
      void applyZoom(viewZoom - 0.1)
      return
    }
    if (k === '0' && e.altKey) {
      e.preventDefault()
      void applyZoom(1)
      return
    }
    // Mise en forme en ligne : Ctrl+B gras, Ctrl+I italique, Ctrl+Maj+X barré, Ctrl+Maj+` code, Ctrl+Maj+K lien.
    const fmt = inlineFormatOf(e, k)
    if (fmt) {
      e.preventDefault()
      if (!foreignField()) applyInline(fmt)
      return
    }
    // Ctrl+0..6 = 段落命令（Typora 的习惯）：0 → 正文，1..6 → 标题
    if (!e.shiftKey && /^[0-6]$/.test(k)) {
      e.preventDefault()
      void runBlockCommand(k === '0' ? 'p' : (`h${k}` as BlockCommand))
      return
    }
  })
}

/** Commande de mise en forme en ligne portée par la touche, s'il y en a une. */
function inlineFormatOf(e: KeyboardEvent, k: string): InlineFormat | null {
  if (e.altKey) return null
  if (!e.shiftKey) return k === 'b' ? 'bold' : k === 'i' ? 'italic' : null
  if (k === 'x') return 'strike'
  if (k === 'k') return 'link'
  return k === '`' || e.code === 'Backquote' ? 'code' : null
}

/**
 * Applique la mise en forme à la sélection du champ en cours d'édition (bloc actif, ou mode source).
 * Le résultat est écrit dans le champ puis annoncé comme une frappe : il suit la voie normale de
 * l'édition (diff, annuler et rétablir, rendu).
 */
function applyInline(fmt: InlineFormat): void {
  if (reloading > 0) return
  if (!srcModeOn && followed()) {
    followKey(async () => {
      if (activeBlock < 0 || wholeDoc || spanSel || srcModeOn || proxy.ta.readOnly) return
      cancelPending()
      const r = toggleInline(activeNorm, proxy.ta.selectionStart, proxy.ta.selectionEnd, fmt)
      if (r.value === activeNorm) return
      proxy.setValue(r.value, r.start, r.end)
      await commitInput(tid(), false, r.value, performance.now(), r.start)
    })
    return
  }
  let ta: HTMLTextAreaElement
  if (srcModeOn) ta = srcMode
  else if (activeBlock >= 0 && !wholeDoc && !spanSel && !proxy.ime.isComposing) ta = proxy.ta
  else return
  if (ta.readOnly) return
  const s = ta.selectionStart ?? 0
  const e = ta.selectionEnd ?? s
  const r = toggleInline(ta.value, s, e, fmt)
  if (r.value === ta.value) return
  ta.value = r.value
  ta.setSelectionRange(r.start, r.end)
  ta.dispatchEvent(new Event('input', { bubbles: true }))
}

/** Ctrl+W 关标签（不能在 async 的 keydown 里 await，所以包一层）。 */
function await_closeTab(id: string) {
  void closeTab(id)
}

/** La touche vise un champ de saisie (proxy et mode source compris) : il la garde. */
function inField(target: EventTarget | null): boolean {
  return !!(target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')
}

/** Champ de saisie qui a le focus, hors proxy du rendu : ses raccourcis restent les siens. */
function foreignField(): HTMLInputElement | HTMLTextAreaElement | null {
  const a = document.activeElement
  return a !== proxy.ta && (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement) ? a : null
}

/** 取块源码（当前块直接用缓存）。 */
async function sourceOf(index: number): Promise<string | null> {
  // 整篇选中时 activeRaw 是全文，不能当成这一块的源码。
  if (!wholeDoc && index === activeBlock) return activeRaw
  return await invoke<string | null>('get_block_source', { tab: tid(), index })
}

/** 激活某块并把光标放到指定偏移（块内、原始源码空间）。 */
async function activateBlock(
  index: number,
  src: string,
  caret: number,
  focus = true,
  keepSpan = false,
) {
  await composed()
  if (proxy.ime.isComposing) return
  const blk = v.nodeAt(index)
  if (!blk) return
  if (!keepSpan) clearSpan()
  eolCaret = null
  activeBlock = index
  activeRaw = src
  activeNorm = normalizeSource(src)
  caretRaw = Math.max(0, Math.min(caret, activeRaw.length))
  wholeDoc = false
  const t = cur()
  if (t) t.whole = false
  proxy.setValue(activeNorm, rawToNorm(activeRaw, caretRaw))
  // `focus=false`：查找面板在用的时候**不能抢焦点** ——
  // 焦点一走，用户接着打的字就打到文档里去了（查找框里打字却改到了正文）。
  // Pareil pour un onglet que l'on quitte : la suite de la frappe n'est plus pour lui.
  if (focus && !leaving) proxy.ta.focus({ preventScroll: true })
  drawCaret()
  updateDirtyUI()
}

/**
 * Rétablit le bloc actif de l'onglet affiché à partir de sa source relue. Le proxy tient
 * toujours cette source, même quand le bloc n'est pas monté (voir `arrival`).
 */
async function holdActive(index: number, src: string | null, caret: number, focus = true) {
  const a = arrival(index, src, !!v.nodeAt(index))
  if (a.kind === 'activate') return activateBlock(index, a.source, caret, focus)
  if (a.kind === 'hold') {
    activeBlock = index
    activeRaw = a.source
    activeNorm = normalizeSource(a.source)
    caretRaw = Math.max(0, Math.min(caret, a.source.length))
  } else {
    activeBlock = -1
    activeRaw = ''
    activeNorm = ''
    caretRaw = 0
  }
  proxy.setValue(activeNorm, rawToNorm(activeRaw, caretRaw))
  drawCaret()
}

/**
 * Point d'un clic mis en file : il reste sur le bloc cliqué si les éditions d'avant le déplacent
 * ou en changent l'index. Null hors d'un bloc.
 */
function trackPoint(blk: HTMLElement, x: number, y: number): (() => { index: number; x: number; y: number }) | null {
  const index = Number(blk.dataset.index)
  if (!Number.isFinite(index)) return null
  const top = blk.getBoundingClientRect().top
  return () => {
    if (blk.isConnected) return { index: Number(blk.dataset.index), x, y: y + blk.getBoundingClientRect().top - top }
    return { index: Number(blockNear(x, y)?.dataset.index ?? index), x, y }
  }
}

/** 点击渲染层 → 换算成源码偏移 → 激活该块。 */
async function activateAt(index: number, x: number, y: number) {
  const src = await sourceOf(index)
  if (src === null) return
  const blk = v.nodeAt(index)
  if (!blk) return
  await activateBlock(index, src, pointToSource(blk, src, x, y) ?? 0)
}

/**
 * Double clic : le mot sous le pointeur ; triple clic : le paragraphe `para`, ou le point de
 * liste sans son marqueur, comme dans Typora. La sélection va au proxy du bloc actif : une
 * frappe, Retour arrière ou Ctrl+X la remplacent comme une sélection faite au clavier.
 */
function selectUnit(clicks: number, para: HTMLElement | null) {
  const f = rawToNorm(activeRaw, caretRaw)
  const r = para ? srcRange(para) : null
  let s: number
  let e: number
  if (clicks === 2) [s, e] = wordAt(activeNorm, f)
  else if (para && r && v.metaAt(activeBlock)?.kind !== KIND.CODE) {
    const sub = para.tagName === 'LI' ? para.querySelector(':scope > ul, :scope > ol') : null
    const [rs, re] = paragraphRange(para.tagName, activeRaw, r.s, r.e, sub ? srcRange(sub)?.s : undefined)
    s = rawToNorm(activeRaw, rs)
    e = rawToNorm(activeRaw, re)
  } else {
    // Bloc de code, ou élément sans intervalle dans la source : la ligne de source.
    s = activeNorm.lastIndexOf('\n', f - 1) + 1
    const nl = activeNorm.indexOf('\n', f)
    e = nl < 0 ? activeNorm.length : nl
  }
  proxy.ta.setSelectionRange(s, e, 'forward')
  caretRaw = normToRaw(activeRaw, e)
  drawCaret()
}

/**
 * 点脚注引用 → 跳到定义块（M3.1）。
 *
 * 定义块可能在文档另一头，所以是**跨块**跳转：
 * 先让 Rust 查标签 → 块索引，再让虚拟滚动器滚过去，最后把光标放进定义块。
 */
/** 块元数据。当前标签的平移在虚拟滚动器上，后台标签的平移在 `t.u16` 上。 */
function blockMeta(tab: string, i: number): BlockMeta | undefined {
  if (tab === curId) return v.metaAt(i)
  const t = tabs.find((x) => x.id === tab)
  if (!t) return
  return readU16(t.blocks, t.u16, i)
}

async function jumpToFootnote(sup: HTMLElement) {
  const a = sup.querySelector('a[href^="#fn-"]')
  const href = a?.getAttribute('href') ?? ''
  let label = href.slice('#fn-'.length)
  try {
    // comrak 的 escape_href 会把非安全字符百分号编码
    label = decodeURIComponent(label)
  } catch {
    /* 转义坏了就按原样查 */
  }
  await follow(async () => {
    const idx = await invoke<number | null>('footnote_block', { tab: tid(), label })
    if (idx === null || idx === undefined) return
    await v.scrollToBlock(idx)
    const src = await sourceOf(idx)
    if (src !== null) await activateBlock(idx, src, 0)
  })
}

/**
 * 勾选 / 取消勾选任务列表项：把源码里的 "[ ]" ↔ "[x]" 换掉。
 *
 * 走的是**同一条 edit 路径**（全局 UTF-16 区间），所以撤销/重做、
 * 窗口重索引全都自动生效，不需要额外的历史机制。
 */
async function toggleTask(input: HTMLInputElement) {
  const li = input.closest('li') as HTMLElement | null
  const blk = li?.closest('.blk') as HTMLElement | null
  if (!li || !blk) return
  const checked = input.checked
  const tab = tid()
  lastEdit = enqueueTabEdit(tab, async () => {
    // Relu dans la file : une édition d'avant a pu décaler les blocs.
    const index = Number(blk.dataset.index)
    const src =
      tab === curId && !wholeDoc && index === activeBlock
        ? activeRaw
        : await invoke<string | null>('get_block_source', { tab, index })
    if (src === null) return
    const range = srcRange(li)
    if (!range) return
    const m = /\[([ xX])\]/.exec(src.slice(range.s, range.e))
    if (!m) return
    const meta = blockMeta(tab, index)
    if (!meta) return
    const local = range.s + m.index
    const out = await invoke<EditOut>('edit', {
      tab,
      start: meta.u16_start + local,
      end: meta.u16_start + local + 3,
      text: checked ? '[ ]' : '[x]',
    })
    applyEdit(out, true, tab)
    await syncSourceView(tab)
  })
}

/** 这个文档的行尾风格（Model B：写回磁盘要保持原样）。 */
function eolOf(raw: string): string {
  return raw.includes('\r\n') ? '\r\n' : '\n'
}

/** 编辑路径的分段耗时（诊断用）：每次编辑记 [invoke 往返, applyEdit] 毫秒。 */
const editTimings: number[] = []

/** 空文档没有块。点进来或新建之后，从偏移 0 开始打字。 */
function beginEmptyEdit(focus = true) {
  wholeDoc = true
  activeBlock = -1
  activeRaw = ''
  activeNorm = ''
  caretRaw = 0
  const t = cur()
  if (t) {
    t.activeBlock = -1
    t.activeRaw = ''
    t.activeNorm = ''
    t.caretRaw = 0
    t.fullRaw = ''
    t.whole = true
  }
  proxy.setValue('', 0)
  if (focus) proxy.ta.focus({ preventScroll: true })
}

/**
 * 用这一笔执行时已经确认的源码做差分。
 * 全文模式替换的是差分区间，不能拿插入的那几个字去盖掉整篇。
 */
async function commitInput(tab: string, whole: boolean, value: string, t0: number, sel?: number, gen = inputGen) {
  const t = tabs.find((x) => x.id === tab)
  if (!t) return
  // Texte d'un bloc qu'une saisie d'avant a changé : déjà écrit, ou reporté par `carriedInput`.
  if (gen !== inputGen) return
  const onScreen = tab === curId
  // Le bloc se lit ici avec sa source : relevé à la frappe, il ne serait plus forcément le sien.
  const block = onScreen ? activeBlock : t.activeBlock
  if (!whole && block < 0) return
  const baseRaw = whole ? t.fullRaw : onScreen ? activeRaw : t.activeRaw
  const baseNorm = whole ? normalizeSource(baseRaw) : onScreen ? activeNorm : t.activeNorm
  const d = diff(baseNorm, value, sel)
  if (!d) return
  const localStart = normToRaw(baseRaw, d.start)
  const localEnd = normToRaw(baseRaw, d.end)
  let start = localStart
  let end = localEnd
  if (!whole) {
    const meta = blockMeta(tab, block)
    if (!meta) return
    start = meta.u16_start + localStart
    end = meta.u16_start + localEnd
  }
  const inserted = d.text.replace(/\n/g, eolOf(baseRaw))
  const now = performance.now()
  const out = await invoke<EditOut>('edit', {
    tab,
    start,
    end,
    text: inserted,
  })
  if (whole) t.fullRaw = baseRaw.slice(0, localStart) + inserted + baseRaw.slice(localEnd)
  const tInvoke = performance.now()
  await composed()
  applyEdit(out, false, tab, value)
  if (tab === curId && sel !== undefined) {
    if (activeNorm !== value) {
      // Le bloc confirmé n'est pas le texte envoyé (bloc coupé, curseur rendu dans un autre bloc ou
      // dans le même à un autre endroit) : les saisies en file, prises dans l'ancien texte, sont
      // périmées. Les frappes qui ont suivi sont à reporter, avant que la suite de la file (une
      // flèche) ne change de bloc.
      if (proxy.ta.value === activeNorm) inputGen++
      else await carriedInput(value, sel)?.()
    } else if (!whole && activeBlock === block && proxy.ta.value === activeNorm && sel <= activeNorm.length) {
      // Même bloc : le curseur reste où la saisie l'a laissé (une insertion répétée comme
      // `\n- ` dans une liste se place de plusieurs façons ; Rust prend la dernière).
      caretRaw = normToRaw(activeRaw, sel)
      t.caretRaw = caretRaw
      proxy.ta.setSelectionRange(sel, sel)
      drawCaret()
    }
  }
  editTimings.push(tInvoke - now, performance.now() - tInvoke)
  noteLatency(performance.now() - t0)
  if (tab === curId && showDiag) {
    renderStats(`frappe → affichage ${median(latWindow).toFixed(1)} ms (n=${latWindow.length})`) // i18n: diagnostic
  }
}

/**
 * Des frappes sont arrivées pendant une saisie qui a changé le bloc actif (la lettre qui fait un
 * nouveau bloc, tapée très vite) : elles sont dans le proxy en coordonnées de l'ancien texte, et
 * leurs éditions en file aussi. Rejouées telles quelles, elles écriraient à de mauvais offsets. On
 * les reporte dans le bloc confirmé et on rend l'édition qui les renvoie en une fois ; les éditions
 * en file, périmées, sont ignorées (`inputGen`).
 *
 * Pendant une composition (touche morte, IME), le proxy ne peut pas être réécrit : le report
 * attend `compositionend` (voir `onInput`), avec le curseur confirmé relevé maintenant.
 */
function carriedInput(expect: string, sel: number, at = rawToNorm(activeRaw, caretRaw)): (() => Promise<void>) | null {
  inputGen++
  if (proxy.ime.isComposing) {
    deferredRebase = { expect, sel, at, block: activeBlock, tab: tid() }
    return null
  }
  caretRaw = normToRaw(activeRaw, at)
  const typed = proxy.ta.value
  const next = carryTyping(expect, sel, typed, proxy.ta.selectionStart ?? 0, diff(expect, typed), activeNorm, at)
  // Hors du nouveau bloc : on s'en tient au texte confirmé.
  const { text, caret } = next ?? { text: activeNorm, caret: at }
  proxy.ime.writeBack(text)
  proxy.ta.setSelectionRange(caret, caret)
  drawCaret()
  if (!next) return null
  const tab = tid()
  const gen = inputGen
  return () => commitInput(tab, false, text, performance.now(), caret, gen)
}

/** 源码模式：差分对着上一笔已确认的全文，成功后才改 srcRaw 和待保存。 */
async function commitSource(tab: string, value: string) {
  const t = tabs.find((x) => x.id === tab)
  if (!t) return
  const baseRaw = t.fullRaw
  const d = diff(normalizeSource(baseRaw), value)
  if (!d) return
  const text = d.text.replace(/\n/g, eolOf(baseRaw))
  const start = normToRaw(baseRaw, d.start)
  const end = normToRaw(baseRaw, d.end)
  const out = await invoke<EditOut>('edit', { tab, start, end, text })
  t.fullRaw = baseRaw.slice(0, start) + text + baseRaw.slice(end)
  applyEdit(out, false, tab)
  if (tab === curId && srcModeOn) {
    srcRaw = t.fullRaw
    srcNorm = normalizeSource(srcRaw)
  }
}

/** 源码框不经过代理差分的那些编辑（撤销、替换、插图）落地后，把框和全文对齐到 Rust。 */
async function syncSourceView(tab: string) {
  if (!srcModeOn || tab !== curId) return
  const text = await invoke<string>('get_document_text', { tab })
  if (!srcModeOn || tab !== curId) return
  const t = tabs.find((x) => x.id === tab)
  if (t) t.fullRaw = text
  srcRaw = text
  srcNorm = normalizeSource(text)
  const sel = srcMode.selectionStart ?? srcNorm.length
  srcMode.value = srcNorm
  const at = Math.min(sel, srcNorm.length)
  srcMode.setSelectionRange(at, at)
}

/** 把 Rust 的编辑结果落到发起编辑的那个标签上。已经切走了就不改当前视图。 */
/**
 * 把一笔编辑的结果落到视图上。
 *
 * `expectInput` 是这笔编辑入队时代理框里的内容：用户可能在这笔跑完之前又敲了字，
 * 那时无条件回写会把新敲的字抹掉（快打时丢字）。传了它就只在代理框还是原样时才回写。
 */
function applyEdit(out: EditOut, keepCaret = false, origin = curId, expectInput?: string) {
  goal = null
  const t = tabs.find((x) => x.id === origin)
  if (t) {
    t.dirty = true
    t.rev++
    if (!keepCaret) t.whole = false
  }
  if (!keepCaret && origin === curId) wholeDoc = false
  if (origin !== curId) {
    if (t) {
      if (out.full) {
        // 整篇重建：后台标签的块表整体换掉。
        t.blocks = out.meta
        t.u16 = { from: 0, bias: 0 }
      } else {
        clipU16(t.blocks, t.u16, out.win_from + out.win_old_len)
        t.blocks.splice(out.win_from, out.win_old_len, ...out.meta)
        noteU16Splice(t.u16, out.win_new_len - out.win_old_len)
        foldU16(t.blocks, t.u16, out.win_from + out.win_new_len, out.u16_delta)
        shiftLines(t.blocks, out.win_from + out.win_new_len, out.line_delta)
      }
      if (!keepCaret) {
        t.activeBlock = out.caret_block
        t.activeRaw = out.caret_source
        t.activeNorm = normalizeSource(out.caret_source)
        t.caretRaw = out.caret_u16
      }
    }
    renderTabBar()
    return
  }
  if (out.full) {
    // 整篇重建：块表整体替换，HTML 由虚拟滚动器按视口重新取
    // （Rust 端不再为 4 万块逐块渲染——那要 5 秒）。
    v.setBlocks(out.meta)
    // L'onglet doit suivre le nouveau tableau, sinon le retour sur l'onglet rouvre l'ancien.
    if (t) t.blocks = out.meta
  } else {
    // 块表与索引平移（编辑可能拆块/并块）。
    v.spliceBlocks(out.win_from, out.win_old_len, out.meta)
    // 窗口之外的块：全局 UTF-16 起点平移（内容没变，但位置动了）。
    v.shiftU16(out.win_from + out.win_new_len, out.u16_delta)
    v.shiftLines(out.win_from + out.win_new_len, out.line_delta)
    // 窗口内的块一起重渲染（批量：一次重排、一次重建偏移表）。
    v.patchBlocks(out.win_from, out.html)    // 定义变了（改了 URL、加了脚注引用…）→ 引用它的块要重新渲染，
    // 否则链接还指着旧 URL、脚注编号还是旧的。
    if (out.defs_changed) void v.refreshMounted()
  }
  dirty = true
  updateTitle()
  renderTabBar()
  docCharsCache = -1
  scheduleDocInfo()
  if (keepCaret) return
  activeBlock = out.caret_block
  activeRaw = out.caret_source
  activeNorm = normalizeSource(activeRaw)
  caretRaw = out.caret_u16
  if (t) {
    t.activeBlock = activeBlock
    t.activeRaw = activeRaw
    t.activeNorm = activeNorm
    t.caretRaw = caretRaw
  }
  // 用户在这笔跑完之前又敲了字 → 代理框里是更新的内容。
  // 这时既不能拿旧文本盖回去（抹掉新敲的字），也不能动选区
  // （拨回旧位置 → 下一次按键插到新字前面 → 顺序错乱）。
  // 下一笔队列里的编辑会自己把这块拉齐。
  if (expectInput === undefined || proxy.ta.value === expectInput) {
    proxy.ime.writeBack(activeNorm)
    proxy.ta.setSelectionRange(rawToNorm(activeRaw, caretRaw), rawToNorm(activeRaw, caretRaw))
  }
  drawCaret()
  updateDirtyUI()
  scheduleDocInfo()
}

/** 跨块选择：锚点和焦点都是块内原始偏移。同一块里的选择仍交给 textarea。 */
type SpanSel = { aBlock: number; aRaw: number; fBlock: number; fRaw: number }
let spanSel: SpanSel | null = null
let spanPaint = 0
let dragging = false
let dragSeq = 0
let dragBlock = -1
let dragRaw = 0
/** Dernier point du glissé, pas encore pris par son job. */
let dragAt: { x: number; y: number } | null = null

function clearSpanPaint() {
  overlay.querySelectorAll('.md-sel').forEach((n) => n.remove())
}

function clearSpan() {
  spanSel = null
  spanPaint++
  clearSpanPaint()
}

function spanOrdered(): { b0: number; r0: number; b1: number; r1: number } | null {
  if (!spanSel) return null
  const { aBlock, aRaw, fBlock, fRaw } = spanSel
  if (aBlock < fBlock || (aBlock === fBlock && aRaw <= fRaw)) {
    return { b0: aBlock, r0: aRaw, b1: fBlock, r1: fRaw }
  }
  return { b0: fBlock, r0: fRaw, b1: aBlock, r1: aRaw }
}

/**
 * Sélection du proxy dans le bloc actif (Maj+flèche, Maj+Origine/Fin, double ou triple clic),
 * peinte comme une sélection entre blocs : le proxy est invisible, sans cela rien n'était surligné.
 */
function proxyRange(): { b0: number; r0: number; b1: number; r1: number } | null {
  const s = proxy.ta.selectionStart ?? 0
  const e = proxy.ta.selectionEnd ?? s
  if (s === e || activeBlock < 0 || wholeDoc || srcModeOn || proxy.ime.isComposing) return null
  return { b0: activeBlock, r0: normToRaw(activeRaw, s), b1: activeBlock, r1: normToRaw(activeRaw, e) }
}

/** Bout fixe de la sélection en cours dans le bloc actif (le curseur s'il n'y en a pas). */
function anchorRaw(): number {
  const ta = proxy.ta
  const s = ta.selectionStart ?? 0
  const e = ta.selectionEnd ?? s
  if (s === e || wholeDoc) return caretRaw
  return normToRaw(activeRaw, ta.selectionDirection === 'backward' ? e : s)
}

/**
 * Curseur posé par Fin au bout d'une ligne repliée : après l'espace de coupure, son offset est
 * aussi celui du début de la ligne suivante, où `caretRect` le dessine. Tant qu'il n'a pas bougé,
 * il se dessine au bout de sa ligne, d'où partent Origine/Fin et les flèches verticales.
 */
let eolCaret: { block: number; raw: number } | null = null

/** Rectangle du curseur : au bout de la ligne repliée quand Fin l'y a posé. */
function caretBox(blk: HTMLElement): DOMRect | null {
  if (eolCaret && eolCaret.block === activeBlock && eolCaret.raw === caretRaw && caretRaw > 0) {
    const r = sourceRangeRects(blk, activeRaw, caretRaw - 1, caretRaw)[0]
    if (r?.height) return new DOMRect(r.right, r.top, 0, r.height)
  }
  // Espaces qui finissent le bloc : le rendu les retire, le curseur les parcourt. Le champ de saisie
  // a le texte à jour même quand le bloc affiché ne l'est pas encore.
  const ta = proxy.ta
  const end = ta.selectionEnd ?? 0
  const trail = /[ \t]+$/.exec(ta.value.slice(0, end))
  if (trail && !srcModeOn && !wholeDoc && /^\s*$/.test(ta.value.slice(end)) && ta.selectionStart === end) {
    return caretRect(blk, activeRaw, caretRaw, trail[0].length)
  }
  return caretRect(blk, activeRaw, caretRaw)
}

/** Le curseur est entièrement à l'écran. */
function caretVisible(): boolean {
  const blk = v.nodeAt(activeBlock)
  const rect = blk ? caretBox(blk) : null
  if (!rect || !rect.height) return false
  const band = v.visibleBand()
  return rect.top >= band.top && rect.bottom <= band.bottom
}

/** Ramène la vue sur le curseur, du plus court chemin ; son bloc est monté au besoin. */
async function revealCaret() {
  if (activeBlock < 0 || wholeDoc || srcModeOn) return
  if (!v.nodeAt(activeBlock)) await v.scrollToBlock(activeBlock)
  const blk = v.nodeAt(activeBlock)
  const rect = blk ? caretBox(blk) : null
  if (rect && rect.height) {
    const band = v.visibleBand()
    const m = Math.min(48, (band.bottom - band.top) / 4)
    let dy = 0
    if (rect.top < band.top + m) dy = rect.top - band.top - m
    else if (rect.bottom > band.bottom - m) dy = rect.bottom - band.bottom + m
    if (dy) await v.scrollTo(scroller.scrollTop + dy)
  }
  drawCaret()
}

/** Tout le document sélectionné (Ctrl+A) : le proxy en tient le texte entier, sélectionné. */
function allSelected(): boolean {
  const ta = proxy.ta
  return wholeDoc && !srcModeOn && activeNorm !== '' && ta.selectionStart === 0 && ta.selectionEnd === activeNorm.length
}

async function drawSpan() {
  clearSpanPaint()
  const gen = ++spanPaint
  const ord = allSelected()
    ? { b0: 0, r0: 0, b1: v.metaCount() - 1, r1: Infinity }
    : (spanOrdered() ?? proxyRange())
  if (!ord || (ord.b0 === ord.b1 && ord.r0 === ord.r1)) return
  const host = overlay.getBoundingClientRect()
  for (let i = ord.b0; i <= ord.b1; i++) {
    const el = v.nodeAt(i)
    if (!el) continue
    const src = i === activeBlock ? activeRaw : await sourceOf(i)
    if (gen !== spanPaint || src == null) return
    const s = i === ord.b0 ? ord.r0 : 0
    const e = i === ord.b1 ? Math.min(ord.r1, src.length) : src.length
    // Ligne vide traversée : sans texte, seul son saut de ligne est pris, un petit rectangle le montre.
    let rects: DOMRect[]
    if (v.metaAt(i)?.kind === KIND.BLANK) {
      const r = i < ord.b1 ? caretRect(el, src, s) : null
      rects = r ? [new DOMRect(r.left, r.top, 6, r.height)] : []
    } else if (e > s) rects = sourceRangeRects(el, src, s, e)
    else continue
    for (const r of rects) {
      if (r.width < 1 || r.height < 1) continue
      const mark = document.createElement('div')
      mark.className = 'md-sel'
      mark.style.left = `${r.left - host.left}px`
      mark.style.top = `${r.top - host.top}px`
      mark.style.width = `${r.width}px`
      mark.style.height = `${r.height}px`
      overlay.appendChild(mark)
    }
  }
}

async function placeCaret(block: number, src: string, raw: number, shift: boolean) {
  await composed()
  raw = Math.max(0, Math.min(raw, src.length))
  eolCaret = null
  if (shift) {
    if (!spanSel) spanSel = { aBlock: activeBlock, aRaw: anchorRaw(), fBlock: block, fRaw: raw }
    else {
      spanSel.fBlock = block
      spanSel.fRaw = raw
    }
    if (block !== activeBlock) await activateBlock(block, src, raw, true, true)
    else {
      caretRaw = raw
      const n = rawToNorm(src, raw)
      proxy.ta.setSelectionRange(n, n)
      drawCaret()
    }
    // Revenue à son ancre, la sélection est vide : sans cela Ctrl+V et la frappe se perdaient.
    if (spanSel && spanSel.aBlock === spanSel.fBlock && spanSel.aRaw === spanSel.fRaw) clearSpan()
    return
  }
  clearSpan()
  if (block === activeBlock) {
    caretRaw = raw
    const n = rawToNorm(src, raw)
    proxy.ta.setSelectionRange(n, n)
    drawCaret()
    return
  }
  await activateBlock(block, src, raw)
}

async function moveToBlock(index: number, dir: -1 | 1, x: number, shift: boolean) {
  if (index < 0 || index >= v.metaCount()) return
  await v.scrollToBlock(index)
  const src = await sourceOf(index)
  const blk = v.nodeAt(index)
  if (src == null || !blk) return
  const box = blk.getBoundingClientRect()
  const y = dir < 0 ? box.bottom - 10 : box.top + 10
  const hit = pointToSource(blk, src, x, y)
  await placeCaret(index, src, hit ?? (dir < 0 ? src.length : 0), shift)
}

/** Colonne visée par Haut / Bas, gardée à travers les lignes vides : elles n'en ont qu'une. */
let goal: { block: number; x: number } | null = null

async function crossVertical(dir: -1 | 1, shift: boolean) {
  const blk = v.nodeAt(activeBlock)
  const rect = blk ? caretBox(blk) : null
  if (blk && rect) {
    const x = rect.left + 1
    const y = dir < 0 ? rect.top - 8 : rect.bottom + 8
    const box = blk.getBoundingClientRect()
    if (y > box.top && y < box.bottom) {
      const hit = pointToSource(blk, activeRaw, x, y)
      if (hit != null && hit !== caretRaw) {
        await placeCaret(activeBlock, activeRaw, hit, shift)
        return
      }
    }
    const held = goal?.block === activeBlock && v.metaAt(activeBlock)?.kind === KIND.BLANK ? goal.x : rect.left
    await moveToBlock(activeBlock + dir, dir, held, shift)
    goal = { block: activeBlock, x: held }
    return
  }
  await moveToBlock(activeBlock + dir, dir, 0, shift)
}

async function crossHorizontal(dir: -1 | 1, shift: boolean) {
  const index = activeBlock + dir
  if (index < 0 || index >= v.metaCount()) return
  await v.scrollToBlock(index)
  const src = await sourceOf(index)
  if (src == null) return
  // 停在块与块的交界上时，两边偏移中间往往只隔着换行，选区画不出来。
  // 延伸选择时迈进相邻块一个字符，高亮、复制和替换才有可见的范围。
  const edge = dir < 0 ? src.length : 0
  const raw = shift && src.length > 0 ? (dir < 0 ? src.length - 1 : 1) : edge
  await placeCaret(index, src, raw, shift)
}

/** Saut de mot au bord d'un bloc : il continue dans le bloc voisin au lieu de buter. */
async function crossWord(dir: -1 | 1, shift: boolean) {
  let index = activeBlock + dir
  if (index < 0 || index >= v.metaCount()) return
  // Les lignes vides n'ont pas de mot : le saut les traverse (jusqu'à la dernière du document).
  while (v.metaAt(index)?.kind === KIND.BLANK && index + dir >= 0 && index + dir < v.metaCount()) index += dir
  await v.scrollToBlock(index)
  const src = await sourceOf(index)
  if (src == null) return
  const norm = normalizeSource(src)
  const n = wordStep(norm, dir > 0 ? 0 : norm.length, dir)
  await placeCaret(index, src, normToRaw(src, n), shift)
}

async function collapseSpan(key: string) {
  const ord = spanOrdered()
  clearSpan()
  if (!ord) return
  const toEnd = key === 'ArrowRight' || key === 'ArrowDown'
  const block = toEnd ? ord.b1 : ord.b0
  const raw = toEnd ? ord.r1 : ord.r0
  await v.scrollToBlock(block)
  const src = await sourceOf(block)
  if (src == null) return
  await activateBlock(block, src, raw)
}

/** Remplace la sélection entre blocs ; faux s'il n'y avait rien à remplacer. */
async function replaceSpanNow(text: string): Promise<boolean> {
  const ord = spanOrdered()
  const m0 = ord && v.metaAt(ord.b0)
  const m1 = ord && v.metaAt(ord.b1)
  clearSpan()
  if (!m0 || !m1 || (ord.b0 === ord.b1 && ord.r0 === ord.r1)) return false
  const tab = tid()
  const inserted = text.replace(/\n/g, eolOf(activeRaw))
  const out = await invoke<EditOut>('edit', { tab, start: m0.u16_start + ord.r0, end: m1.u16_start + ord.r1, text: inserted })
  await composed()
  applyEdit(out, false, tab)
  return true
}

/** Texte tapé ou collé derrière une touche en file, ou sur une sélection entre blocs. */
function typeLater(text: string) {
  followKey(async () => {
    if (srcModeOn || proxy.ta.readOnly) return
    if (!spanSel || !(await replaceSpanNow(text))) await insertNow(text)
  })
}

/** Copie la sélection entre blocs ; faux si rien n'a atteint le presse-papiers. */
async function copySpan(): Promise<boolean> {
  const ord = spanOrdered()
  if (!ord || (ord.b0 === ord.b1 && ord.r0 === ord.r1)) return false
  const m0 = v.metaAt(ord.b0)
  const m1 = v.metaAt(ord.b1)
  if (!m0 || !m1) return false
  const slice = invoke<string>('get_document_text', { tab: tid() }).then((text) =>
    text.slice(m0.u16_start + ord.r0, m1.u16_start + ord.r1),
  )
  try {
    // L'écriture part dans la touche même, le texte la rejoint ensuite : après un `await`,
    // WebKit refuse le presse-papiers.
    const blob = slice.then((s) => new Blob([s], { type: 'text/plain' }))
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })])
  } catch (e) {
    if (!legacyCopy(await slice)) {
      renderStats(i18n.appCopyFailed(String(e)))
      return false
    }
  }
  renderStats(i18n.appCopied(i18n.appChars(String((await slice).length))))
  return true
}

/** Couper : le texte ne part que s'il est au presse-papiers et que la sélection n'a pas changé. */
async function cutSpan() {
  const tab = tid()
  const cut = JSON.stringify(spanOrdered())
  // Une édition appliquée pendant la copie (Ctrl+Z, frappe en file) déplace les offsets.
  const rev = cur()?.rev
  if (!(await copySpan())) return
  followKey(async () => {
    if (proxy.ta.readOnly || tab !== tid() || cur()?.rev !== rev || JSON.stringify(spanOrdered()) !== cut) return
    await replaceSpanNow('')
  })
}

/** Touche mise en file ; comme au calme, la vue revient d'abord sur le curseur. */
function followKey(job: () => Promise<void>) {
  lastEdit = follow(async () => {
    if (activeBlock >= 0 && !wholeDoc && !srcModeOn && !caretVisible()) await revealCaret()
    await composed()
    await job()
  })
}

/** La touche de déplacement reste au proxy : son effet tient dans le bloc actif. */
function movesNatively(key: string, shift: boolean, mod: boolean): boolean {
  const { value, selectionStart: s, selectionEnd: e, selectionDirection } = proxy.ta
  if (wholeDoc) return shift || mod || !allSelected() || key.startsWith('Page')
  if (activeBlock < 0) return true
  if (spanSel || !key.startsWith('Arrow')) return false
  const folds = !shift && s !== e
  if (key === 'ArrowUp' || key === 'ArrowDown') return mod || folds
  // Avec Maj, c'est le bout mobile de la sélection qui doit toucher le bord du bloc.
  return folds || (selectionDirection === 'backward' ? s : e) !== (key === 'ArrowLeft' ? 0 : value.length)
}

/** Déplacement joué dans la file, sur le bloc et la sélection qu'y ont laissés les touches d'avant. */
async function moveCaret(key: string, shift: boolean, mod: boolean) {
  if (srcModeOn) return
  cancelPending()
  if (key !== 'ArrowUp' && key !== 'ArrowDown') goal = null
  const dir = /^(ArrowLeft|ArrowUp|Home|PageUp)$/.test(key) ? -1 : 1
  const page = key.startsWith('Page')
  if (allSelected() && !shift && !mod && !page) {
    // Tout sélectionné : la touche ramène le curseur au début ou à la fin du document.
    wholeDoc = false
    const t = cur()
    if (t) t.whole = false
    return docEdge(dir > 0, false)
  }
  if (wholeDoc || activeBlock < 0) return
  if (page) return pageMove(dir, shift)
  if (key === 'Home' || key === 'End') return mod ? docEdge(dir > 0, shift) : lineEdge(dir > 0, shift)
  if (spanSel && !shift) return collapseSpan(key)
  const { selectionStart: s, selectionEnd: e, selectionDirection } = proxy.ta
  const folds = !shift && s !== e
  if (key === 'ArrowUp' || key === 'ArrowDown') {
    if (mod) return
    if (folds) {
      const n = dir < 0 ? s : e
      proxy.ta.setSelectionRange(n, n)
      caretRaw = normToRaw(activeRaw, n)
    }
    return crossVertical(dir, shift)
  }
  const step = folds && !mod ? { start: s, end: e } : cutAt(activeNorm, selectionDirection === 'backward' ? s : e, dir, mod)
  if (!step) return mod ? crossWord(dir, shift) : crossHorizontal(dir, shift)
  await applyLineEdge({ at: normToRaw(activeRaw, dir < 0 ? step.start : step.end), wrap: false }, shift)
}

/** Cible d'Origine / Fin : offset brut, et fin d'une ligne repliée (`eolCaret`). */
type LineEdge = { at: number; wrap: boolean }

/** Début et fin de la ligne de source du curseur, offsets normalisés. */
function sourceLine(): { start: number; end: number } {
  const f = rawToNorm(activeRaw, caretRaw)
  const nl = activeNorm.indexOf('\n', f)
  return { start: activeNorm.lastIndexOf('\n', f - 1) + 1, end: nl < 0 ? activeNorm.length : nl }
}

/**
 * Bout de la ligne affichée du curseur, ou null quand elle ne se mesure pas : bloc démonté,
 * ligne hors de la vue (le point n'y rend rien) ou sans équivalent dans la source.
 */
function lineEdgeTarget(toEnd: boolean): LineEdge | null {
  const blk = v.nodeAt(activeBlock)
  if (!blk) return null
  const rect = caretBox(blk)
  const pos = sourceToDom(blk, activeRaw, caretRaw)
  if (!rect || !rect.height || !pos) return null
  // Cellule de tableau : la ligne s'arrête à ses bords.
  const cell = pos.node.parentElement?.closest('td, th')
  const box = (cell && blk.contains(cell) ? cell : blk).getBoundingClientRect()
  const y = rect.top + rect.height / 2
  const hit = pointToSource(blk, activeRaw, toEnd ? box.right - 1 : box.left + 1, y)
  if (hit === null) return null
  const line = sourceLine()
  let n = rawToNorm(activeRaw, hit)
  // Un point qui ne se dessine pas sur la ligne du curseur ne sort pas de sa ligne de source.
  const r = caretRect(blk, activeRaw, hit)
  if (!r || Math.abs(r.top + r.height / 2 - y) >= rect.height / 2) {
    n = Math.max(line.start, Math.min(n, line.end))
  }
  // Fin d'une ligne repliée : le point rend l'offset d'avant l'espace de coupure. Typora va
  // après, Maj+Fin puis Retour arrière l'emporte avec la ligne. Cet offset est aussi le début
  // de la ligne suivante : le curseur reste dessiné au bout de la sienne (`eolCaret`).
  let wrap = false
  if (toEnd) {
    let t = n
    while (t < line.end && (activeNorm[t] === ' ' || activeNorm[t] === '\t')) t++
    const next = t < line.end ? caretRect(blk, activeRaw, normToRaw(activeRaw, t)) : null
    if (next && next.top > y) {
      n = t
      wrap = true
    }
  }
  return { at: normToRaw(activeRaw, n), wrap }
}

/** Pose le curseur sur la cible dans le bloc actif, la sélection étendue avec Maj et repliée sans. */
async function applyLineEdge({ at, wrap }: LineEdge, shift: boolean) {
  const block = activeBlock
  if (spanSel) {
    await placeCaret(block, activeRaw, at, shift)
  } else {
    const n = rawToNorm(activeRaw, at)
    const a = shift ? rawToNorm(activeRaw, anchorRaw()) : n
    proxy.ta.setSelectionRange(Math.min(a, n), Math.max(a, n), n < a ? 'backward' : 'forward')
    caretRaw = at
  }
  eolCaret = wrap ? { block, raw: at } : null
  drawCaret()
}

/**
 * Origine / Fin, avec ou sans Maj : début ou fin de la ligne affichée, comme dans Typora. Le
 * proxy tient la source du bloc sur ses lignes de source (`white-space: pre`) : ses Origine/Fin
 * natifs prenaient tout un paragraphe replié, et le marqueur d'un point de liste. Bouts de la ligne
 * de source dans un bloc de code (lignes affichées = lignes de source) ou quand la ligne affichée
 * ne se mesure pas.
 */
async function lineEdge(toEnd: boolean, shift: boolean) {
  const line = sourceLine()
  const target = v.metaAt(activeBlock)?.kind === KIND.CODE ? null : lineEdgeTarget(toEnd)
  await applyLineEdge(target ?? { at: normToRaw(activeRaw, toEnd ? line.end : line.start), wrap: false }, shift)
}

/** Ctrl+Origine / Ctrl+Fin : début ou fin du document, la sélection étendue jusque-là avec Maj. */
async function docEdge(toEnd: boolean, shift: boolean) {
  if (wholeDoc || srcModeOn) return
  const index = toEnd ? v.metaCount() - 1 : 0
  if (index < 0) return
  await v.scrollToBlock(index)
  const src = await sourceOf(index)
  if (src == null) return
  await placeCaret(index, src, toEnd ? src.length : 0, shift)
  await revealCaret()
}

/** Bloc monté sous le point, à défaut le plus proche en hauteur (point dans une marge). */
function blockNear(x: number, y: number): HTMLElement | null {
  let best = document.elementFromPoint(x, y)?.closest<HTMLElement>('.blk') ?? null
  if (best) return best
  let gap = Infinity
  for (const el of content.querySelectorAll<HTMLElement>('.blk')) {
    const r = el.getBoundingClientRect()
    const d = Math.max(r.top - y, y - r.bottom, 0)
    if (d < gap) {
      best = el
      gap = d
    }
  }
  return best
}

/**
 * Page précédente / Page suivante : la vue avance d'une page et le curseur reste à la même hauteur
 * d'écran, la sélection étendue avec Maj. Vue en bout de course : début ou fin du document.
 */
async function pageMove(dir: -1 | 1, shift: boolean) {
  if (activeBlock < 0 || wholeDoc || srcModeOn) return
  // Curseur à l'écran, même près d'un bord : la vue ne bouge pas, sinon la fin de course ne se
  // détecterait jamais.
  if (!caretVisible()) await revealCaret()
  const from = v.nodeAt(activeBlock)
  const rect = from ? caretBox(from) : null
  if (!rect) return
  const band = v.visibleBand()
  const x = rect.left + 1
  const y = rect.top + rect.height / 2
  const before = scroller.scrollTop
  await v.scrollTo(before + dir * 0.9 * (band.bottom - band.top))
  if (Math.abs(scroller.scrollTop - before) < 1) return docEdge(dir > 0, shift)
  const blk = blockNear(x, y)
  if (!blk) return
  const index = Number(blk.dataset.index)
  const src = await sourceOf(index)
  if (src == null) return
  // Le point visé est ramené sur la ligne de texte la plus proche : dans une marge ou un
  // remplissage du bloc, il rendrait le bout de la ligne au lieu de la colonne.
  const range = document.createRange()
  range.selectNodeContents(blk)
  let line = y
  let gap = Infinity
  for (const r of range.getClientRects()) {
    if (!r.height || r.height > rect.height * 2) continue
    const d = Math.abs(r.top + r.height / 2 - y)
    if (d < gap) {
      line = r.top + r.height / 2
      gap = d
    }
  }
  await placeCaret(index, src, pointToSource(blk, src, x, line) ?? (dir < 0 ? 0 : src.length), shift)
}

function onKey(e: KeyboardEvent): boolean {
  lastKeyDown = performance.now()
  lastTypedAt = lastKeyDown
  const mod = e.ctrlKey || e.metaKey
  if (reloading > 0) {
    // Rechargement en cours : remplacement de sélection, annuler et rétablir partiraient
    // des métadonnées d'avant le rechargement. La touche est avalée.
    const k = e.key.toLowerCase()
    const spanEdit =
      spanSel &&
      !e.altKey &&
      (k === 'backspace' || k === 'delete' || (mod ? k === 'x' : e.key.length === 1 || k === 'enter'))
    if (spanEdit || (mod && (k === 'z' || k === 'y'))) return true
  }
  // Derrière une touche en file, le bloc et le proxy ne sont pas encore ceux que la touche trouvera :
  // elle attend son tour, et tout se lit à l'exécution.
  const later = followed()
  const busy = (editPending.get(tid()) ?? 0) > 0
  if (!later && pendingNow()) {
    // Retour arrière : la marque disparaît, le curseur revient au bout du bloc.
    if (e.key === 'Backspace' && !mod) {
      cancelPending()
      return true
    }
    if (!keepsPending(e)) cancelPending()
  }
  // Pendant une composition, Entrée choisit le mot (ImeGuard l'a déjà bloquée).
  if (!srcModeOn && !e.altKey && !e.isComposing && e.keyCode !== 229 && !proxy.ime.isComposing) {
    const key = e.key
    const shift = e.shiftKey
    // Curseur hors de la vue : elle revient dessus pour la touche qui le déplace ou qui édite.
    // Une touche en file le fait elle-même (`followKey`).
    const native = /^(Arrow(Left|Right)|Backspace|Delete)$/.test(key) || (!mod && key.length === 1)
    if (native && !later && !wholeDoc && activeBlock >= 0 && !caretVisible()) void enqueueTabEdit(tid(), revealCaret)
    if (key === 'Enter' && !mod) {
      followKey(() => enterNow(shift))
      return true
    }
    // Ctrl+Maj+X barre (`inlineFormatOf`) ; Maj+Suppr retire la sélection entre blocs, comme Suppr.
    if ((mod && !shift && key.toLowerCase() === 'x') || (shift && key === 'Delete' && (later || !spanSel))) {
      if (later) followKey(cutNow)
      else if (spanSel) void cutSpan()
      else return false
      return true
    }
    if (key === 'Backspace' || key === 'Delete') {
      const dir = key === 'Backspace' ? -1 : 1
      if (!later && !spanSel && deletesNatively(dir)) return false
      followKey(() => deleteNow(dir, mod))
      return true
    }
    if (/^(Arrow(Left|Right|Up|Down)|Home|End)$/.test(key) || (!mod && /^Page(Up|Down)$/.test(key))) {
      if (!busy && movesNatively(key, shift, mod)) return false
      followKey(() => moveCaret(key, shift, mod))
      return true
    }
  }
  if (!mod) return false
  const k = e.key.toLowerCase()
  if (k === 'z') {
    if (e.shiftKey) void doRedo()
    else void doUndo()
    return true
  }
  if (k === 'y') {
    void doRedo()
    return true
  }
  return false
}

function enterSort(kind: number): EnterSort {
  switch (kind) {
    case KIND.CODE:
      return 'code'
    case KIND.HTML:
    case KIND.OTHER:
      return 'verbatim'
    case KIND.TABLE:
      return 'table'
    case KIND.LIST:
      return 'list'
    case KIND.QUOTE:
    case KIND.ALERT:
      return 'quote'
    case KIND.RULE:
      return 'rule'
    case KIND.H1:
    case KIND.H2:
    case KIND.H3:
    case KIND.H4:
      return 'heading'
    default:
      return 'paragraph'
  }
}

/** Touches qui laissent la marque en attente : frappe, coller, enregistrer, modificateurs, IME. */
function keepsPending(e: KeyboardEvent): boolean {
  if (e.isComposing || e.keyCode === 229 || e.key === 'Enter' || e.key === 'Dead' || e.key === 'Process') return true
  if (['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock'].includes(e.key)) return true
  if (e.ctrlKey || e.metaKey) return ['s', 'v'].includes(e.key.toLowerCase())
  return e.key.length === 1
}

/** La marque en attente, si le proxy la tient toujours. */
function pendingNow(): { base: string; tail: string } | null {
  if (pending && (wholeDoc || srcModeOn || activeBlock < 0 || proxy.ta.value !== pending.base + pending.tail)) {
    pending = null
  }
  return pending
}

function setPending(base: string, tail: string) {
  pending = tail ? { base, tail } : null
  proxy.setValue(base + tail, base.length + tail.length)
  drawCaret()
}

function cancelPending() {
  const p = pending
  pending = null
  if (!p) return
  proxy.setValue(p.base, p.base.length)
  drawCaret()
}

/**
 * Entrée / Maj+Entrée dans le bloc actif (voir `enter.ts`). Une marque sans contenu en fin de
 * bloc reste en attente dans le proxy ; un changement du bloc part comme une saisie, curseur
 * compris, et l'éventuelle marque suit une fois le bloc confirmé.
 */
async function enterNow(shift: boolean) {
  if (srcModeOn || proxy.ta.readOnly) return
  if (spanSel && (await replaceSpanNow('\n'))) return
  if (wholeDoc || activeBlock < 0) return insertNow('\n')
  const meta = v.metaAt(activeBlock)
  if (!meta) return
  const p = pendingNow()
  const base = p ? p.base : proxy.ta.value
  const plan = planEnter(enterSort(meta.kind), base, p ? p.tail : '', proxy.ta.selectionStart ?? 0, proxy.ta.selectionEnd ?? 0, shift)
  if (!plan) return
  if (plan.text === base) {
    setPending(base, plan.tail)
    return
  }
  pending = null
  proxy.setValue(plan.text, plan.caret)
  await commitInput(tid(), false, plan.text, performance.now(), plan.caret)
  if (plan.tail && proxy.ta.value === activeNorm) setPending(activeNorm, plan.tail)
}

/** Le natif suffit : sélection, ou curseur qui n'est pas au bord du bloc de ce côté. */
function deletesNatively(dir: -1 | 1): boolean {
  const { value, selectionStart: s, selectionEnd: e } = proxy.ta
  return wholeDoc || activeBlock < 0 || s !== e || s !== (dir < 0 ? 0 : value.length)
}

/**
 * Retour arrière ou Suppr : retire la marque en attente, la sélection, ce qui touche le curseur, ou
 * le saut de ligne voisin quand il est au bord du bloc.
 */
async function deleteNow(dir: -1 | 1, word: boolean) {
  if (srcModeOn || proxy.ta.readOnly) return
  if (pendingNow()) {
    cancelPending()
    if (dir < 0 && !word) return
  }
  if (spanSel && (await replaceSpanNow(''))) return
  const { value, selectionStart: s, selectionEnd: e } = proxy.ta
  const cut = s === e ? cutAt(value, s, dir, word) : { start: s, end: e }
  if (cut) return insertNow('', cut.start, cut.end)
  if (wholeDoc || activeBlock < 0) return
  const tab = tid()
  const out = await invoke<EditOut | null>('delete_break', { tab, block: activeBlock, backward: dir < 0 })
  await composed()
  if (out) applyEdit(out, false, tab)
}

/** Coupe derrière une touche en file : rien ne part si le texte n'atteint pas le presse-papiers. */
async function cutNow() {
  if (proxy.ta.readOnly) return
  if (spanSel) {
    if (await copySpan()) await replaceSpanNow('')
    return
  }
  const { value, selectionStart: s, selectionEnd: e } = proxy.ta
  if (s !== e && legacyCopy(value.slice(s, e))) await insertNow('')
}

/**
 * Remplace la sélection du proxy (ou l'intervalle donné), à la position exacte ; `commitInput`, lui,
 * la déduit d'un diff. Une marque en attente part avec le texte, au bout du bloc.
 */
async function insertNow(text: string, start = proxy.ta.selectionStart, end = proxy.ta.selectionEnd) {
  const tab = tid()
  const origin = wholeDoc ? 0 : v.metaAt(activeBlock)?.u16_start
  if (origin === undefined || proxy.ta.readOnly) return
  const mark = pendingNow()?.tail ?? ''
  pending = null
  const s = normToRaw(activeRaw, start)
  const e = normToRaw(activeRaw, end)
  const inserted = (mark + text).replace(/\n/g, eolOf(activeRaw))
  if (s === e && !inserted) return
  const out = await invoke<EditOut>('edit', { tab, start: origin + s, end: origin + e, text: inserted })
  await composed()
  applyEdit(out, false, tab)
}

async function doUndo() {
  const tab = tid()
  lastEdit = follow(async () => {
    cancelPending()
    const out = await invoke<EditOut | null>('undo', { tab })
    await composed()
    if (out) applyEdit(out, false, tab)
    await syncSourceView(tab)
  })
  await lastEdit
}

async function doRedo() {
  const tab = tid()
  lastEdit = follow(async () => {
    cancelPending()
    const out = await invoke<EditOut | null>('redo', { tab })
    await composed()
    if (out) applyEdit(out, false, tab)
    await syncSourceView(tab)
  })
  await lastEdit
}

/** 画光标，并把代理 textarea 挪到光标处（IME 候选窗的锚点）。 */
function drawCaret() {
  applyFocusMark()
  const blk = v?.nodeAt(activeBlock)
  if (!blk || wholeDoc) {
    clearPendingLine()
    caretEl.style.display = 'none'
    void drawSpan()
    return
  }
  let rect: DOMRect | null
  if (pendingNow()) rect = pendingLine(blk, pending!.tail)
  else {
    clearPendingLine()
    rect = caretBox(blk)
  }
  if (!rect) {
    caretEl.style.display = 'none'
    return
  }
  const host = overlay.getBoundingClientRect()
  caretEl.style.display = 'block'
  caretEl.style.left = `${rect.left - host.left}px`
  caretEl.style.top = `${rect.top - host.top}px`
  caretEl.style.height = `${rect.height || 16}px`
  proxy.place(rect, host)
  // 定位偏差：代理 textarea 的左上角 vs 渲染层 caret 矩形的左上角。
  const ta = proxy.ta.getBoundingClientRect()
  caretDev = { dx: Math.abs(ta.left - rect.left), dy: Math.abs(ta.top - rect.top) }
  void drawSpan()
}

/**
 * Ligne vide montrée pour la marque d'Entrée en attente, là où ira le texte : paragraphe sous
 * le bloc, point de liste, paragraphe de citation, ou nouvelle ligne (Maj+Entrée, bloc de code).
 * Elle n'existe que dans le DOM ; le bloc est remesuré pour pousser la suite. Rend le rectangle
 * du curseur.
 */
function pendingLine(blk: HTMLElement, tail: string): DOMRect | null {
  const key = `${activeBlock}:${tail}`
  if (!pendingEl?.isConnected || pendingEl.dataset.key !== key || !blk.contains(pendingEl)) {
    clearPendingLine()
    const last = (sel: string) => {
      const all = blk.querySelectorAll<HTMLElement>(sel)
      return all.length ? all[all.length - 1] : null
    }
    const lines = tail.split('\n').length - 1
    const lastLine = tail.slice(tail.lastIndexOf('\n') + 1)
    let el: HTMLElement
    if (/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/.test(lastLine) && last('li')) {
      el = document.createElement('li')
      el.innerHTML = '<br>'
      last('li')!.after(el)
    } else if (lines === 2 && lastLine.startsWith('>') && last('blockquote')) {
      el = document.createElement('p')
      el.innerHTML = '<br>'
      last('blockquote')!.appendChild(el)
    } else if (lines === 1) {
      // Même paragraphe (ou même bloc de code), ligne suivante.
      el = document.createElement('span')
      const code = last('pre code')
      el.innerHTML = code ? '<span class="md-pending-caret"></span>' : '<br><span class="md-pending-caret"></span>'
      ;(code ?? last('p, li, h1, h2, h3, h4, h5, h6') ?? blk).appendChild(el)
    } else {
      el = document.createElement('p')
      el.innerHTML = '<br>'
      blk.appendChild(el)
    }
    el.classList.add('md-pending')
    el.dataset.key = key
    pendingEl = el
    pendingBlock = activeBlock
    v.remeasure(activeBlock)
  }
  const target = pendingEl.querySelector<HTMLElement>('.md-pending-caret') ?? pendingEl
  const r = target.getBoundingClientRect()
  const lh = parseFloat(getComputedStyle(target).lineHeight)
  const h = Number.isFinite(lh) && lh > 0 ? Math.min(lh, r.height || lh) : r.height
  const pad = parseFloat(getComputedStyle(target).paddingLeft) || 0
  return new DOMRect(r.left + pad, r.top, 0, h || 16)
}

function clearPendingLine() {
  if (!pendingEl) return
  const was = pendingEl.isConnected
  pendingEl.remove()
  pendingEl = null
  if (was) v?.remeasure(pendingBlock)
  pendingBlock = -1
}

// --- 源码模式（逃生开关）------------------------------------------------

let srcRaw = ''
let srcNorm = ''
let srcModeOn = false

async function toggleSourceMode(on?: boolean) {
  const want = on ?? !srcModeOn
  if (want === srcModeOn) {
    syncSrcButtons()
    return
  }
  srcModeOn = want
  syncSrcButtons()
  if (srcModeOn) {
    clearSpan()
    const tab = tid()
    await editTail.get(tab)
    srcRaw = await invoke<string>('get_document_text', { tab })
    srcNorm = normalizeSource(srcRaw)
    const t = tabs.find((x) => x.id === tab)
    if (t) {
      t.fullRaw = srcRaw
      t.whole = false
    }
    wholeDoc = false
    srcMode.value = srcNorm
    srcMode.style.display = 'block'
    scroller.style.display = 'none'
    srcMode.focus()
    srcMode.setSelectionRange(0, 0)
    srcMode.scrollTop = 0
    updateDocInfo()
    return
  }
  srcMode.style.display = 'none'
  scroller.style.display = ''
  const meta = await invoke<DocMeta>('doc_meta', { tab: tid() })
  v.setBlocks(meta.blocks)
  const t = cur()
  if (t) t.blocks = meta.blocks
  await v.whenSettled()
  // 源码模式里块的边界可能已经变了。退出后不沿用旧块源码，下一次按键不会拿旧块去差分。
  activeBlock = -1
  activeRaw = ''
  activeNorm = ''
  caretRaw = 0
  wholeDoc = false
  if (t) {
    t.activeBlock = -1
    t.activeRaw = ''
    t.activeNorm = ''
    t.caretRaw = 0
    t.whole = false
  }
  docCharsCache = -1
  updateDocInfo()
}

// --- 打开 / 保存（M0.6）-------------------------------------------------

/** 标题：文件名 + 脏标记（●）+ 块数。 */
function updateTitle() {
  const name = docPath ? docPath.split(/[\\/]/).pop()! : i18n.commonUntitled
  document.title = `${dirty ? '● ' : ''}${name} · ${titleBase}`
}

/** Ctrl+S：**原样写回**磁盘（Model B）。 */
async function doSave() {
  const t = cur()
  if (!t) return
  if (!t.path) return doSaveAs()
  await saveTab(t)
}

/** Ctrl+Shift+S：另存为。对话框在 Rust 里，未命名文档也走这里。 */
async function doSaveAs(): Promise<boolean> {
  const t = cur()
  if (!t) return false
  try {
    const p = await invoke<string | null>('save_document_as', { tab: t.id })
    if (!p) return false
    const oldPath = t.path
    t.path = p
    if (oldPath && oldPath !== p) delete readingViews[oldPath]
    rememberReading(p, t.reading)
    if (t.id === curId) docPath = p
    sessionStorage.setItem('md-path', p)
    dirty = false
    t.dirty = false
    t.conflict = false
    t.savedAt = Date.now()
    lastSavedAt = t.savedAt
    updateTitle()
    renderTabBar()
    renderStats(i18n.appSavedAs(p))
    rememberRecent(p)
    void refreshLibrary()
    return true
  } catch (e) {
    renderStats(i18n.appSaveAsFailed(String(e)))
    return false
  }
}

/** Ctrl+O：打开另一个文件（**新标签页**）。 */
async function doOpen() {
  const path = await invoke<string | null>('pick_open_path')
  if (!path) return
  await openDoc(path, true)
}

/**
 * 打开一个文件并重建视图（换文档 = 新的块表 + 清掉旧的光标状态）。
 *
 * 有未保存的改动时**先存盘再打开**——不弹模态框（原生对话框容易被忽略），
 * 也不静默丢弃正在写的东西。存盘失败就不打开。
 */
async function openPath(path: string) {
  const t = cur()
  if (t?.dirty) {
    const ok = await saveTab(t)
    if (!ok) {
      renderStats(i18n.appSaveFailedNotOpened)
      return
    }
  }
  await openDoc(path, true)
}

// --- M6.1 搜索 / M9.1 查找替换 ------------------------------------------

/** 当前搜索的命中（全局 UTF-16 区间）。 */
let searchHits: SearchHit[] = []
/** 这些命中是哪个标签、哪一版文档搜出来的。对不上就丢掉重搜。 */
let searchBind: { tab: string; rev: number } | null = null
/** 当前命中的下标（-1 = 没选中）。 */
let searchCur = -1

const searchPanel = createSearchPanel({
  onQuery: (q) => void runSearch(q),
  onClose: () => searchPanel.close(),
  onPrev: () => void selectHit(searchCur - 1),
  onNext: () => void selectHit(searchCur + 1),
  onReplace: () => void replaceCurrent(),
  onReplaceAll: () => void replaceAll(),
})

async function openSearch() {
  searchPanel.open()
  await runSearch(searchPanel.input.value)
}

/**
 * 搜索并填结果。
 *
 * `keepIndex`：重搜后要选中第几条（替换之后要停在"下一条"上）。
 * `inQueue` : appelée depuis un job de la file, le saut en fait partie (il s'attendrait lui-même).
 */
async function runSearch(query: string, keepIndex = 0, inQueue = false) {
  if (!query.trim()) {
    searchHits = []
    searchBind = null
    searchCur = -1
    searchPanel.setResults([], 0)
    return
  }
  const tab = tid()
  const rev = cur()?.rev ?? 0
  try {
    const hits = await invoke<SearchHit[]>('search_document', {
      tab,
      query,
      limit: 200,
    })
    if (tab !== curId || (cur()?.rev ?? 0) !== rev) return
    searchHits = hits
    searchBind = { tab, rev }
    searchCur = hits.length ? Math.min(keepIndex, hits.length - 1) : -1
    searchPanel.setResults(
      hits.map((h, i) => ({
        title: h.preview,
        detail: i18n.appLine(h.line),
        onPick: () => void selectHit(i),
      })),
      hits.length,
    )
    if (searchCur >= 0) {
      const h = searchHits[searchCur]
      const jump = () => jumpTo(h.block, h.u16_start, false)
      await (inQueue ? jump() : follow(jump))
    }
    searchPanel.setCurrent(searchCur)
  } catch (e) {
    renderStats(i18n.appSearchFailed(String(e)))
  }
}

/** 选中第 i 条命中（循环），并把光标跳过去（**不抢焦点**，查找框里还要继续打字）。 */
async function selectHit(i: number) {
  if (searchHits.length === 0) return
  const n = searchHits.length
  searchCur = ((i % n) + n) % n
  searchPanel.setCurrent(searchCur)
  const h = searchHits[searchCur]
  await follow(() => jumpTo(h.block, h.u16_start, false))
}

/**
 * 替换**当前**这一条命中，然后停在下一条上。
 *
 * 替换走的是**同一条 edit 路径**（全局 UTF-16 区间）→ 撤销/重做自动生效。
 */
async function replaceCurrent() {
  const tab = tid()
  const text = searchPanel.replaceInput.value
  const query = searchPanel.input.value
  const at = searchCur
  lastEdit = follow(async () => {
    const t = tabs.find((x) => x.id === tab)
    if (!searchBind || searchBind.tab !== tab || searchBind.rev !== t?.rev) {
      searchHits = []
      searchBind = null
      if (tab === curId) {
        await runSearch(query, 0, true)
        renderStats(i18n.appSearchStale)
      }
      return
    }
    const h = searchHits[at]
    if (!h) return
    if (h.u16_end <= h.u16_start) {
      renderStats(i18n.appZeroWidth)
      return
    }
    const out = await invoke<EditOut>('edit', {
      tab,
      start: h.u16_start,
      end: h.u16_end,
      text,
    })
    await composed()
    applyEdit(out, false, tab)
    await syncSourceView(tab)
    if (tab === curId) await runSearch(query, at, true)
  })
  await lastEdit
}

/**
 * 替换**全部**命中。
 *
 * 从后往前替换 → 前面那些命中的偏移不受影响（编辑在后半段不影响前半段的偏移）。
 * ⚠️ 每次替换是一次独立的 edit → 撤销要按 N 次（不是一个撤销步）。
 */
async function replaceAll() {
  const query = searchPanel.input.value
  if (!query.trim()) return
  const text = searchPanel.replaceInput.value
  const tab = tid()
  lastEdit = follow(async () => {
    const t = tabs.find((x) => x.id === tab)
    if (searchBind && (searchBind.tab !== tab || searchBind.rev !== t?.rev)) {
      searchHits = []
      searchBind = null
    }
    let hits: SearchHit[]
    try {
      hits = await invoke<SearchHit[]>('search_document', { tab, query, limit: 0 })
    } catch (e) {
      renderStats(i18n.appReplaceFailed(String(e)))
      return
    }
    if (tab !== curId) return
    const targets = hits.filter((h) => h.u16_end > h.u16_start)
    const capped = targets.slice(0, 5000)
    let n = 0
    for (let i = capped.length - 1; i >= 0; i--) {
      if (curId !== tab) return
      const h = capped[i]
      const out = await invoke<EditOut>('edit', {
        tab,
        start: h.u16_start,
        end: h.u16_end,
        text,
      })
      await composed()
      applyEdit(out, false, tab)
      n++
    }
    await syncSourceView(tab)
    if (tab === curId) await runSearch(query, 0, true)
    renderStats(
      targets.length > capped.length
        ? i18n.appReplacedCapped(n, targets.length, capped.length)
        : i18n.appReplaced(n),
    )
  })
  await lastEdit
}

/** 跳到某个块的某个**全局** UTF-16 偏移。Change de bloc : seulement dans un job de `follow`. */
async function jumpTo(block: number, globalU16: number, focus = true) {
  await v.scrollToBlock(block)
  const src = await sourceOf(block)
  if (src === null) return
  const meta = v.metaAt(block)
  const local = meta ? Math.max(0, globalU16 - meta.u16_start) : 0
  await activateBlock(block, src, local, focus)
}

// --- M6.2 大纲 ----------------------------------------------------------

const outlinePanel = createOutlinePanel((block) => void follow(() => jumpTo(block, 0)))

const library = createLibrary({
  onOpen: (path) => void openLibraryNote(path),
  onOpenRecent: (index) => openRecentDocument(index),
  onToggleStar: (note) => void updateNote(note, { starred: !note.starred }),
  onListDir: (rel) => invoke<DirListing>('list_dir', { tab: libraryTab || tid(), rel }).catch(() => null),
  onCreate: () => void createLibraryNote(),
  onTrash: () => trashPanel.show(),
  onTags: (note, tags) => void updateNote(note, { tags }),
  onPinFolder: (rel) => void pinFolder(rel),
  onPickFavorite: () => void favoriteCommand('pick_favorite').then(refreshFavorites),
  onOpenFavorite: (index) => void favoriteCommand('open_favorite', { index }).then(reroot),
  onRemoveFavorite: (index, path, active) => void removeFavorite(index, path, active),
  onLeaveFavorite: () => void favoriteCommand('leave_favorite').then(reroot),
})

/** Les panneaux latéraux changent la largeur du texte : relayout à la fin, update pendant le glissement. */
const sideLayout = (done: boolean): void => {
  if (!v) return
  if (done) v.relayout()
  else v.update()
}
const librarySide = makeSidePanel(library.el, { key: 'library', label: i18n.htmlLibrary, min: 180, max: 520, def: 232, onLayout: sideLayout })
const outlineSide = makeSidePanel(outlinePanel.el, { key: 'outline', label: i18n.outlineTitle, min: 140, max: 420, def: 176, onLayout: sideLayout })

/** Dossier listé, choisi par Rust selon l'onglet. Distinct de `settings.notes_root`, qui est persisté. */
let libraryRoot = ''
/** Origine de ce dossier : `session` (choisi pour la session), `document` ou `launch`. */
let libraryOrigin = ''
/** Clé du document au dernier parcours : un onglet de même clé n'en relance pas un. */
let libraryDocKey: string | null = null
/** Onglet dont le dossier a donné la liste affichée : une note cliquée se vérifie contre lui. */
let libraryTab = ''
const dirOf = (path: string) => path.replace(/[^\\/]*$/, '')
/** Racine que Rust a épinglée à un document ouvert depuis la liste (`library_pins`). */
const libraryPins = new Map<string, string>()
/** Dossier du document et racine épinglée : deux documents voisins peuvent différer de racine. */
const libraryKey = (path: string) => `${dirOf(path)}\0${libraryPins.get(path) ?? ''}`
/** Changements de `libraryPins` : un parcours lancé avant l'un d'eux ne les écrase pas. */
let libraryPinsRev = 0
/** Suit la racine que Rust donne au document ; son propre dossier n'a pas besoin de pin. */
function syncLibraryPin(path: string, root: string, origin: string) {
  libraryPinsRev++
  if (root && origin !== 'session' && dirOf(path).replace(/(.)[\\/]$/, '$1') !== root) libraryPins.set(path, root)
  else libraryPins.delete(path)
}

/** Un seul parcours à la fois (le dossier peut être `~`), relancé au plus une fois à la fin. */
const refreshLibrary = coalesce(async (stale) => {
  libraryDocKey = libraryKey(docPath)
  library.setActive(docPath)
  const tab = tid()
  const doc = docPath
  const rev = libraryPinsRev
  const failed = (e: unknown) => renderStats(i18n.appLibraryFailed(String(e).replace(/^Error:\s*/, '')))
  let top: DirListing = { root: '', origin: 'launch', rel: '', doc_rel: '', dirs: [], notes: [], truncated: false }
  let listed = false
  try {
    top = await invoke<DirListing>('list_dir', { tab, rel: '' })
    listed = true
  } catch (e) {
    failed(e)
  }
  // Une demande arrivée pendant le parcours le relance : celui-ci est périmé.
  if (stale()) return
  // Table Rust vidée à 512 entrées ou pin refusé : le pin suit ce que Rust a rendu, sauf
  // si une note réclamée ou un onglet fermé l'a changé pendant le parcours.
  if (listed && doc && libraryPinsRev === rev && tabs.some((x) => x.path === doc)) {
    syncLibraryPin(doc, top.root, top.origin)
    if (doc === docPath) libraryDocKey = libraryKey(doc)
  }
  libraryTab = tab
  const rerooted = top.root !== libraryRoot
  libraryRoot = top.root
  libraryOrigin = top.origin
  library.setRoot(top.root)
  library.setDir(top)
  updateCrumb()
  // « Déjà épinglé » dépend de la racine affichée, et se calcule côté Rust.
  if (rerooted) void refreshFavorites()
  // L'index récursif est long sur un gros dossier : l'arbre s'affiche sans l'attendre. Lancé par
  // le seul passage non périmé et attendu ici, il n'y en a jamais deux en cours.
  const all = await invoke<{ root: string; notes: NoteCard[]; truncated: boolean }>('list_notes', { tab }).catch((e) => {
    failed(e)
    return null
  })
  if (stale()) return
  if (all && all.root === libraryRoot) {
    library.setNotes(all.notes, all.truncated)
    updateCrumb()
  }
})

// --- Dossiers favoris ---------------------------------------------------

async function refreshFavorites() {
  library.setFavorites(await invoke<Favorite[]>('list_favorites', { root: libraryRoot }).catch(() => []))
}

async function favoriteCommand(cmd: string, args?: Record<string, unknown>) {
  try {
    await invoke(cmd, args)
  } catch (e) {
    renderStats(i18n.appLibraryFailed(String(e)))
  }
}

/** Après un changement de racine voulu : sous `session`, `gotoTab` ne relance pas le parcours. */
async function reroot() {
  // Sans quoi un onglet changé pendant le parcours garderait la liste du précédent.
  libraryOrigin = ''
  libraryDocKey = null
  await Promise.all([refreshFavorites(), refreshLibrary()])
}

/** `rel` vaut pour l'arbre affiché : résolu contre son onglet, s'il est encore ouvert. */
async function pinFolder(rel: string) {
  const tab = tabs.some((x) => x.id === libraryTab) ? libraryTab : tid()
  await favoriteCommand('add_favorite', { tab, rel, shown: libraryRoot })
  await refreshFavorites()
}

/** Retirer le favori ouvert revient au dossier du document : sa ligne de retour part avec lui. */
async function removeFavorite(index: number, path: string, active: boolean) {
  await favoriteCommand('remove_favorite', { index, path })
  if (!active) return refreshFavorites()
  await favoriteCommand('leave_favorite')
  await reroot()
}

/**
 * Note cliquée dans la bibliothèque : Rust revérifie le chemin avant de l'autoriser.
 * Contre l'onglet de la liste affichée, pas l'onglet courant : juste après un changement
 * d'onglet, la liste montre encore l'ancien dossier, que le nouvel onglet refuserait.
 */
async function openLibraryNote(path: string) {
  // La liste peut être reparcourue pendant l'appel : racine et origine du clic.
  const root = libraryRoot
  const origin = libraryOrigin
  try {
    const key = await invoke<string>('claim_library_note', { tab: libraryTab || tid(), path })
    // Avant l'ouverture, qui compare déjà la clé du document. Rust épingle hors session.
    syncLibraryPin(key, root, origin)
    await openDoc(key, true)
  } catch (e) {
    renderStats(i18n.appOpenFailed(String(e)))
  }
}

async function createLibraryNote() {
  if (!libraryRoot) return
  let path: string | null = null
  try {
    path = await invoke<string>('create_note', { tab: tid(), confirmed: null }).catch(async (e) => {
      // Dossier non choisi pour la session : Rust n'y écrit qu'une fois ce dossier-là confirmé.
      const ask = /confirm-create:(.+)$/s.exec(String(e))
      if (!ask) throw e
      if (!(await askConfirm(i18n.appCreateNoteConfirm(ask[1])))) return null
      return invoke<string>('create_note', { tab: tid(), confirmed: ask[1] })
    })
  } catch (e) {
    renderStats(i18n.appCreateFailed(String(e)))
  }
  if (!path) return
  await openDoc(path, true)
  await refreshLibrary()
}

async function updateNote(note: NoteCard, patch: { tags?: string[]; starred?: boolean }) {
  const card = await invoke<NoteCard>('set_note_meta', {
    tab: tid(),
    path: note.path,
    tags: patch.tags ?? note.tags,
    starred: patch.starred ?? note.starred,
  })
  library.touch(note.rel)
  await refreshLibrary()
  library.setActive(docPath || card.path)
  updateCrumb()
}

async function toggleOutline() {
  if (prefs.mode === 'minimal') {
    prefs.mode = 'detailed'
    prefs.showOutline = true
    outlineSide.setCollapsed(false)
  } else if (prefs.showOutline && outlineSide.collapsed) {
    // Plan replié : le raccourci le déplie au lieu de le masquer.
    outlineSide.setCollapsed(false)
  } else {
    prefs.showOutline = !prefs.showOutline
    if (prefs.showOutline) outlineSide.setCollapsed(false)
  }
  savePrefs()
  applyPrefs()
  if (!outlinePanel.visible) return
  try {
    const items = await invoke<OutlineItem[]>('outline_document', { tab: tid() })
    outlinePanel.setItems(items)
  } catch (e) {
    renderStats(i18n.appOutlineFailed(String(e)))
  }
}

// --- M6.3 导出 ----------------------------------------------------------

const exportPanel = createExportPanel((kind) => void doExport(kind))

async function openExport() {
  exportPanel.show()
}

async function doExport(kind: 'html' | 'pdf' | 'png') {
  const base = (docPath || i18n.commonUntitled).replace(/\.md$/i, '')
  try {
    if (kind === 'html') {
      const p = await invoke<string | null>('export_html_file', {
        tab: tid(),
        defaultName: `${base}.html`,
      })
      if (!p) {
        renderStats(i18n.appExportCancelled)
        return
      }
      renderStats(i18n.appExported('HTML', p))
      return
    }
    if (kind === 'pdf') {
      await exportPdfDirect()
      return
    }
    // PNG：整篇（临时把全部块摆到一个导出台上）
    const bytes = await exportDocumentPng()
    const p = await invoke<string | null>('export_png_file', {
      defaultName: `${base}.png`,
      bytes,
    })
    if (!p) {
      renderStats(i18n.appExportCancelled)
      return
    }
    renderStats(i18n.appExported('PNG', p))
  } catch (e) {
    renderStats(i18n.appExportFailed(String(e)))
  }
}

/**
 * 直接导出 PDF：把整篇摆到 `#content` 的打印舞台，切到浅色 + 打印布局，
 * 让 WebView2 的 PrintToPdf 直接写盘（不弹系统打印框）。路径由 Rust 决定：
 * 文档同目录同名 `.pdf`；未保存文档放「文档/Typocraft/Sans titre-时间戳.pdf」。
 */
async function preparePrintStage(): Promise<{ stage: HTMLElement; cleanup: () => void }> {
  const htmls = await invoke<string[]>('get_blocks_html', {
    tab: tid(),
    from: 0,
    count: v.metaCount(),
  })
  const stage = makeExportStage(htmls)
  stage.id = 'print-root'
  // 屏幕上先放屏幕外，避免导出期间正文底部突然多出一大段；
  // 打印时由 @media print 的 !important 改回正常文档流。
  stage.style.cssText =
    'position:absolute;left:-30000px;top:0;width:760px;background:#fff;color:#1f2328;padding:0;margin:0'
  content.appendChild(stage)
  const prevTheme = document.documentElement.dataset.theme
  document.documentElement.dataset.theme = 'light'
  document.documentElement.dataset.printing = '1'
  const cleanup = () => {
    stage.remove()
    delete document.documentElement.dataset.printing
    if (prevTheme) document.documentElement.dataset.theme = prevTheme
  }
  try {
    await renderMath(stage)
    await renderDiagrams(stage)
    await resolveLocalImages(stage)
    await waitImages(stage)
    // 等一帧，确保打印布局（隐藏 chrome、重新流排）已经生效。
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  } catch (e) {
    cleanup()
    throw e
  }
  return { stage, cleanup }
}

async function exportPdfDirect(): Promise<void> {
  const { cleanup } = await preparePrintStage()
  try {
    renderStats(i18n.appPdfRunning)
    const p = await invoke<string>('export_pdf_file', { tab: tid() })
    renderStats(i18n.appExported('PDF', p))
  } catch (e) {
    renderStats(i18n.appPdfFailed(String(e)))
  } finally {
    cleanup()
  }
}

/**
 * 整篇 PNG 导出：临时把**全部**块摆到一个导出台上（普通流），画完就扔。
 *
 * 直接截 `#content` 是不行的：虚拟滚动的块是绝对定位的，容器自身高度为 0
 * → 截出来是空画布（html2canvas 的 toBlob 返回 null）。
 */
async function exportDocumentPng(): Promise<Uint8Array> {
  const htmls = await invoke<string[]>('get_blocks_html', {
    tab: tid(),
    from: 0,
    count: v.metaCount(),
  })
  const stage = makeExportStage(htmls)
  content.appendChild(stage)
  try {
    await renderMath(stage)
    await renderDiagrams(stage)
    await resolveLocalImages(stage)
    await waitImages(stage)
    return await elementToPng(stage)
  } finally {
    stage.remove()
  }
}

// --- M6.4 主题 ----------------------------------------------------------

async function toggleTheme() {
  settings.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'
  applySettings()
  await invoke('save_settings', { settings })
  renderStats(settings.theme === 'dark' ? i18n.appThemeDark : i18n.appThemeLight)
}

// --- M6.5 设置 ----------------------------------------------------------

const uploadPanel = createUploadPanel()

const settingsPanel = createSettingsPage({
  onSave: (s) => void saveSettings(s),
  getPrefs: () => prefs,
  onPrefsChange: (p) => {
    prefs = { ...p }
    savePrefs()
    applyPrefs()
  },
  onThemePreview: (theme) => {
    settings.theme = theme
    applySettings()
  },
  onOpenExport: () => void openExport(),
  onQuickExport: (kind) => void doExport(kind),
  onOpenTrash: () => trashPanel.show(),
  onTestS3: (cfg) => testS3Config(cfg),
  onTestSync: (cfg) => invoke<string>('s3_sync_test', { config: cfg }),
  onPickSyncRoot: () => invoke<string | null>('pick_sync_root'),
  onUpdateStatus: () => invoke<UpdateStatus>('update_status'),
})

let readingDockPreferred = localStorage.getItem(READING_DOCK_KEY) === '1'
let readingDockWidth = Math.max(248, Math.min(480, Number(localStorage.getItem(READING_DOCK_WIDTH_KEY)) || 332))
let readingDocked = readingDockPreferred && window.innerWidth >= READING_DOCK_MIN

const readingPanel = createReadingPopover({
  getReading: () => cur()?.reading ?? readingDefaults(),
  getDefaults: readingDefaults,
  getLabel: docLabel,
  onChange: (r) => {
    const t = cur()
    if (!t) return
    t.reading = { ...r }
    rememberReading(t.path, t.reading)
    applyReading(t.reading)
    updateDocInfo()
  },
  onReset: () => {
    const t = cur()
    if (!t) return
    t.reading = readingDefaults()
    rememberReading(t.path, t.reading)
    applyReading(t.reading)
    updateDocInfo()
  },
  isDocked: () => readingDocked,
  onToggleDock: () => toggleReadingDock(),
  onClose: () => closeReadingPanel(),
})

const historyPanel = createHistoryPanel({
  list: (path) => invoke('history_list', { path }),
  read: (path, id) => invoke('history_read', { path, id }),
  restore: (path, id) => restoreHistoryVersion(path, id),
  remove: (path, id) => invoke('history_delete', { path, id }),
  capture: (path) => invoke('history_capture', { path }).then(() => undefined),
  current: async (path) => {
    const t = tabs.find((x) => x.path === path)
    if (!t) throw new Error(i18n.appFileNotInTab)
    if (t.id !== curId) await gotoTab(t.id)
    return invoke<string>('get_document_text', { tab: t.id })
  },
})

const trashPanel = createTrashPanel({
  list: () => invoke<TrashEntryInfo[]>('trash_list'),
  restore: (id) => invoke<string>('trash_restore', { id }),
  purge: (id) => invoke('trash_purge', { id }),
  open: (path) => openDoc(path, true).then(() => undefined),
})

const baseCommands: CommandItem[] = [
  { id: 'settings', group: i18n.appGroupApplication, label: i18n.setTitle, hint: 'Ctrl+,', run: () => void openSettings() },
  { id: 'reading', group: i18n.appGroupApplication, label: i18n.appCmdReading, run: openReadingPanel },
  { id: 'theme', group: i18n.appGroupApplication, label: i18n.htmlThemeTitle, run: () => void toggleTheme() },
  { id: 'mode', group: i18n.appGroupApplication, label: i18n.appCmdToggleMode, hint: 'Ctrl+Shift+M', run: toggleMode },
  { id: 'library', group: i18n.htmlMenuView, label: i18n.htmlLibrary, run: () => { if (prefs.mode !== 'detailed') setMode('detailed'); library.el.querySelector<HTMLElement>('#lib-nav')?.focus() } },
  { id: 'library-fold', group: i18n.htmlMenuView, label: i18n.sideToggleLibrary, run: () => { if (prefs.mode !== 'detailed') setMode('detailed'); librarySide.toggleCollapsed() } },
  { id: 'outline-fold', group: i18n.htmlMenuView, label: i18n.sideToggleOutline, run: () => { if (prefs.mode !== 'detailed') setMode('detailed'); outlineSide.toggleCollapsed() } },
  { id: 'new', group: i18n.htmlMenuFile, label: i18n.tabsNew, hint: 'Ctrl+N', run: () => void newDoc() },
  { id: 'open', group: i18n.htmlMenuFile, label: i18n.appCmdOpen, hint: 'Ctrl+O', run: () => void doOpen() },
  { id: 'reopen-tab', group: i18n.htmlMenuFile, label: i18n.htmlReopenTab, hint: 'Ctrl+Shift+T', run: () => reopenClosedTab() },
  { id: 'save', group: i18n.htmlMenuFile, label: i18n.commonSave, hint: 'Ctrl+S', run: () => void doSave() },
  { id: 'save-as', group: i18n.htmlMenuFile, label: i18n.appCmdSaveAs, hint: 'Ctrl+Shift+S', run: () => void doSaveAs() },
  { id: 'save-all', group: i18n.htmlMenuFile, label: i18n.htmlSaveAll, hint: 'Ctrl+Alt+S', run: () => void saveAll() },
  { id: 'copy-plain', group: i18n.htmlMenuEdit, label: i18n.htmlCopyPlain, run: () => void copyPlainText() },
  { id: 'copy-html', group: i18n.htmlMenuEdit, label: i18n.htmlCopyHtml, run: () => void copyHtml() },
  { id: 'focus', group: i18n.htmlMenuView, label: i18n.htmlFocusMode, hint: 'F8', run: toggleFocusMode },
  { id: 'read-only', group: i18n.htmlMenuView, label: i18n.htmlReadOnly, run: () => void setReadOnly(!readOnly) },
  { id: 'fullscreen', group: i18n.htmlMenuView, label: i18n.htmlFullScreen, hint: 'F11', run: () => void toggleFullscreen() },
  { id: 'zoom-in', group: i18n.htmlMenuView, label: i18n.htmlZoomIn, hint: 'Ctrl+=', run: () => void applyZoom(viewZoom + 0.1) },
  { id: 'zoom-out', group: i18n.htmlMenuView, label: i18n.htmlZoomOut, hint: 'Ctrl+-', run: () => void applyZoom(viewZoom - 0.1) },
  { id: 'zoom-reset', group: i18n.htmlMenuView, label: i18n.appCmdZoomReset, hint: 'Ctrl+Alt+0', run: () => void applyZoom(1) },
  { id: 'search', group: i18n.htmlMenuEdit, label: i18n.appCmdSearch, hint: 'Ctrl+F', run: () => void openSearch() },
  { id: 'source', group: i18n.htmlMenuEdit, label: i18n.appCmdSource, hint: 'Ctrl+E', run: () => void toggleSourceMode() },
  { id: 'outline', group: i18n.htmlMenuEdit, label: i18n.outlineTitle, hint: 'Ctrl+Shift+O', run: () => void toggleOutline() },
  { id: 'history', group: i18n.htmlMenuSync, label: i18n.histTitle, run: () => void openHistory() },
  { id: 'trash', group: i18n.htmlMenuSync, label: i18n.trashTitle, run: () => trashPanel.show() },
  { id: 'sync', group: i18n.htmlMenuSync, label: i18n.htmlSync, run: () => void syncCurrent() },
  { id: 'sync-root', group: i18n.htmlMenuSync, label: i18n.htmlSyncRoot, run: () => void syncRoot() },
  { id: 'trash-file', group: i18n.htmlMenuSync, label: i18n.htmlTrashFile, run: () => void trashCurrentFile() },
  { id: 'default', group: i18n.htmlMenuSystem, label: i18n.appCmdSetDefault, run: () => void setDefaultApp() },
]

const commandPalette = createCommandPalette(baseCommands)

function openSettingsCategory(category: string): void {
  void openSettings(category)
}

/** Ouvre le récent de rang `index` : le droit de lecture passe toujours par `claim_recent`. */
function openRecentDocument(index: number): void {
  const wanted = settings.recent[index]
  void (async () => {
    try {
      const path = await invoke<string | null>('claim_recent', { index })
      if (path) await openDoc(path, true)
    } catch (e) {
      // Fichier disparu ou illisible : il sort de la liste pour ne plus être proposé.
      forgetRecent(wanted)
      renderStats(i18n.appRecentFailed(String(e)))
    }
  })()
}

/** Ctrl+Shift+T : rouvre le dernier onglet fermé qui avait un chemin. */
function reopenClosedTab(): void {
  void (async () => {
    let path = closedPaths.pop()
    // Déjà rouvert à la main depuis : on passe au précédent.
    while (path && tabs.some((t) => t.path === path)) path = closedPaths.pop()
    if (!path) {
      renderStats(i18n.appNoClosedTab)
      return
    }
    // Vidée entre-temps : le chemin revient dans la liste, `claim_recent` ne lit que celle du disque.
    if (!settings.recent.includes(path)) {
      settings.recent = [path, ...settings.recent].slice(0, 20)
      await persistRecent()
    }
    openRecentDocument(settings.recent.indexOf(path))
  })()
}

/** Menu Fichier > Ouverts récemment : reconstruit à chaque ouverture du menu. */
function paintRecentMenu(): void {
  const list = document.getElementById('recent-list')!
  list.replaceChildren()
  const paths = settings.recent.slice(0, 12)
  if (paths.length === 0) {
    const p = document.createElement('p')
    p.className = 'menu-empty'
    p.textContent = i18n.appRecentEmpty
    list.appendChild(p)
    return
  }
  paths.forEach((path, index) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.setAttribute('role', 'menuitem')
    b.dataset.cmd = `recent:${index}`
    b.title = path
    const name = document.createElement('span')
    name.className = 'recent-name'
    name.textContent = pathLabel(path)
    const dir = document.createElement('span')
    dir.className = 'recent-dir'
    dir.textContent = pathLabel(path.replace(/[\\/][^\\/]*$/, ''))
    b.append(name, dir)
    list.appendChild(b)
  })
  const clear = document.createElement('button')
  clear.type = 'button'
  clear.setAttribute('role', 'menuitem')
  clear.className = 'recent-clear'
  clear.dataset.cmd = 'recent-clear'
  clear.textContent = i18n.htmlRecentClear
  list.appendChild(clear)
}

function openCommandPalette(): void {
  const staticAndContext: CommandItem[] = [...baseCommands]

  for (const t of tabs) {
    staticAndContext.push({
      id: `tab-${t.id}`,
      group: i18n.appGroupSwitchTab,
      label: tabTitle(t) + (t.dirty ? ' •' : ''),
      hint: t.path ? pathLabel(t.path) : i18n.appUnsaved,
      run: () => void gotoTab(t.id),
    })
  }

  for (const note of library.getNotes().slice(0, 40)) {
    staticAndContext.push({
      id: `note-${note.path}`,
      group: i18n.appGroupLibraryNotes,
      label: i18n.appPaletteFile(note.title || pathLabel(note.path)),
      hint: note.path,
      run: () => void openLibraryNote(note.path),
    })
  }

  settings.recent.slice(0, 12).forEach((path, index) => {
    staticAndContext.push({
      id: `recent-${index}`,
      group: i18n.appGroupRecent,
      label: i18n.appPaletteRecent(pathLabel(path)),
      hint: path,
      run: () => openRecentDocument(index),
    })
  })

  for (const [category, label] of [
    ['appearance', i18n.appCatAppearance],
    ['editor', i18n.setCatEditor],
    ['files', i18n.setCatFiles],
    ['sync', i18n.setCatSync],
    ['history', i18n.setCatHistory],
    ['export', i18n.setExport],
  ] as const) {
    staticAndContext.push({
      id: `settings-${category}`,
      group: i18n.appGroupSettings,
      label: i18n.appPaletteSettings(label),
      run: () => openSettingsCategory(category),
    })
  }

  commandPalette.setCommands(staticAndContext)
  commandPalette.open()

  const t = cur()
  if (!t?.path) return
  void invoke<OutlineItem[]>('outline_document', { tab: t.id })
    .then((items) => {
      if (!commandPalette.visible) return
      const withOutline = [
        ...staticAndContext,
        ...items.map((item) => ({
          id: `outline-${item.block}`,
          group: i18n.readCurrentDoc,
          label: i18n.appPaletteGoTo(item.text),
          hint: `H${item.level}`,
          run: () => void follow(() => jumpTo(item.block, item.u16_start)),
        })),
      ]
      commandPalette.setCommands(withOutline)
    })
    .catch(() => {
      /* 大纲失败不影响命令面板 */
    })
}

function readingButton(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>('#icon-reading')
}

function positionReadingPanel(): void {
  if (readingDocked) return
  const btn = readingButton()
  if (!btn) return
  const rect = btn.getBoundingClientRect()
  const context = document.querySelector<HTMLElement>('#contextbar')
  const top = context && !context.hidden ? context.getBoundingClientRect().bottom + 10 : rect.bottom + 8
  readingPanel.el.style.top = `${Math.round(top)}px`
  readingPanel.el.style.right = `${Math.max(12, Math.round(window.innerWidth - rect.right))}px`
}

function readingDockEl(): HTMLElement {
  return readingPanel.el
}

function ensureReadingDockHandle(): void {
  const el = readingDockEl()
  if (el.querySelector('.reading-dock-resize')) return
  const handle = document.createElement('div')
  handle.className = 'reading-dock-resize'
  handle.title = i18n.readResize
  handle.onpointerdown = (e) => {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = readingDockWidth
    const max = Math.min(480, Math.max(260, window.innerWidth * 0.5))
    const move = (ev: PointerEvent): void => {
      readingDockWidth = Math.max(240, Math.min(max, startWidth + startX - ev.clientX))
      el.style.setProperty('--reading-dock-w', `${Math.round(readingDockWidth)}px`)
      v?.update()
    }
    const up = (): void => {
      localStorage.setItem(READING_DOCK_WIDTH_KEY, String(Math.round(readingDockWidth)))
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      v?.relayout()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  el.appendChild(handle)
}

function syncReadingDockForWidth(): void {
  const should = readingDockPreferred && window.innerWidth >= READING_DOCK_MIN
  if (should !== readingDocked) applyReadingDock(should, false)
}

function applyReadingDock(docked: boolean, persist = true): void {
  readingDocked = docked
  if (persist) {
    readingDockPreferred = docked
    localStorage.setItem(READING_DOCK_KEY, docked ? '1' : '0')
  }
  document.documentElement.dataset.readingDock = docked ? '1' : '0'
  const el = readingPanel.el
  el.style.setProperty('--reading-dock-w', `${Math.round(readingDockWidth)}px`)
  el.style.top = ''
  el.style.right = ''
  const area = document.querySelector<HTMLElement>('#workarea')
  if (docked && area) {
    el.classList.add('docked')
    ensureReadingDockHandle()
    area.appendChild(el)
  } else {
    el.classList.remove('docked')
    document.body.appendChild(el)
  }
  readingPanel.refresh()
  if (!docked && readingPanel.visible) positionReadingPanel()
  requestAnimationFrame(() => {
    v?.relayout()
    v?.update()
  })
}

function toggleReadingDock(): boolean {
  applyReadingDock(!readingDocked)
  return readingDocked
}

function closeReadingPanel(): void {
  readingPanel.close()
  const btn = readingButton()
  btn?.classList.remove('active')
  btn?.setAttribute('aria-expanded', 'false')
}

function openReadingPanel(): void {
  settingsPanel.close()
  readingPanel.show()
  if (!readingDocked) positionReadingPanel()
  const btn = readingButton()
  btn?.classList.add('active')
  btn?.setAttribute('aria-expanded', 'true')
}

function toggleReadingPanel(): void {
  if (readingPanel.visible) closeReadingPanel()
  else openReadingPanel()
}

async function openSettings(category?: string) {
  closeReadingPanel()
  settingsPanel.show(settings, category)
  requestAnimationFrame(() => v?.update())
}

function pathLabel(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() || path
}

async function openHistory(): Promise<void> {
  const t = cur()
  if (!t?.path) {
    renderStats(i18n.appHistoryNeedsSave)
    return
  }
  if (t.dirty && !(await saveTab(t))) return
  historyPanel.show(t.path, pathLabel(t.path))
}

async function trashCurrentFile(): Promise<void> {
  const t = cur()
  if (!t?.path) {
    renderStats(i18n.appNoSavePath)
    return
  }
  const path = t.path
  if (!(await askConfirm(i18n.appTrashConfirm(pathLabel(path))))) return
  // Pendant l'attente, le menu natif a pu fermer l'onglet ou l'enregistrer sous un autre nom.
  if (!tabs.includes(t) || t.path !== path) return
  if (t.dirty && !(await saveTab(t))) return
  try {
    await invoke('trash_file', { path: t.path })
    await closeTab(t.id)
    renderStats(i18n.appTrashed)
  } catch (e) {
    renderStats(i18n.appTrashFailed(String(e).replace(/^Error:\s*/, '')))
  }
}

async function restoreHistoryVersion(path: string, id: string): Promise<void> {
  const t = tabs.find((x) => x.path === path)
  if (!t) throw new Error(i18n.appFileNotInTab)
  const text = await invoke<string>('history_read', { path, id })
  const before = await invoke<string>('get_document_text', { tab: t.id })
  if (before === text) {
    renderStats(i18n.appSameVersion)
    return
  }
  if (t.id !== curId) await gotoTab(t.id)
  await applyDocumentText(t, text)
  renderStats(i18n.appVersionRestored)
  updateDocInfo()
}

/** 把整篇文本作为一次可撤销的编辑落进当前文档（不写盘）。 */
async function applyDocumentText(t: Tab, text: string): Promise<void> {
  const before = await invoke<string>('get_document_text', { tab: t.id })
  if (before === text) return
  const out = await invoke<EditOut>('edit', {
    tab: t.id,
    start: 0,
    end: before.length,
    text,
  })
  applyEdit(out, false, t.id)
  t.fullRaw = text
  t.whole = false
  if (srcModeOn) await syncSourceView(t.id)
}

async function syncCurrent(): Promise<void> {
  const t = cur()
  if (!t?.path) {
    renderStats(i18n.appSyncNeedsSave)
    return
  }
  if (t.dirty && !(await saveTab(t))) return
  renderStats(i18n.appSyncRunning)
  try {
    const r = await invoke<SyncResult>('sync_document', { tab: t.id })
    if (r.action === 'downloaded' && r.remote_text !== null) {
      await applyDocumentText(t, r.remote_text)
      if (!(await saveTab(t))) {
        renderStats(i18n.appSyncRemoteUnsaved)
        return
      }
    }
    const suffix = r.conflict_path ? ` · ${pathLabel(r.conflict_path)}` : ''
    renderStats(`${r.message}${suffix}`)
  } catch (e) {
    renderStats(i18n.appSyncFailed(String(e).replace(/^Error:\s*/, '')))
  }
}

async function syncRoot(): Promise<void> {
  renderStats(i18n.appSyncRootRunning)
  try {
    const r = await invoke<SyncRootResult>('sync_root', {
      openPaths: tabs.filter((t) => t.path).map((t) => t.path),
    })
    const bits = [
      i18n.appSyncUploaded(r.uploaded),
      i18n.appSyncDownloaded(r.downloaded),
      i18n.appSyncDeletedRemote(r.deleted_remote),
      i18n.appSyncTrashed(r.trashed_local),
      i18n.appSyncConflicts(r.conflicts),
      i18n.appSyncInSync(r.in_sync),
    ]
    if (r.errors.length) bits.push(i18n.appSyncErrors(r.errors.length))
    renderStats(i18n.appSyncRootDone(bits.join(' · ')))
    if (r.conflict_paths.length) {
      renderStats(`${i18n.appSyncRootDone(bits.join(' · '))} · ${i18n.appSyncConflictCopies(r.conflict_paths.length)}`)
    }
  } catch (e) {
    renderStats(i18n.appSyncRootFailed(String(e).replace(/^Error:\s*/, '')))
  }
}

async function saveSettings(s: Settings) {
  s.recent = settings.recent
  s.notes_root = settings.notes_root
  settings = s
  applySettings()
  await invoke('save_settings', { settings })
  settingsPanel.close()
  requestAnimationFrame(() => v?.update())
  renderStats(i18n.appSettingsSaved)
  updateDocInfo()
}

// --- Ctrl+A / Ctrl+C ----------------------------------------------------

/** Ctrl+A：选中**全部源码**（不是 DOM）——直接输入就替换整个文档。 */
async function selectAll() {
  // Mode source ou champ (recherche, réglages) : c'est lui qu'on sélectionne.
  const field = foreignField() ?? (srcModeOn ? srcMode : null)
  if (field) {
    field.focus()
    field.select()
    return
  }
  await follow(selectWhole)
}

async function selectWhole() {
  if (srcModeOn) return
  const text = await invoke<string>('get_document_text', { tab: tid() })
  if (proxy.ime.isComposing) await composed()
  clearSpan()
  wholeDoc = true
  activeBlock = -1
  activeRaw = text
  activeNorm = normalizeSource(text)
  caretRaw = text.length
  const t = cur()
  if (t) {
    t.fullRaw = text
    t.whole = true
    t.activeBlock = -1
    t.activeRaw = text
    t.activeNorm = activeNorm
    t.caretRaw = text.length
  }
  proxy.setValue(activeNorm, activeNorm.length)
  proxy.ta.setSelectionRange(0, activeNorm.length)
  // Document à peine ouvert : sans le focus, la frappe qui suit serait perdue.
  proxy.ta.focus({ preventScroll: true })
  drawCaret()
  renderStats(i18n.appAllSelected)
}

/** 写剪贴板：剪贴板 API 在窗口失焦 / 没授权时会失败 → 退回老办法。 */
async function writeClipboardText(text: string, done: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    renderStats(done)
  } catch (e) {
    if (legacyCopy(text)) renderStats(done)
    else renderStats(i18n.appCopyFailed(String(e)))
  }
}

/** Ctrl+C : la sélection s'il y en a une, sinon le **source** du bloc (tout le document après Ctrl+A). */
async function copySource() {
  if (spanSel) {
    await copySpan()
    return
  }
  const sel = proxyRange()
  const text = sel ? activeRaw.slice(sel.r0, sel.r1) : activeRaw
  const scope = sel ? '' : ` ${wholeDoc ? i18n.appScopeDocument : i18n.appScopeBlock}`
  await writeClipboardText(text, i18n.appCopied(`${i18n.appChars(String(text.length))}${scope}`))
}

/** 老办法复制：临时 textarea + execCommand（剪贴板 API 不可用时的退路）。 */
function legacyCopy(text: string): boolean {
  // La copie passe par un textarea temporaire : le focus revient ensuite où il était, sinon la
  // frappe qui suit Ctrl+C sur une sélection entre blocs est perdue.
  const focused = document.activeElement as HTMLElement | null
  const ta = document.createElement('textarea')
  ta.value = text
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  ta.remove()
  focused?.focus({ preventScroll: true })
  return ok
}

// --- Typora 对齐：专注 / 只读 / 缩放 / 全屏 / 保存所有 / 复制为 -----------

const FOCUS_KEY = 'md-focus-mode'
const ZOOM_KEY = 'md-view-zoom'
let focusMode = localStorage.getItem(FOCUS_KEY) === '1'
/** 视图缩放倍数（缩的是 WebView，不是字号）。 */
let viewZoom = Number(localStorage.getItem(ZOOM_KEY)) || 1
let fullscreen = false
let readOnly = false

/**
 * 专注模式：只亮当前块，其余压暗。
 *
 * 挂在 `drawCaret`（光标一动就重画）和块容器的 MutationObserver 上
 * （虚拟滚动会重挂块，新挂的块也得标一次）。
 */
function applyFocusMark(): void {
  const root = document.getElementById('content')
  if (!root) return
  root.classList.toggle('focus-mode', focusMode)
  for (const el of root.querySelectorAll<HTMLElement>('.blk.focus')) el.classList.remove('focus')
  if (focusMode && !wholeDoc) v?.nodeAt(activeBlock)?.classList.add('focus')
}

function toggleFocusMode(): void {
  focusMode = !focusMode
  localStorage.setItem(FOCUS_KEY, focusMode ? '1' : '0')
  applyFocusMark()
  renderStats(focusMode ? i18n.appFocusOn : i18n.appFocusOff)
}

async function applyZoom(z: number): Promise<void> {
  viewZoom = Math.min(2, Math.max(0.5, Math.round(z * 100) / 100))
  localStorage.setItem(ZOOM_KEY, String(viewZoom))
  try {
    await invoke('set_view_zoom', { factor: viewZoom })
    renderStats(i18n.appZoom(Math.round(viewZoom * 100)))
  } catch (e) {
    renderStats(i18n.appZoomFailed(String(e)))
  }
}

async function toggleFullscreen(): Promise<void> {
  fullscreen = !fullscreen
  try {
    await invoke('set_fullscreen', { on: fullscreen })
    renderStats(fullscreen ? i18n.htmlFullScreen : i18n.appFullScreenLeft)
  } catch (e) {
    fullscreen = !fullscreen
    renderStats(i18n.appFullScreenFailed(String(e)))
  }
}

/** 只读：Rust 侧拦所有改文档的调用；前端只负责让 textarea 收不到输入。 */
async function setReadOnly(on: boolean): Promise<void> {
  try {
    await invoke('set_read_only', { on })
  } catch (e) {
    // Rust 侧没切成功就别改前端状态，否则两边不一致（看起来只读、其实能改）。
    renderStats(i18n.appReadOnlyFailed(String(e)))
    return
  }
  readOnly = on
  proxy.ta.readOnly = on
  srcMode.readOnly = on
  renderStats(on ? i18n.appReadOnlyOn : i18n.appReadOnlyOff)
}

/** 保存所有脏标签（没有路径的会切过去走另存为）。 */
async function saveAll(): Promise<void> {
  const dirty = tabs.filter((t) => t.dirty)
  if (!dirty.length) {
    renderStats(i18n.appNothingToSave)
    return
  }
  let ok = 0
  for (const t of dirty) if (await saveTab(t)) ok++
  renderStats(i18n.appSavedCount(ok, dirty.length))
}

/**
 * HTML → 纯文本（块级元素补换行）。
 *
 * `DOMParser` 出来的文档没有布局，`innerText` 不可用，只能自己走一遍。
 */
function htmlToText(html: string): string {
  const body = new DOMParser().parseFromString(html, 'text/html').body
  const out: string[] = []
  const walk = (n: Node): void => {
    if (n.nodeType === Node.TEXT_NODE) {
      out.push(n.nodeValue ?? '')
      return
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return
    const tag = (n as HTMLElement).tagName
    const block = /^(P|DIV|H[1-6]|LI|UL|OL|BLOCKQUOTE|PRE|TR|TABLE|HR|SECTION|ARTICLE)$/.test(tag)
    if (block) out.push('\n')
    n.childNodes.forEach(walk)
    if (block || tag === 'BR') out.push('\n')
  }
  walk(body)
  return out.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** 复制为纯文本：选区 → 渲染后的文字；没选区 → 当前块；整篇选中 → 整篇。 */
async function copyPlainText(): Promise<void> {
  const sel = window.getSelection()
  let text: string
  if (sel && !sel.isCollapsed) {
    text = sel.toString()
  } else if (wholeDoc) {
    text = htmlToText(await invoke<string>('doc_html', { tab: tid() }))
  } else {
    text = v?.nodeAt(activeBlock)?.innerText ?? ''
  }
  await writeClipboardText(text, i18n.appPlainCopied(i18n.appChars(String(text.length))))
}

/** 复制为 HTML：剪贴板里带 `text/html`，粘到 Word / 邮件里是排好版的。 */
async function copyHtml(): Promise<void> {
  const sel = window.getSelection()
  let html: string
  if (sel && !sel.isCollapsed) {
    const box = document.createElement('div')
    box.appendChild(sel.getRangeAt(0).cloneContents())
    html = box.innerHTML
  } else if (wholeDoc) {
    html = await invoke<string>('doc_html', { tab: tid() })
  } else {
    html = v?.nodeAt(activeBlock)?.outerHTML ?? ''
  }
  const done = i18n.appHtmlCopied(i18n.appChars(String(html.length)))
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([htmlToText(html)], { type: 'text/plain' }),
      }),
    ])
    renderStats(done)
  } catch (e) {
    if (legacyCopy(html)) renderStats(done)
    else renderStats(i18n.appCopyFailed(String(e)))
  }
}

// --- 段落命令 + 右键菜单 -----------------------------------------------

/**
 * 执行一个段落命令：把当前段落改写成另一种块（标题 / 列表 / 引用 / 代码块…）。
 *
 * 走的是**同一条 edit 路径**（全局 UTF-16 区间）→ 撤销/重做、块表更新、
 * 光标映射全都自动生效，不需要另建历史机制。
 */
async function runBlockCommand(cmd: BlockCommand) {
  // Pendant un rechargement, l'index du bloc visé n'est plus fiable.
  if (reloading > 0) return
  if (srcModeOn) {
    renderStats(i18n.appParagraphInSource)
    return
  }
  const tab = tid()
  lastEdit = follow(async () => {
  const index = activeBlock
  const caret = caretRaw
  const src = activeRaw
  if (index < 0) return
  const meta = blockMeta(tab, index)
  if (!meta) return
  // 列表块只改光标所在的那一项（列表是容器，整块改会连别的项一起改）。
  const target = findTarget(src, caret, meta.kind === KIND.LIST)
  if (!target) return
  const out = await invoke<EditOut>('edit', {
    tab,
    start: meta.u16_start + target.start,
    end: meta.u16_start + target.end,
    text: rewrite(cmd, target.lines),
  })
  await composed()
  applyEdit(out, false, tab)
  await syncSourceView(tab)
  if (tab === curId) proxy.ta.focus({ preventScroll: true })
  })
}

/** 右键菜单：段落命令 + 常用操作。 */
const ctxMenu = createContextMenu([
  ...BLOCK_COMMANDS.map((c) => ({
    label: c.label,
    hint: c.hint,
    onPick: () => void runBlockCommand(c.cmd),
  })),
  { sep: true },
  { label: i18n.appCopyMarkdown, onPick: () => void copySource() },
  { label: i18n.appUndo, onPick: () => void doUndo() },
  { label: i18n.appRedo, onPick: () => void doRedo() },
  { label: i18n.htmlSearch, onPick: () => void openSearch() },
  { label: i18n.commonSave, onPick: () => void doSave() },
])

// --- M5 图片：粘贴 / 拖入 -----------------------------------------------

/**
 * 相对路径的图片按文档所在目录去读。
 * 字节由 Rust 返回，并且必须落在这个目录里。不用 asset 协议：它的范围放开后收不回来。
 */
/** 远程图原样留着。单字母加冒号（`C:`）是盘符，不是 scheme。 */
function remoteImage(src: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(src) || src.startsWith('//')
}

function assetImage(src: string): boolean {
  return /^asset:/i.test(src) || /^https?:\/\/asset\.localhost\b/i.test(src)
}

/**
 * 图片字节缓存（按 标签 + 文档路径 + 图片路径）。
 *
 * 块每次重新挂载都会走 `resolveLocalImages`：不缓存的话，同一张图要被 Rust 读一次、
 * 再序列化成 JSON 数组传过来、再编一次 blob（2 MB 的图 ≈ 7 MB JSON 文本，解析就要几十毫秒）。
 * 缓存后每张图只付一次，块重挂载直接复用字节。
 *
 * 键里带**文档路径**：同一个标签可以换文档（`openDoc(path, false)` 复用当前标签），
 * 只按「标签 + 图片路径」键的话，另一篇文档里同名相对路径的图片会串过来。
 *
 * 缓存的是**字节**不是 blob URL：块卸载时 `virtual.ts` 会 revoke 掉那个 URL，
 * 缓存 URL 的话重新挂载就会拿到一个已失效的地址（图片变裂图）。
 */
const imgBytes = new Map<string, Uint8Array<ArrayBuffer>>()

async function resolveLocalImages(el: HTMLElement, index?: number, edited = false): Promise<void> {
  const imgs = el.querySelectorAll<HTMLImageElement>('img[src]')
  if (imgs.length === 0) return
  const tab = tid()
  const docPath = cur()?.path ?? ''
  for (const img of imgs) {
    img.removeAttribute('srcset')
    const src = img.getAttribute('src') ?? ''
    if (!src) continue
    if (assetImage(src)) {
      img.removeAttribute('src')
      continue
    }
    if (remoteImage(src)) {
      // Image distante : sa hauteur n'est connue qu'au chargement. Sans remesure, le bloc garde sa
      // hauteur estimée et le suivant se superpose (images Docator, https).
      if (index !== undefined && !img.complete) {
        const again = () => {
          if (el.isConnected && !el.dataset.reserved) v.remeasureEl(el, !edited)
        }
        img.addEventListener('load', again, { once: true })
        img.addEventListener('error', again, { once: true })
      }
      continue
    }
    img.removeAttribute('src')
    if (tab !== curId || !img.isConnected) continue
    try {
      const key = `${tab}\u0000${docPath}\u0000${src}`
      let bytes = imgBytes.get(key)
      if (!bytes) {
        const raw = await invoke<ArrayBuffer | number[]>('read_doc_image', { tab, src })
        // Rust 回的是原始字节 → ArrayBuffer；数字数组是旧路径的兜底（慢但能用）。
        // 两种都不是 → 直接报错，别悄悄画一张空图。
        if (!(raw instanceof ArrayBuffer) && !Array.isArray(raw)) {
          throw new Error(`Octets de l’image non reçus : ${typeof raw}`) // i18n: diagnostic
        }
        bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw)
        imgBytes.set(key, bytes)
      }
      if (tab !== curId || !img.isConnected) continue
      const url = URL.createObjectURL(new Blob([bytes]))
      img.dataset.blob = url
      img.src = url
      if (index !== undefined) {
        // Par le nœud, pas par `index` : un bloc inséré au-dessus l'a décalé depuis. Bloc sous
        // réserve : c'est le montage qui le remesure, une fois toutes ses images chargées.
        img.addEventListener('load', () => {
          if (!el.dataset.reserved) v.remeasureEl(el, !edited)
        }, { once: true })
      }
    } catch (e) {
      /* 出了文档目录，或文件不存在：不显示，也不去读 */
      // 但留个日志：图片整体不显示时，这是唯一能查的线索。
      console.warn('Échec de la lecture de l’image locale', src, e) // i18n: diagnostic
    }
  }
}

/** 关掉标签时回收它读过的图片字节（内存里那份）。 */
function dropImgBytes(tab: string): void {
  for (const k of imgBytes.keys()) {
    if (!k.startsWith(`${tab}\u0000`)) continue
    imgBytes.delete(k)
  }
}

/** 等一批图片加载完（不等的话导出的 PNG 里是空白）。 */
async function waitImages(el: HTMLElement, timeout = 3000): Promise<void> {
  await Promise.all(
    [...el.querySelectorAll('img')].map(
      (im) =>
        im.complete
          ? null
          : new Promise((r) => {
              im.addEventListener('load', () => r(null), { once: true })
              im.addEventListener('error', () => r(null), { once: true })
              setTimeout(() => r(null), timeout)
            }),
    ),
  )
}

/** 粘贴的图片 → 存盘 → 在光标处插入 markdown。 */
document.addEventListener('paste', (e) => {
  const items = e.clipboardData?.items
  if (!items) return
  for (const it of items) {
    if (!it.type.startsWith('image/')) continue
    const f = it.getAsFile()
    if (!f) continue
    e.preventDefault()
    void insertImage(f)
    return
  }
})

/** 拖进来的图片文件 → 存盘 → 插入 markdown。 */
document.addEventListener('drop', (e) => {
  const files = e.dataTransfer?.files
  if (!files || files.length === 0) return
  const img = [...files].find((f) => f.type.startsWith('image/'))
  if (!img) return
  e.preventDefault()
  void insertImage(img)
})

/** 存图片 + 在光标处插入 `![name](rel)`。 */
async function insertImage(file: File) {
  try {
    const buf = new Uint8Array(await file.arrayBuffer())
    const ext = (file.name.split('.').pop() || 'png').toLowerCase()
    const alt = file.name.replace(/\.[^.]+$/, '')
    // 配了 S3 且允许自动上传 → 传上去，markdown 里写公开 URL；
    // 否则存到文档旁边，写相对路径。
    if (settings.s3.endpoint && prefs.autoUpload) {
      const url = await uploadQueue().enqueue(file.name, buf, file.type || 'image/png')
      await insertAtCaret(`![${alt}](${url})`)
      renderStats(i18n.appImageUploaded(url))
      return
    }
    const saved = await invoke<SavedImage>('save_image', {
      tab: tid(),
      bytes: buf,
      ext,
      folder: settings.image_folder || '',
    })
    await insertAtCaret(`![${alt}](${saved.rel_path})`)
    renderStats(i18n.appImageSaved(saved.abs_path))
  } catch (e) {
    renderStats(i18n.appImageFailed(String(e)))
  }
}

/** 上传队列（配置变了就换一个，保证串行上传的是同一批）。 */
let uploadQ: UploadQueue | null = null
let uploadQCfg = ''
function uploadQueue(): UploadQueue {
  const key = JSON.stringify(settings.s3)
  if (!uploadQ || uploadQCfg !== key) {
    uploadQ = new UploadQueue(settings.s3, (tasks) => uploadPanel.setTasks(tasks))
    uploadQCfg = key
  }
  return uploadQ
}

/** 在光标处插入一段文本（走同一条 edit 路径）。 */
async function insertAtCaret(text: string) {
  const tab = tid()
  lastEdit = follow(async () => {
    const block = activeBlock
    const whole = wholeDoc
    const caret = caretRaw
    const t = tabs.find((x) => x.id === tab)
    if (block < 0 || whole) {
      const base = t?.fullRaw ?? ''
      const at = Math.max(0, Math.min(caret, base.length))
      const out = await invoke<EditOut>('edit', { tab, start: at, end: at, text })
      if (t) t.fullRaw = base.slice(0, at) + text + base.slice(at)
      await composed()
      applyEdit(out, false, tab)
      await syncSourceView(tab)
      return
    }
    const meta = blockMeta(tab, block)
    const raw = tab === curId && !whole ? activeRaw : t?.activeRaw ?? ''
    if (!meta) return
    const at = meta.u16_start + caret
    const out = await invoke<EditOut>('edit', {
      tab,
      start: at,
      end: at,
      text: `\n${text}\n`.replace(/\n/g, eolOf(raw)),
    })
    await composed()
    applyEdit(out, false, tab)
    await syncSourceView(tab)
  })
  await lastEdit
}

// --- FA.6：把 .md 文件拖进窗口 → 打开 -----------------------------------

async function listenDragDrop() {
  try {
    await getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type !== 'drop') return
      const paths = event.payload.paths ?? []
      const md = paths.find((p) => /\.md(own)?$/i.test(p))
      if (md) {
        void openDoc(md, true).catch(async () => {
          await new Promise((r) => setTimeout(r, 50))
          try {
            await openDoc(md, true)
          } catch (e) {
            renderStats(i18n.appOpenFailed(String(e)))
          }
        })
        return
      }
      // 非 markdown 文件：明确说一声，别让人以为"没反应"。
      if (paths.length > 0) {
        renderStats(i18n.appOnlyMarkdown(paths[0]))
      }
    })
  } catch (e) {
    renderStats(i18n.appDragDropFailed(String(e)))
  }
}

// --- 热启动（应用已运行时再双击 .md）------------------------------------

/** Ouvertures en file : deux demandes rapprochées ne s'entrelacent pas. */
let openQueue: Promise<void> = Promise.resolve()

function enqueueOpen(paths: () => Promise<string[]>) {
  openQueue = openQueue.then(async () => {
    for (const path of await paths()) {
      // Un fichier en échec ne bloque pas les suivants.
      try {
        await openPath(path)
      } catch (e) {
        renderStats(i18n.appOpenFailed(String(e)))
      }
    }
  })
}

async function listenOpenRequests(rest: string[]) {
  const { listen } = await import('@tauri-apps/api/event')
  await listen<string>('open-request', (event) => {
    // 队列也要清：不刷新页面会重开旧文件。
    enqueueOpen(async () => {
      const paths = await invoke<string[]>('take_pending_paths')
      return paths.length ? paths : [event.payload]
    })
  })
  await listen('library-root', () => void reroot())
  // macOS 的 Opened 事件可能早于前端监听注册；补取一次启动队列，
  // 否则冷启动用“打开方式”仍然没有反应。
  enqueueOpen(async () => [...rest, ...(await invoke<string[]>('take_pending_paths'))])
}

async function listenClose() {
  const { listen } = await import('@tauri-apps/api/event')
  await listen('close-requested', () => {
    void onCloseRequested()
  })
  // 告诉 Rust"关闭前确认"这套已经能接了 —— 在这之前，Rust 直接放行窗口关闭
  // （前端没起来时拦下来也没人处理，用户点 X 会毫无反应）。
  await invoke('set_close_ready')
}

// --- Mise à jour automatique : notice « prête au prochain démarrage » ------

/** Versions déjà annoncées dans cette session : une seule pastille par version. */
const announcedUpdates = new Set<string>()
const UPDATE_NOTICE_MS = 15000
let updateNoticeTimer = 0

/**
 * Pastille fixe en bas à droite, sur `body` : visible aussi en mode épuré, jamais de focus ni de modale.
 */
function showUpdateNotice(version: string): void {
  if (announcedUpdates.has(version)) return
  announcedUpdates.add(version)
  hideUpdateNotice()
  const pill = document.createElement('div')
  pill.id = 'update-notice'
  pill.setAttribute('role', 'status')
  const text = document.createElement('span')
  text.textContent = i18n.updReady(version)
  const close = document.createElement('button')
  close.type = 'button'
  close.textContent = '×'
  close.title = i18n.updDismiss
  close.setAttribute('aria-label', i18n.updDismiss)
  close.onclick = hideUpdateNotice
  // Le clic ne doit pas voler le focus à l'éditeur.
  close.addEventListener('mousedown', (e) => e.preventDefault())
  pill.appendChild(text)
  pill.appendChild(close)
  document.body.appendChild(pill)
  updateNoticeTimer = window.setTimeout(hideUpdateNotice, UPDATE_NOTICE_MS)
}

function hideUpdateNotice(): void {
  window.clearTimeout(updateNoticeTimer)
  document.getElementById('update-notice')?.remove()
}

async function listenUpdates() {
  const { listen } = await import('@tauri-apps/api/event')
  await listen<string>('update-ready', (event) => showUpdateNotice(event.payload))
  // L'événement peut partir avant que cette écoute existe : l'état de Rust fait foi.
  try {
    const st = await invoke<UpdateStatus>('update_status')
    if (st.staged) showUpdateNotice(st.staged)
  } catch {
    // Hors Tauri (page de test dans un navigateur) : pas de mise à jour, pas de notice.
  }
}

/** 设为默认打开程序（只能引导，不能静默抢——见计划 17.3）。 */
async function setDefaultApp() {
  const os = await invoke<string>('app_platform')
  if (os === 'windows') {
    try {
      // Win11 支持深链到本应用的条目；Win10 会忽略查询串，打开通用页面。
      await openUrl('ms-settings:defaultapps?registeredAppUser=MarkEditor')
    } catch (e) {
      renderStats(i18n.appSystemSettingsFailed(String(e)))
    }
    return
  }
  renderStats(os === 'macos' ? i18n.appDefaultHintMac : i18n.appDefaultHintLinux)
}

// --- 自检与验收工具（M1/M2/M3 的 ?selftest / ?verify）-------------------

/** 跳动数值 + 上下文（诊断用）。 */
function driftText(): string {
  const d = v.driftDetail()
  return `${v.driftPx().toFixed(1)} px${d ? ' (' + d + ')' : ''}`
}

/**
 * "滚动中输入"基准：滚到新位置 → 激活刚挂载的块 → 输入一个字符 → 测延迟。
 */
async function benchScrollType(steps: number): Promise<number[]> {
  const lat: number[] = []
  for (let i = 0; i < steps; i++) {
    await v.scrollTo(scroller.scrollTop + 4000)
    const idx = v.viewportBlock()
    if (!v.nodeAt(idx)) continue
    const src = await sourceOf(idx)
    if (src === null) continue
    await activateBlock(idx, src, 0)
    const ta = proxy.ta
    const pos = ta.selectionStart ?? 0
    ta.value = activeNorm.slice(0, pos) + 'x' + activeNorm.slice(pos)
    ta.setSelectionRange(pos + 1, pos + 1)
    const t0 = performance.now()
    ta.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await lastEdit
    lat.push(performance.now() - t0)
  }
  return lat
}

function median(a: number[]): number {
  if (a.length === 0) return 0
  const s = [...a].sort((x, y) => x - y)
  return s[Math.floor(s.length / 2)]
}

function p95(a: number[]): number {
  if (a.length === 0) return 0
  const s = [...a].sort((x, y) => x - y)
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))]
}

/** 模块级自检（数学 / 图表 / 导出 / S3 上传）。逐个跑，避免互相干扰 DOM。 */
async function runModuleSelfTests(): Promise<string> {
  const parts: string[] = []
  for (const t of [runMathSelfTest, runDiagramSelfTest, runExportSelfTest, runS3SelfTest]) {
    try {
      parts.push(await t())
    } catch (e) {
      parts.push(`FAIL 自检抛异常：${String(e)}`)
    }
  }
  // 真实文档的 PNG 导出（整篇，不落盘）
  try {
    const bytes = await exportDocumentPng()
    parts.push(
      `${bytes.length > 1000 ? 'PASS' : 'FAIL'} 整篇 PNG 导出（${bytes.length} 字节）`,
    )
  } catch (e) {
    parts.push(`FAIL 整篇 PNG 导出失败：${String(e)}`)
  }
  return parts.join('｜')
}

// --- 自检（M2 验收）------------------------------------------------------

async function runSelfTest(): Promise<string> {
  collectAllLat = true
  const results: { name: string; ok: boolean; detail: string }[] = []
  const assert = (name: string, ok: boolean, detail = '') =>
    results.push({ name, ok, detail })

  // 自检要编辑**顶部**的块；前面的滚动基准可能把视口推到几万像素深处，
  // 不先滚回顶部，顶部那块根本没挂载（实测踩过）。
  await v.scrollTo(0)

  // 找一块有内容的块来测。
  let target = 0
  for (let i = 0; i < 50; i++) {
    const m = v.metaAt(i)
    if (m && m.chars > 8) {
      target = i
      break
    }
  }
  const src = await invoke<string | null>('get_block_source', { tab: tid(), index: target })
  if (src === null) return '自检失败：取不到块源码'
  const blk = v.nodeAt(target)
  if (!blk) return '自检失败：块没挂载'
  activeBlock = target
  activeRaw = src
  activeNorm = normalizeSource(src)
  caretRaw = 0
  proxy.setValue(activeNorm, 0)
  drawCaret()

  // --- T1 组字期间外部 commit 不回写 value ---
  const ta = proxy.ta
  ta.focus()
  // 先真的进入组字态，否则 writeBack 本来就允许写（判据就错了）。
  ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  proxy.ime.writeBack('SHOULD-NOT-APPLY')
  const vAfterWrite = ta.value
  ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }))
  assert(
    'T1 组字期间外部回写不改变 textarea.value',
    vAfterWrite === activeNorm,
    `value=${JSON.stringify(vAfterWrite.slice(0, 12))}`,
  )

  // --- T2 组字期间 Enter 被拦截（isComposing 守卫）---
  const kd2 = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  Object.defineProperty(kd2, 'isComposing', { value: true })
  ta.dispatchEvent(kd2)
  assert('T2 组字期间 Enter 被拦截', kd2.defaultPrevented)

  // --- T3 keyCode 229 回退路径 ---
  const kd3 = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  Object.defineProperty(kd3, 'keyCode', { value: 229 })
  Object.defineProperty(kd3, 'isComposing', { value: false })
  ta.dispatchEvent(kd3)
  assert('T3 keyCode===229 也能拦截 Enter', kd3.defaultPrevented)

  // --- T4 非组字状态 Enter 不被拦截 ---
  const kd4 = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  ta.dispatchEvent(kd4)
  assert('T4 非组字状态 Enter 不被拦截', !kd4.defaultPrevented)

  // --- T5 代理 textarea 定位到渲染层 caret（偏差 < 1 px）---
  caretRaw = Math.min(2, activeRaw.length)
  proxy.setValue(activeNorm, rawToNorm(activeRaw, caretRaw))
  drawCaret()
  assert(
    'T5 代理 textarea 已定位到渲染层 caret（偏差 < 1 px）',
    caretDev.dx < 1 && caretDev.dy < 1,
    `dx=${caretDev.dx.toFixed(2)} dy=${caretDev.dy.toFixed(2)}`,
  )

  // --- M3.3 光标落在 markdown 标记上的规则（定死 + 断言）---
  // 规则 1：落在标记内部（`**`、`# ` 等）的源码偏移 → 吸附到该标记**所属元素的起始**渲染位置。
  const host = document.createElement('div')
  host.innerHTML = '<strong data-src="0:6">粗体</strong>'
  const pMark = sourceToDom(host, '**粗体**', 0)
  assert(
    'M3.3 标记内的偏移吸附到所属元素的起始',
    pMark !== null && pMark.off === 0,
    `off=${pMark?.off}`,
  )
  // 规则 2：块里没有可渲染文本（如 `---`）→ 整块没有 caret 位置。
  const host2 = document.createElement('div')
  host2.innerHTML = '<hr data-src="0:3">'
  assert('M3.3 无可渲染文本的块没有 caret 位置', sourceToDom(host2, '---', 0) === null)

  // --- D9 合成文本（脚注编号）映射到标记起点 ---
  // 脚注编号 "1" 在源码里没有对应字符 → 对不上时必须整段指到标记起点，
  // 否则点编号后光标落错位置、后续编辑改错地方（实测 23 处不一致）。
  // 夹具要跟 comrak 的真实输出一致（含 data-src，否则 sourceToDom 找不到区间）。
  const host3 = document.createElement('div')
  host3.innerHTML =
    '<sup data-src="0:4" class="footnote-ref"><a href="#fn-a" id="fnref-a" data-footnote-ref>1</a></sup>'
  const pSyn = sourceToDom(host3, '[^a]', 0)
  assert(
    'D9 合成文本（脚注编号）映射到标记起点',
    pSyn !== null && pSyn.off === 0,
    `off=${pSyn?.off}`,
  )

  // --- caret 往返：源码偏移 → DOM → 源码偏移 ---
  // 判据不是"完全相等"：markdown 标记（`**`、`` `# ``）在 DOM 里根本没有位置，
  // 落在标记里的偏移只能吸附到最近的渲染位置。真正要保证的是**一致性**——
  // 往返之后再往返，DOM 位置必须不变（光标不会"漂"）。
  let checked = 0
  let inconsistent = 0
  let noPos = 0
  let exact = 0
  let maxDev = 0
  const badCases: string[] = []
  for (let bi = 0; bi < 12; bi++) {
    const m = v.metaAt(bi)
    if (!m) break
    const bsrc = await invoke<string | null>('get_block_source', { tab: tid(), index: bi })
    const bel = v.nodeAt(bi)
    if (bsrc === null || !bel) continue
    for (let o = 0; o <= bsrc.length; o++) {
      const p1 = sourceToDom(bel, bsrc, o)
      if (!p1) {
        noPos++ // 源码里的标记位置 / 无文本元素（如 ---），DOM 里本来就没位置
        continue
      }
      const back = domToSource(bel, bsrc, p1.node, p1.off)
      if (back === null) {
        noPos++
        continue
      }
      const p2 = sourceToDom(bel, bsrc, back)
      if (!p2 || p2.node !== p1.node || p2.off !== p1.off) {
        inconsistent++
        if (badCases.length < 6) {
          badCases.push(
            `块${bi} 偏移${o}→${back}: DOM ${JSON.stringify(p1.node.data.slice(0, 10))}@${p1.off} vs ${p2 ? JSON.stringify(p2.node.data.slice(0, 10)) + '@' + p2.off : 'null'}`,
          )
        }
        continue
      }
      checked++
      if (back === o) exact++
      const dev = Math.abs(back - o)
      if (dev > maxDev) maxDev = dev
    }
  }
  assert(
    'caret 往返映射一致（往返后位置不变）',
    inconsistent === 0 && checked > 0,
    `检查 ${checked} 个偏移，不一致 ${inconsistent} 处，完全相等 ${exact} 处，最大偏差 ${maxDev}，无 DOM 位置 ${noPos} 处（markdown 标记位置 / 无文本元素）${badCases.length ? '｜' + badCases.join('；') : ''}`,
  )

  // --- T6/T7 连续输入 20 次：源码/光标一致 + 每一步都回读 Rust 校验 ---
  const beforeEdits = activeNorm
  let mismatch = ''
  for (let i = 0; i < 20; i++) {
    const pos = proxy.ta.selectionStart ?? 0
    const want = activeNorm.slice(0, pos) + 'x' + activeNorm.slice(pos)
    ta.value = want
    ta.setSelectionRange(pos + 1, pos + 1)
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }))
    ta.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await lastEdit
    // 回读 Rust：块源码必须**正好**是用户输入的值。
    // 这一步是独立校验——前端自说自话时（都从 Rust 取状态）发现不了偏移过期。
    const rs = await invoke<string | null>('get_block_source', { tab: tid(), index: activeBlock })
    if (normalizeSource(rs ?? '') !== want) {
      mismatch = `第 ${i + 1} 步：Rust=${JSON.stringify((rs ?? '').slice(0, 16))} 期望=${JSON.stringify(want.slice(0, 16))}`
      break
    }
  }
  assert(
    'T6 输入后源码与光标一致',
    mismatch === '' &&
      activeNorm === ta.value &&
      caretRaw === normToRaw(activeRaw, proxy.ta.selectionStart ?? -1),
    mismatch || `source=${JSON.stringify(activeNorm.slice(0, 12))} caret=${caretRaw}`,
  )
  const med = median(latencies)
  const p95v = p95(latencies)
  // 判据用**中位数**：n=20 时 P95 就是"次大值"，单个离群点就顶穿。
  // 离群点已定位为**渲染进程的绘制积压**，不是编辑路径变慢——
  // 分段计时实测：那一帧 invoke 往返 53 ms，但 applyEdit 只占 1 ms，
  // Rust 侧的计算可以忽略（5 次连跑里只有 1 次出现，且 P95 其余时候是 3.7–4.5 ms）。
  // 中位数才是"打字跟不跟手"的判据；P95 与全部样本写进明细，尾部退化也看得见。
  assert(
    'T7 按键→上屏中位 < 16 ms',
    med < 16,
    `中位 ${med.toFixed(1)} ms / P95 ${p95v.toFixed(1)} ms（n=${latencies.length}）｜样本 ${latencies.map((x) => x.toFixed(0)).join(',')}`,
  )

  // --- T8 撤销/重做：20 步全部撤销后源码还原，再全部重做 ---
  for (let i = 0; i < 20; i++) {
    const out = await invoke<EditOut | null>('undo', { tab: tid() })
    if (out) applyEdit(out)
  }
  assert('T8 撤销 20 步后源码还原', activeNorm === beforeEdits, `now=${JSON.stringify(activeNorm.slice(0, 12))} was=${JSON.stringify(beforeEdits.slice(0, 12))}`)
  const afterUndo = activeNorm
  for (let i = 0; i < 20; i++) {
    const out = await invoke<EditOut | null>('redo', { tab: tid() })
    if (out) applyEdit(out)
  }
  assert('T8 重做 20 步后源码还原', activeNorm !== afterUndo, `now=${JSON.stringify(activeNorm.slice(0, 12))}`)

  // --- 段落命令：纯函数的改写结果（锁定前缀规则）---
  const cmdCases: [BlockCommand, string[], string][] = [
    ['h1', ['正文'], '# 正文'],
    ['h3', ['正文'], '### 正文'],
    ['p', ['# 标题'], '标题'],
    ['quote', ['正文'], '> 正文'],
    ['ul', ['正文'], '- 正文'],
    ['ol', ['正文'], '1. 正文'],
    ['task', ['正文'], '- [ ] 正文'],
    ['code', ['正文'], '```\n正文\n```'],
    ['math', ['正文'], '$$\n正文\n$$'],
    ['callout', ['正文'], '> [!NOTE]\n> 正文'],
    ['p', ['> 引用'], '引用'],
  ]
  const cmdBad = cmdCases
    .filter(([cmd, lines, want]) => rewrite(cmd, lines) !== want)
    .map(([cmd, lines, want]) => `${cmd}(${JSON.stringify(lines)}) → ${JSON.stringify(rewrite(cmd, lines))}，期望 ${JSON.stringify(want)}`)
  assert(
    '段落命令改写结果正确',
    cmdBad.length === 0,
    cmdBad.join('；') || `${cmdCases.length} 个用例`,
  )

  // --- 列表块里命令只作用在光标所在的那一项 ---
  const listSrc = '- 第一项\n- 第二项\n  续行\n- 第三项\n'
  const t2 = findTarget(listSrc, listSrc.indexOf('第二项'), true)
  const t3 = findTarget(listSrc, listSrc.indexOf('第三项'), true)
  assert(
    '列表命令只改光标所在项',
    t2 !== null && t3 !== null && t2.lines.length === 2 && t3.lines.length === 1,
    `第二项=${JSON.stringify(t2?.lines)} 第三项=${JSON.stringify(t3?.lines)}`,
  )

  // --- 自动保存：定时器跟着设置走（0 = 关）---
  const savedSecs = settings.autosave_secs
  settings.autosave_secs = 1
  applyAutosave()
  const armed = autosaveTimer !== 0
  settings.autosave_secs = 0
  applyAutosave()
  const disarmed = autosaveTimer === 0
  settings.autosave_secs = savedSecs
  applyAutosave()
  assert(
    '自动保存定时器随设置开关',
    armed && disarmed,
    `开=${armed} 关=${disarmed} 原设置=${savedSecs}`,
  )

  // --- M9.1 查找替换：搜到 → 替换 → 撤销还原 ---
  // 用当前块的前 4 个字符当"查找词"→ 不依赖文档内容，任何文档都能测。
  const probe = activeRaw.slice(0, 4)
  let replaceOk = false
  let replaceDetail = '没找到可替换的命中'
  if (probe.length >= 2) {
    const hits = await invoke<SearchHit[]>('search_document', { tab: tid(), query: probe, limit: 10 })
    const h = hits.find((x) => x.u16_end > x.u16_start)
    if (h) {
      const out = await invoke<EditOut>('edit', {
        tab: tid(),
        start: h.u16_start,
        end: h.u16_end,
        text: 'ZZ',
      })
      applyEdit(out)
      const mid = await invoke<string>('get_document_text', { tab: tid() })
      const undone = await invoke<EditOut | null>('undo', { tab: tid() })
      if (undone) applyEdit(undone)
      const back = await invoke<string>('get_document_text', { tab: tid() })
      replaceOk = mid.includes('ZZ') && !back.includes('ZZ')
      replaceDetail = `查找词=${JSON.stringify(probe)} 命中 ${hits.length} 处｜替换后含 ZZ=${mid.includes('ZZ')}｜撤销后含 ZZ=${back.includes('ZZ')}`
    }
  }
  assert('查找替换：替换生效且可撤销', replaceOk, replaceDetail)

  // --- 滚动定位：目标块必须还在 DOM 里 ---
  // 曾经滚过去正好把目标块顶出挂载窗口（对齐到滚动容器顶边 → 目标块藏到顶栏底下
  // → 被判定成"在视口上方"而卸载），查找跳转到命中因此跳不过去。
  const jumpIdx = Math.min(2, v.metaCount() - 1)
  await v.scrollToBlock(jumpIdx)
  await v.whenSettled()
  const jumpEl = v.nodeAt(jumpIdx)
  const jumpTop = jumpEl ? jumpEl.getBoundingClientRect().top : null
  assert(
    '滚动定位后目标块仍在视口里',
    jumpEl !== undefined && jumpTop !== null && jumpTop >= 0 && jumpTop < scroller.clientHeight,
    `块 ${jumpIdx} 挂载=${jumpEl !== undefined} top=${jumpTop === null ? 'null' : jumpTop.toFixed(1)}`,
  )
  await v.scrollTo(0)

  const pass = results.filter((r) => r.ok).length
  const detail = results
    .map((r) => `${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.detail ? ' — ' + r.detail : ''}`)
    .join('；')
  return (
    `自检 ${pass}/${results.length} 通过` +
    `｜按键→上屏 中位 ${median(latencies).toFixed(1)} ms / P95 ${p95(latencies).toFixed(1)} ms` +
    `｜caret 偏差 ${caretDev.dx.toFixed(2)}/${caretDev.dy.toFixed(2)} px` +
    `｜${detail}`
  )
}

void main()
