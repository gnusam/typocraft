/**
 * Touche Entrée dans le bloc actif, comme Typora : Entrée ouvre un nouveau paragraphe (une
 * ligne vide dans la source), Maj+Entrée revient à la ligne dans le paragraphe (un `\n`,
 * affiché grâce au rendu `hardbreaks`). Une liste, une citation, un bloc de code et un tableau
 * gardent leur marque ; Entrée sur un point de liste, une ligne de citation ou une ligne de
 * tableau vides en sort.
 *
 * Calcul pur sur le texte du proxy (source normalisée du bloc). Quand le curseur finit au bout
 * du texte derrière une simple marque (`\n\n`, `\n- `, `\n>\n> `…), cette marque n'a encore
 * aucun bloc à elle : `main.ts` la garde en attente dans le proxy et ne l'envoie qu'avec la
 * première frappe. Partir sans rien taper n'écrit donc rien.
 */

/** Familles de blocs pour Entrée (`main.ts` les tire de `KIND`) ; `verbatim` : HTML, formule… */
export type EnterSort = 'paragraph' | 'heading' | 'list' | 'quote' | 'code' | 'verbatim' | 'table' | 'rule'

export type EnterPlan = {
  /** Texte du bloc à envoyer (identique au texte reçu : rien à envoyer). */
  text: string
  /** Curseur dans `text` quand il n'y a pas de marque en attente. */
  caret: number
  /** Marque en attente après `text`, curseur au bout ; '' si aucune. */
  tail: string
}

/** Une marque sans contenu : retours, retrait, `>` de citation, puce ou numéro, case de tâche. */
const TAIL = /^(?:\n[ \t]*(?:>[ \t]?)*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?)+$/
const ITEM = /^([ \t]*)([-*+]|(\d{1,9})([.)]))([ \t]+|$)(\[[ xX]\][ \t]+)?/
const QUOTE = /^[ \t]{0,3}(?:>[ \t]?)+/
const FENCE = /^[ \t]*(`{3,}|~{3,}|-{3,})[ \t]*$/
/** Devant le contenu d'une ligne : `>` de citation, puis retrait ou puce de liste. */
const LEAD = /^([ \t]{0,3}(?:>[ \t]?)*)([ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?)/
/** Ouverture d'un bloc de code clôturé (la suite peut porter la langue, sans accent grave après ```). */
const OPEN = /^(`{3,}(?=[^`]*$)|~{3,})/
/** Début de ligne qui ouvre un bloc (puce, titre, code, citation, filet, tableau) : pas une suite de paragraphe. */
const BLOCK_START = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)|#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|>|\||(?:[-*_][ \t]*){3,}$)/

/**
 * `text` : source du bloc (sans la marque en attente) ; `tail` : marque en attente ;
 * `s`/`e` : sélection dans `text + tail`. `null` : la touche ne fait rien.
 */
export function planEnter(kind: EnterSort, text: string, tail: string, s: number, e: number, shift: boolean): EnterPlan | null {
  if (s !== e) {
    if (tail) return null
    const rest = text.slice(0, s) + text.slice(e)
    return planEnter(kind, rest, '', s, s, shift) ?? { text: rest, caret: s, tail: '' }
  }
  const full = text + tail
  const next = nextFull(kind, full, s, shift)
  if (!next) return null
  const [out, caret] = next
  // Curseur au bout derrière une marque sans contenu : elle reste en attente.
  if (caret === out.length) {
    for (let i = out.indexOf('\n'); i >= 0; i = out.indexOf('\n', i + 1)) {
      if (TAIL.test(out.slice(i))) {
        const plan = { text: out.slice(0, i), caret: i, tail: out.slice(i) }
        return plan.text === text && plan.tail === tail ? null : plan
      }
    }
  }
  return out === full ? null : { text: out, caret, tail: '' }
}

/** Texte entier (`full`, marque comprise) et curseur après la touche. */
function nextFull(kind: EnterSort, full: string, c: number, shift: boolean): [string, number] | null {
  switch (kind) {
    case 'code':
    case 'verbatim':
      return inCode(kind === 'code', full, c)
    case 'table':
      return inTable(full, c)
    case 'list':
      return inFence(full, c) ?? inList(full, c, shift) ?? inParagraph(full, c, shift)
    case 'quote':
      return inFence(full, c) ?? inQuote(full, c, shift) ?? inParagraph(full, c, shift)
    case 'rule':
      return [full + '\n\n', full.length + 2]
    case 'heading':
      return inParagraph(full, c, false)
    default:
      return inParagraph(full, c, shift)
  }
}

