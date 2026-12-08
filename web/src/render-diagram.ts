/**
 * M4.2：mermaid 图表渲染。
 *
 * Rust 侧只输出带 `language-mermaid` 的代码块，**图表由前端渲染**。
 * mermaid 有好几 MB → **动态 import 懒加载**：文档里没有图表时首屏根本不下载它
 * （项目核心诉求是「大文件不卡」）。
 */
import type { Mermaid } from 'mermaid'
import { t } from './i18n'

/** 已增强过的节点（幂等靠它，避免重复渲染）。 */
const DONE = 'data-md-enhanced'

/** 图表序号：mermaid 的 id 必须唯一且合法（只允许字母数字和短横）。 */
let seq = 0

const SVG_NS = 'http://www.w3.org/2000/svg'

/**
 * Échelle du texte SVG, mesurée : WebKitGTK divise la `font-size` calculée (donc les `em`) par
 * Xft.dpi / 96 x zoom de la webview, sans réduire les glyphes. 1 ailleurs.
 */
function svgTextScale(): number {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.innerHTML = '<text font-size="100"><tspan x="0">x</tspan><tspan x="0" dy="1em">x</tspan></text>'
  document.body.appendChild(svg)
  const [a, b] = svg.querySelectorAll('tspan')
  const scale = 100 / (b.getStartPositionOfChar(0).y - a.getStartPositionOfChar(0).y)
  svg.remove()
  return Number.isFinite(scale) && scale > 0 ? scale : 1
}

let emScale = 1
let tspanPatched = false

/**
 * Réécrit en unités SVG les `dy` en `em` des `tspan` (trop courts : lignes d'un timeline superposées),
 * dès leur écriture car mermaid mesure ses boîtes pendant `render`. En unités, y compris à l'échelle 1,
 * un schéma déjà affiché reste juste quand le zoom change.
 */
function fixTspanEm(): void {
  emScale = svgTextScale()
  if (tspanPatched) return
  tspanPatched = true
  SVGTSpanElement.prototype.setAttribute = function (name: string, value: string) {
    const em = name === 'dy' && /^(-?[\d.]+)em$/.exec(String(value))
    if (em) {
      const size = parseFloat(getComputedStyle(this).fontSize)
      const n = Number(em[1]) * emScale
      value = size ? String(n * size) : `${n}em`
    }
    Element.prototype.setAttribute.call(this, name, value)
  }
}

/**
 * Mermaid ne passe un libellé à la ligne que si sa largeur mesurée vaut exactement la largeur maximale.
 * À Xft.dpi 84, WebKitGTK rend 120.0000076 pour 120 : le libellé restait sur une ligne, rogné.
 */
function fixLabelWidth(): void {
  HTMLDivElement.prototype.getBoundingClientRect = function () {
    const r = Element.prototype.getBoundingClientRect.call(this)
    if (this.parentElement?.localName !== 'foreignObject') return r
    return new DOMRect(r.x, r.y, Math.round(r.width * 1000) / 1000, r.height)
  }
}

/** Export PNG : html2canvas fige la `font-size` réduite dans un SVG redessiné à l'échelle 1. */
export function restoreSvgTextSize(root: Element): void {
  const scale = svgTextScale()
  for (const el of root.querySelectorAll<SVGElement>('svg, svg *')) {
    if (el.namespaceURI !== SVG_NS) continue
    const px = parseFloat(el.style.fontSize)
    if (px) el.style.fontSize = `${px * scale}px`
  }
}

/** 懒加载 + 初始化（整个进程只做一次）。 */
let mermaidPromise: Promise<Mermaid> | null = null
function loadMermaid(): Promise<Mermaid> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid').then((m) => {
      m.default.initialize({
        startOnLoad: false,
        theme: 'default',
        // dagre comme mmdc (le rendu peut différer, mermaid 11 là-bas, 12 ici) ; un schéma peut demander elk.
        layout: 'dagre',
        // 200 comme mmdc : mermaid 12 est passé à 120.
        flowchart: { wrappingWidth: 200 },
        securityLevel: 'strict',
      })
      return m.default
    })
  }
  return mermaidPromise
}

