/**
 * DOM ↔ 源码偏移的双向映射。
 *
 * 渲染层由 Rust 产出，每个元素带 `data-src="<块内 UTF-16 起>:<块内 UTF-16 止>"`。
 * DOM 文本 = 源码文本**去掉 markdown 标记**后的结果（`**`、`*`、`` ` ``、`[]()`…），
 * 所以两者不能直接换算，得先"对齐"。
 *
 * 对齐算法：双指针贪心——对得上就前进，对不上就跳过源码里的一个字符
 * （那一定是标记）。跳过超过 64 个字符就放弃（返回 null），不做无意义的硬猜。
 *
 * 实测口径：纯文本、中英文混排、代码块、表格都精确命中；
 * HTML 实体（`&amp;`）与转义（`\*`）只在实体/转义**内部**有偏差，
 * 实体外的位置仍然精确（见架构文档 16.3 节）。
 */

/** DOM 里的一个位置：文本节点 + 节点内偏移。 */
export type DomPos = {
  node: Text
  off: number
  /**
   * Espaces tapées après le dernier caractère du texte rendu : le rendu les retire en fin de
   * paragraphe, le curseur les dépasse d'autant de cases.
   */
  pad?: number
}

/** 元素上的 `data-src` 区间（块内 UTF-16）。 */
export function srcRange(el: Element): { s: number; e: number } | null {
  const v = el.getAttribute('data-src')
  if (!v) return null
  const i = v.indexOf(':')
  if (i < 0) return null
  const s = Number(v.slice(0, i))
  const e = Number(v.slice(i + 1))
  if (!Number.isFinite(s) || !Number.isFinite(e)) return null
  return { s, e }
}

/**
 * 源码文本 ↔ DOM 文本的对齐表。
 *
 * `map[d]` = DOM 偏移 `d` 对应的源码偏移。DOM 偏移 `d` 表示"第 d 个字符之前"，
 * 所以 `map` 是非递减的。
 */
export function align(src: string, dom: string): Int32Array | null {
  const map = new Int32Array(dom.length + 1)
  let s = 0
  let d = 0
  let skipped = 0
  let matched = false
  while (d < dom.length && s < src.length) {
    if (src[s] === dom[d]) {
      map[d] = s
      s++
      d++
      skipped = 0
      matched = true
    } else if (src[s] === ']' && src[s + 1] === '(') {
      // Destination d'un lien ou d'une image : `](url "titre")` n'a aucun texte rendu et dépasse
      // vite le budget ci-dessous (une URL de plus de 60 caractères). Elle compte pour un seul saut.
      s = afterDestination(src, s + 1)
      skipped = 1
    } else {
      s++ // 源码里多出来的那个字符 = markdown 标记
      skipped++
      if (skipped > 64) return null
    }
  }
  if (!matched) {
    // DOM 文本跟源码**一个字都对不上** → 这是**合成文本**（脚注编号 "1"、任务列表
    // 的 "[x]" 之类），源码里没有它 → 整段指到源码区间的**起点**（标记是原子的）。
    //
    // 不这么做的后果（实测）：脚注引用 `[^alpha]`（8:16）的 DOM 文本是 "1"，
    // 对不上 → 映射落到区间末尾 16 → 往返不幂等（光标在 8 和 16 之间漂），
    // 点脚注编号后光标落错位置，编辑就会改错地方。
    return map
  }
  while (d <= dom.length) {
    map[d] = s
    d++
  }
  return map
}

/** Offset juste après la parenthèse fermante qui répond à `src[open] === '('` (parenthèses imbriquées et `\` admises), ou `open + 1` si elle manque. */
function afterDestination(src: string, open: number): number {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (c === '\\') i++
    else if (c === '(') depth++
    else if (c === ')' && --depth === 0) return i + 1
  }
  return open + 1
}

/**
 * 元素里"可见"的文本节点：**去掉纯空白的那几个**。
 *
 * 为什么必须去：comrak 输出的 HTML 在块级标签之间带换行
 * （`<blockquote>\n<p>…</p>\n</blockquote>`），浏览器把它们解析成空白文本节点，
 * 这些节点在源码里**没有对应**，留着会污染 textContent，
 * 让引用块 / 列表 / 代码块整体错位（实测偏移能差 22 个字符）。
 */
function visibleTextNodes(el: Element): Text[] {
  const out: Text[] = []
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  while (w.nextNode()) {
    const t = w.currentNode as Text
    if (t.data.trim() !== '') out.push(t)
  }
  return out
}

/** 元素里"可见"的文本（= 可见文本节点拼起来）。 */
function visibleText(el: Element): string {
  return visibleTextNodes(el)
    .map((t) => t.data)
    .join('')
}

/** DOM 偏移 → （文本节点，节点内偏移）。 */
function domOffsetToNode(el: Element, domOff: number): DomPos | null {
  const nodes = visibleTextNodes(el)
  let acc = 0
  for (const t of nodes) {
    if (domOff <= acc + t.data.length) return { node: t, off: domOff - acc }
    acc += t.data.length
  }
  const last = nodes[nodes.length - 1]
  return last ? { node: last, off: last.data.length } : null
}