function lineAt(full: string, c: number): { start: number; end: number } {
  const start = full.lastIndexOf('\n', c - 1) + 1
  const nl = full.indexOf('\n', c)
  return { start, end: nl < 0 ? full.length : nl }
}

function insert(full: string, at: number, text: string): [string, number] {
  return [full.slice(0, at) + text + full.slice(at), at + text.length]
}

/** Sort du bloc : la ligne `start` (vide) disparaît, un nouveau paragraphe suit. */
function leave(full: string, start: number): [string, number] {
  const out = full.slice(0, start).replace(/\n+$/, '') + '\n\n'
  return [out, out.length]
}

function inParagraph(full: string, c: number, shift: boolean): [string, number] | null {
  if (shift) return insert(full, c, '\n')
  // Les retours qui touchent le curseur sont remplacés, pas empilés : un retour simple devient
  // une ligne vide, et la marque `\n` en attente d'un Maj+Entrée devient un nouveau paragraphe.
  let left = c
  let right = c
  while (left > 0 && full[left - 1] === '\n') left--
  while (right < full.length && full[right] === '\n') right++
  // Début de paragraphe : un paragraphe vide au-dessus n'a pas d'écriture Markdown.
  if (left === 0) return null
  // Le second paragraphe commence au mot : un retrait en tête n'est pas du texte (quatre espaces
  // en feraient même du code), et le curseur y tomberait hors du nouveau bloc.
  return [full.slice(0, left) + '\n\n' + full.slice(right).replace(/^[ \t]+/, ''), left + 2]
}

function inCode(code: boolean, full: string, c: number): [string, number] {
  const { start, end } = lineAt(full, c)
  const line = full.slice(start, end)
  const atEnd = c === full.length
  // Après la clôture du bloc (ou d'un bloc HTML, d'une formule) : paragraphe suivant.
  // Sur une ligne vide en fin de bloc indenté : on en sort.
  if (atEnd && (!code || (start > 0 && FENCE.test(line)) || (start > 0 && line.trim() === ''))) {
    return line.trim() === '' && start > 0 ? leave(full, start) : [full + '\n\n', full.length + 2]
  }
  const indent = /^[ \t]*/.exec(full.slice(start, c))![0]
  return insert(full, c, '\n' + indent)
}

/**
 * Bloc de code clôturé imbriqué dans une liste ou une citation : Entrée y ajoute une ligne de
 * code, avec le `>` et le retrait de la ligne (la puce devient des espaces), comme `inCode`.
 * Ligne de clôture, curseur au bout : on n'est plus dans le code. `null` hors d'un tel bloc.
 */
function inFence(full: string, c: number): [string, number] | null {
  const lines = full.split('\n')
  const ln = full.slice(0, c).split('\n').length - 1
  let open = ''
  for (let i = 0; i <= ln; i++) {
    const [lead, quote, item] = LEAD.exec(lines[i])!
    const rest = lines[i].slice(lead.length)
    const closes = open !== '' && rest.startsWith(open) && new RegExp(`^${open[0]}*[ \\t]*$`).test(rest)
    if (i === ln) {
      const { end } = lineAt(full, c)
      const inside = open ? !(closes && c === end) : OPEN.test(rest)
      return inside ? insert(full, c, '\n' + quote + ' '.repeat(item.length)) : null
    }
    if (closes) open = ''
    else if (!open) open = OPEN.exec(rest)?.[1] ?? ''
  }
  return null
}

/** Cellules d'une ligne de tableau (barres échappées comprises dans la cellule). */
function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
}

function inTable(full: string, c: number): [string, number] {
  const lines = full.split('\n')
  const ln = full.slice(0, c).split('\n').length - 1
  const { start } = lineAt(full, c)
  if (ln >= 2 && ln === lines.length - 1 && cells(lines[ln]).every((x) => x.trim() === '')) return leave(full, start)
  // Sous l'en-tête, la nouvelle ligne va après la ligne de séparation.
  const after = Math.max(ln, 1)
  let at = 0
  for (let i = 0; i <= after; i++) at += lines[i].length + 1
  at = Math.min(at - 1, full.length)
  const n = Math.max(1, cells(lines[0]).length)
  const row = '|' + Array(n).fill('  ').join('|') + '|'
  return [full.slice(0, at) + '\n' + row + full.slice(at), at + 3]
}