/**
 * 渲染失败时的降级：**保留原始代码文本** + 加一个错误提示。
 * 绝不抛给调用方（一个坏图表不能让整篇文档白屏）。
 */
function degrade(old: Element, src: string, err: unknown): void {
  const box = document.createElement('div')
  box.className = 'md-mermaid-error'
  box.setAttribute(DONE, '1')
  const src0 = old.getAttribute('data-src')
  if (src0) box.setAttribute('data-src', src0)

  const msg = document.createElement('div')
  msg.className = 'md-mermaid-error-msg'
  msg.textContent = t.diagRenderFailed(err instanceof Error ? err.message : String(err))
  box.appendChild(msg)

  const pre = document.createElement('pre')
  const code = document.createElement('code')
  code.className = 'language-mermaid'
  code.setAttribute(DONE, '1')
  code.textContent = src
  pre.appendChild(code)
  box.appendChild(pre)

  old.replaceWith(box)
}

/** 把 root 里的 mermaid 代码块渲染成 SVG。失败降级成带错误提示的原始文本。 */
export async function renderDiagrams(root: HTMLElement): Promise<void> {
  const codes = root.querySelectorAll<HTMLElement>(
    'pre code.language-mermaid, code.language-mermaid',
  )
  if (codes.length === 0) return
  const mermaid = await loadMermaid()

  for (const code of codes) {
    if (code.hasAttribute(DONE)) continue
    const src = (code.textContent ?? '').trim()
    if (!src) continue
    const old = code.parentElement?.tagName === 'PRE' ? code.parentElement : code
    const id = `md-mermaid-${++seq}`
    try {
      fixTspanEm() // à chaque rendu : l'échelle suit le zoom
      fixLabelWidth()
      const { svg, bindFunctions } = await mermaid.render(id, src)
      const box = document.createElement('div')
      box.className = 'md-mermaid'
      box.setAttribute(DONE, '1')
      const src0 = old.getAttribute('data-src')
      if (src0) box.setAttribute('data-src', src0)
      box.innerHTML = svg
      old.replaceWith(box)
      bindFunctions?.(box)
    } catch (err) {
      // mermaid 只在**成功**路径清理临时元素（`#d<id>`），出错时会把它留在 body 里
      document.getElementById(`d${id}`)?.remove()
      degrade(old, src, err)
    }
  }
}

/**
 * 自检：在浏览器里跑真实断言，返回可读结果（多行，`\n` 分隔）。
 */