/** （节点，节点内偏移）→ DOM 偏移。 */
function nodeToDomOffset(el: Element, node: Node, off: number): number {
  if (node.nodeType === Node.ELEMENT_NODE) {
    // 元素节点：off 是子节点序号 → 累加前面子节点的文本长度
    let acc = 0
    for (let i = 0; i < off && i < node.childNodes.length; i++) {
      acc += node.childNodes[i].textContent?.length ?? 0
    }
    return acc
  }
  let acc = 0
  for (const t of visibleTextNodes(el)) {
    if (t === node) return acc + off
    acc += t.data.length
  }
  return acc
}

/** 包含该源码偏移的**最深**元素（带 `data-src`）。 */
function deepest(root: HTMLElement, offset: number, src?: string): Element | null {
  let best: Element | null = null
  let bestLen = Infinity
  const all = [root, ...Array.from(root.querySelectorAll('[data-src]'))]
  for (const el of all) {
    // Un retour à la ligne (`<br>`, retours simples compris avec `hardbreaks`) porte son
    // intervalle mais aucun texte : le curseur se place dans le texte qui l'entoure.
    if (el.tagName === 'BR') continue
    const r = srcRange(el)
    if (!r) continue
    if (offset < r.s || offset > r.e) continue
    const len = r.e - r.s
    if (len < bestLen) {
      best = el
      bestLen = len
    }
  }
  if (best || !src) return best
  // Espaces en fin de paragraphe : l'intervalle de l'élément s'arrête au dernier caractère, le
  // curseur est au-delà. L'élément le plus large qui finit juste avant les espaces les porte.
  let end = -1
  for (const el of all) {
    if (el.tagName === 'BR') continue
    const r = srcRange(el)
    if (!r || r.e >= offset || !/^[ \t]+$/.test(src.slice(r.e, offset))) continue
    if (r.e > end || (r.e === end && best && r.e - r.s > bestLen)) {
      best = el
      end = r.e
      bestLen = r.e - r.s
    }
  }
  return best
}