function inList(full: string, c: number, shift: boolean): [string, number] | null {
  const { start, end } = lineAt(full, c)
  // Ligne du point : la ligne du curseur ou, pour une ligne de continuation, la précédente qui en a un.
  let itemStart = start
  let m = ITEM.exec(full.slice(start, end))
  while (!m && itemStart > 0) {
    itemStart = full.lastIndexOf('\n', itemStart - 2) + 1
    m = ITEM.exec(full.slice(itemStart, full.indexOf('\n', itemStart) < 0 ? full.length : full.indexOf('\n', itemStart)))
  }
  if (!m) return null
  const [head, indent, marker, num, delim, gap, task] = m
  if (shift) return insert(full, c, '\n' + ' '.repeat(indent.length + marker.length + Math.max(1, gap.length)))
  const onItem = itemStart === start
  const contentStart = start + head.length
  if (onItem && full.slice(contentStart, end).trim() === '' && end === full.length) {
    if (indent.length === 0) return leave(full, start)
    // Point imbriqué vide : il remonte d'un niveau.
    let p = start
    let parent = ''
    while (p > 0) {
      p = full.lastIndexOf('\n', p - 2) + 1
      const pm = ITEM.exec(full.slice(p))
      if (pm && pm[1].length < indent.length) {
        parent = pm[1]
        break
      }
    }
    const out = full.slice(0, start) + parent + full.slice(start + indent.length)
    return [out, out.length]
  }
  const mark = (num ? `${Number(num) + 1}${delim}` : marker) + ' ' + (task ? '[ ] ' : '')
  return insert(full, onItem ? Math.max(c, contentStart) : c, '\n' + indent + mark)
}

function inQuote(full: string, c: number, shift: boolean): [string, number] | null {
  const { start, end } = lineAt(full, c)
  // Ligne de continuation paresseuse : on reprend le préfixe de la première ligne.
  const q = QUOTE.exec(full.slice(start, end)) ?? QUOTE.exec(full)
  if (!q) return null
  const prefix = q[0]
  const bare = prefix.replace(/[ \t]+$/, '')
  if (shift) return insert(full, c, '\n' + prefix)
  const own = QUOTE.exec(full.slice(start, end))
  if (own && full.slice(start + own[0].length, end).trim() === '' && end === full.length && start > 0) {
    // Ligne vide en fin de citation : on en sort, en retirant aussi la ligne `>` qui la précède.
    let cut = start
    const prev = full.lastIndexOf('\n', start - 2) + 1
    if (/^[ \t]{0,3}(?:>[ \t]?)+$/.test(full.slice(prev, start - 1)) && prev > 0) cut = prev
    return leave(full, cut)
  }
  const at = own ? Math.max(c, start + own[0].length) : c
  // En fin de ligne, la ligne suivante du même paragraphe (paresseuse ou avec son `>`) passe dans
  // le nouveau paragraphe, comme la suite d'une ligne coupée : sinon le paragraphe vide ouvert
  // n'aurait pas de bloc, et le curseur tomberait dans le bloc suivant.
  let rest = at
  const here = full.slice(start + (own?.[0].length ?? 0), end)
  // Une ligne en retrait (code indenté, point de liste) n'est pas déplacée : le retrait y compte.
  if (full[at] === '\n' && here.trim() !== '' && !/^[ \t]/.test(here) && !BLOCK_START.test(here)) {
    const next = lineAt(full, at + 1)
    const line = full.slice(next.start, next.end)
    const lead = QUOTE.exec(line)?.[0] ?? ''
    const content = line.slice(lead.length)
    if (content.trim() !== '' && !/^[ \t]/.test(content) && !BLOCK_START.test(content)) rest = next.start + lead.length
  }
  const mid = '\n' + bare + '\n' + prefix
  const after = full.slice(rest)
  // En coupant dans la ligne, l'espace avant le reste disparaît ; en fin de ligne, rien n'est retiré.
  return [full.slice(0, at) + mid + (rest === at ? after.replace(/^[ \t]+/, '') : after), at + mid.length]
}