export async function runDiagramSelfTest(): Promise<string> {
  const lines: string[] = []
  let pass = 0
  let total = 0
  const check = (name: string, expected: string, actual: string, ok: boolean) => {
    total += 1
    if (ok) pass += 1
    lines.push(`${ok ? '通过' : '失败'}｜${name}`)
    lines.push(`  预期：${expected}`)
    lines.push(`  实际：${actual}`)
  }

  // 1. 合法 mermaid → SVG
  {
    const root = document.createElement('div')
    root.innerHTML = '<pre><code class="language-mermaid">graph TD;\nA-->B;\n</code></pre>'
    let threw = ''
    try {
      await renderDiagrams(root)
    } catch (e) {
      threw = String(e)
    }
    const box = root.querySelector('.md-mermaid')
    const hasSvg = !!box?.querySelector('svg')
    check(
      '合法 mermaid（graph TD; A-->B;）',
      '不抛异常，渲染出 .md-mermaid 里的 <svg>',
      `异常=${threw || '无'}｜.md-mermaid=${box !== null}｜svg=${hasSvg}`,
      threw === '' && hasSvg,
    )
  }

  // 2. 非法 mermaid → 降级（保留原文 + 错误提示）
  {
    const root = document.createElement('div')
    root.innerHTML = '<pre><code class="language-mermaid">graph TD; A--</code></pre>'
    let threw = ''
    try {
      await renderDiagrams(root)
    } catch (e) {
      threw = String(e)
    }
    const box = root.querySelector('.md-mermaid-error')
    const kept = (root.textContent ?? '').includes('A--')
    check(
      '非法 mermaid（graph TD; A--）',
      '不抛异常，降级成 .md-mermaid-error 且保留原文',
      `异常=${threw || '无'}｜.md-mermaid-error=${box !== null}｜保留原文=${kept}`,
      threw === '' && !!box && kept,
    )
  }

  // 3. 没有图表 → 原样不动
  {
    const root = document.createElement('div')
    root.innerHTML = '<pre><code class="language-js">console.log(1)</code></pre>'
    const before = root.innerHTML
    await renderDiagrams(root)
    check(
      '无图表的普通代码块',
      '渲染前后 HTML 一字不差',
      `前=${before}｜后=${root.innerHTML}`,
      before === root.innerHTML,
    )
  }

  // 4. 幂等：重复调用不重复渲染
  {
    const root = document.createElement('div')
    root.innerHTML = '<pre><code class="language-mermaid">graph TD;\nA-->B;\n</code></pre>'
    await renderDiagrams(root)
    const n1 = root.querySelectorAll('.md-mermaid').length
    await renderDiagrams(root)
    const n2 = root.querySelectorAll('.md-mermaid').length
    check(
      '重复调用不重复渲染',
      '两次调用后 .md-mermaid 都只有 1 个',
      `${n1} → ${n2}`,
      n1 === 1 && n2 === 1,
    )
  }

  // 5. mermaid 临时元素没有残留（出错时 mermaid 自己不清理）
  {
    const left = document.querySelectorAll('[id^="dmd-mermaid-"]').length
    check(
      'mermaid 临时元素没有残留',
      'document 里没有 id 以 dmd-mermaid- 开头的临时 div',
      `残留=${left}`,
      left === 0,
    )
  }

  // 6. timeline : les lignes d'une boîte ne se chevauchent pas
  {
    const root = document.createElement('div')
    root.innerHTML =
      '<pre><code class="language-mermaid">timeline\n  2030 : Premiers semis sous abri et ateliers ouverts aux voisins\n</code></pre>'
    document.body.appendChild(root)
    await renderDiagrams(root)
    // rapporté à la hauteur d'un glyphe : la font-size calculée est faussée sous WebKitGTK
    const gaps = [...root.querySelectorAll('text')].flatMap((text) => {
      const spans = [...text.querySelectorAll('tspan')].filter((t) => t.textContent)
      return spans.slice(1).map((t, i) => {
        const dy = t.getStartPositionOfChar(0).y - spans[i].getStartPositionOfChar(0).y
        return dy / t.getExtentOfChar(0).height
      })
    })
    root.remove()
    check(
      'timeline : écart entre les lignes', // i18n: diagnostic
      'au moins 0,9 hauteur de glyphe', // i18n: diagnostic
      gaps.map((g) => g.toFixed(2)).join(' ') || 'aucune ligne', // i18n: diagnostic
      gaps.length > 0 && gaps.every((g) => g >= 0.9),
    )
  }

  // 7. flowchart : un libellé trop long passe à la ligne au lieu d'être rogné
  {
    const root = document.createElement('div')
    root.innerHTML =
      '<pre><code class="language-mermaid">flowchart LR\n  A["semis sous abri et repiquage des jeunes plants au verger"] --> B\n</code></pre>'
    document.body.appendChild(root)
    await renderDiagrams(root)
    const widths = [...root.querySelectorAll('foreignObject')].map((f) => [
      f.firstElementChild?.scrollWidth ?? 0,
      Number(f.getAttribute('width')),
    ])
    root.remove()
    check(
      'flowchart : libellé long non rogné', // i18n: diagnostic
      'contenu pas plus large que sa boîte', // i18n: diagnostic
      widths.map((w) => w.join('/')).join(' ') || 'aucun libellé', // i18n: diagnostic
      widths.length > 0 && widths.every(([content, box]) => content <= box + 1),
    )
  }

  lines.push('')
  lines.push(
    pass === total
      ? `图表自检 ${pass}/${total} 通过`
      : `图表自检 ${pass}/${total} 未全部通过`,
  )
  return lines.join('\n')
}