/** 源码偏移（块内 UTF-16）→ DOM 位置。 */
export function sourceToDom(
  root: HTMLElement,
  src: string,
  offset: number,
): DomPos | null {
  const el = deepest(root, offset, src)
  if (!el) return null
  const r = srcRange(el)
  if (!r) return null
  const map = align(src.slice(r.s, r.e), visibleText(el))
  if (!map) return null
  // 对齐表是**元素局部**的，偏移要先减去元素起点。
  const local = offset - r.s
  // 合成文本（脚注编号 "1" 之类）：源码里没有对应字符 → `align` 返回一张**平的**表
  // （所有值相同）→ 整段指到标记**起点**，d 取 0。
  // 不能走下面的二分：二分取的是"最大的 d 使 map[d] <= local"，
  // 对平表会取到表尾 → 光标落到标记**后面**（与 `align` 的注释相矛盾）。
  let ans = 0
  if (map[map.length - 1] !== map[0]) {
    let lo = 0
    let hi = map.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (map[mid] <= local) {
        ans = mid
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
  }
  const pos = domOffsetToNode(el, ans)
  // Espaces en fin de texte, absentes du rendu : le curseur les parcourt quand même.
  if (pos && ans === map.length - 1 && map[map.length - 1] !== map[0]) {
    const tail = src.slice(r.s + map[ans], r.s + local)
    if (tail && /^[ \t]+$/.test(tail)) pos.pad = tail.length
  }
  return pos
}

/** DOM 位置 → 源码偏移（块内 UTF-16）。 */
export function domToSource(
  root: HTMLElement,
  src: string,
  node: Node,
  off: number,
): number | null {
  let el: Element | null =
    node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
  while (el && root.contains(el)) {
    const r = srcRange(el)
    if (r) {
      const map = align(src.slice(r.s, r.e), visibleText(el))
      if (!map) return null
      const domOff = nodeToDomOffset(el, node, off)
      return r.s + map[Math.min(domOff, map.length - 1)]
    }
    if (el === root) break
    el = el.parentElement
  }
  return null
}

/** 屏幕坐标 → 源码偏移。 */
export function pointToSource(
  root: HTMLElement,
  src: string,
  x: number,
  y: number,
): number | null {
  let node: Node | null = null
  let off = 0
  const d = document as unknown as {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
    caretRangeFromPoint?: (x: number, y: number) => Range | null
  }
  if (typeof d.caretPositionFromPoint === 'function') {
    const cp = d.caretPositionFromPoint(x, y)
    if (cp) {
      node = cp.offsetNode
      off = cp.offset
    }
  }
  if (!node && typeof d.caretRangeFromPoint === 'function') {
    const cr = d.caretRangeFromPoint(x, y)
    if (cr) {
      node = cr.startContainer
      off = cr.startOffset
    }
  }
  if (!node) return null
  return domToSource(root, src, node, off)
}

/** 源码区间在屏幕上的矩形（跨块选择的高亮用）。 */
export function sourceRangeRects(
  root: HTMLElement,
  src: string,
  start: number,
  end: number,
): DOMRect[] {
  if (end < start) [start, end] = [end, start]
  const a = sourceToDom(root, src, start)
  const b = sourceToDom(root, src, end)
  if (!a || !b) return []
  const range = document.createRange()
  try {
    range.setStart(a.node, a.off)
    range.setEnd(b.node, b.off)
  } catch {
    return []
  }
  return [...range.getClientRects()]
}

/** 源码偏移处的光标屏幕矩形。 */
export function caretRect(
  root: HTMLElement,
  src: string,
  offset: number,
  /** Espaces qui finissent le bloc, comptées par l'appelant (le champ de saisie a le texte à jour) : le curseur est posé après le dernier caractère affiché. */
  trailing?: number,
): DOMRect | null {
  let pos = sourceToDom(root, src, offset)
  if (trailing !== undefined) {
    const last = lastTextOf(root)
    if (last) pos = { node: last, off: last.length, pad: trailing }
  }
  if (!pos) return blankRect(root, offset)
  // Espaces qui finissent le dernier texte du bloc : le navigateur les laisse pendre au bout de
  // la ligne et rend le curseur avant eux. Il est posé au bord du dernier caractère, puis décalé.
  const hang = /[ \t]+$/.exec(pos.node.data.slice(0, pos.off))
  if (hang && pos.off === pos.node.length && lastTextOf(root) === pos.node) {
    pos.off -= hang[0].length
    pos.pad = (pos.pad ?? 0) + hang[0].length
  }
  const range = document.createRange()
  try {
    range.setStart(pos.node, pos.off)
    range.collapse(true)
  } catch {
    return null
  }
  let rect = range.getBoundingClientRect()
  if (!rect || rect.height === 0) {
    const rs = range.getClientRects()
    if (rs.length) rect = rs[0]
  }
  if (pos.pad && rect && rect.height > 0) {
    // Espaces finales : la pose se fait au bord droit du dernier caractère.
    const w = spacesWidth(pos.node.parentElement, pos.pad)
    rect = new DOMRect(rect.left + w, rect.top, rect.width, rect.height)
  }
  // Juste avant l'espace où une ligne se replie, WebKit ne rend aucun rectangle (0,0,0,0) :
  // l'espace n'appartient à aucune des deux lignes. Le curseur se dessinait alors hors de la
  // vue, et Origine/Fin ne trouvaient plus sa ligne. Il se pose au bord du caractère voisin.
  if (!rect || rect.height === 0) rect = besideRect(pos) ?? rect
  return rect
}

/**
 * Ligne vide (`.md-blank`) : aucun texte où poser le curseur, il prend la place du `<br>`, à la
 * hauteur du texte d'une ligne, décalé des espaces que porte la ligne avant `offset`.
 */
function blankRect(root: HTMLElement, offset: number): DOMRect | null {
  const p = root.querySelector<HTMLElement>(':scope > .md-blank')
  if (!p) return null
  const br = p.querySelector('br')?.getBoundingClientRect()
  const r = br?.height ? br : p.getBoundingClientRect()
  if (!r.height) return null
  return new DOMRect(r.left + (offset ? spacesWidth(p, offset) : 0), r.top, 0, r.height)
}

/** Largeur de `n` espaces dans la police de `el`, mesurée sur une copie invisible dans `el` même. */
function spacesWidth(el: Element | null, n: number): number {
  if (!el) return 4 * n
  const probe = document.createElement('span')
  probe.textContent = ' '.repeat(n)
  probe.style.cssText = 'white-space:pre;position:absolute;visibility:hidden;pointer-events:none'
  el.appendChild(probe)
  const w = probe.getBoundingClientRect().width
  probe.remove()
  return w || 4 * n
}

/** Dernier texte non vide du bloc. */
function lastTextOf(root: HTMLElement): Text | null {
  const all = visibleTextNodes(root)
  return all.length ? all[all.length - 1] : null
}

/** Bord droit du caractère avant `pos`, à défaut bord gauche de celui d'après, ou null. */
function besideRect(pos: DomPos): DOMRect | null {
  const range = document.createRange()
  if (pos.off > 0) {
    range.setStart(pos.node, pos.off - 1)
    range.setEnd(pos.node, pos.off)
    const rs = range.getClientRects()
    const r = rs[rs.length - 1]
    if (r && r.height > 0) return new DOMRect(r.right, r.top, 0, r.height)
  }
  if (pos.off < pos.node.length) {
    range.setStart(pos.node, pos.off)
    range.setEnd(pos.node, pos.off + 1)
    const r = range.getClientRects()[0]
    if (r && r.height > 0) return new DOMRect(r.left, r.top, 0, r.height)
  }
  return null
}
