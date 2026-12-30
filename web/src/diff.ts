/**
 * Différence entre deux sources normalisées, en offsets UTF-16. Calcul pur.
 */

/**
 * 两个字符串的差异：共同前缀 + 共同后缀，中间那段就是改动。
 *
 * 代理 textarea 的值每次只变几个字符，前后缀对齐比逐字符比对快得多。
 * 返回的 `start`/`end` 是偏移，`text` 是替换上去的内容。
 */
export function diff(
  oldS: string,
  newS: string,
  sel?: number,
): { start: number; end: number; text: string } | null {
  if (oldS === newS) return null
  // Curseur connu et rien de changé derrière lui : l'intervalle finit au curseur. Sinon le préfixe
  // commun avale un `\n` déjà là, et Rust pose le curseur après lui, une ligne trop bas.
  const anchored = sel !== undefined && oldS.endsWith(newS.slice(sel))
  const end = anchored ? oldS.length - (newS.length - sel) : oldS.length
  const min = Math.min(end, anchored ? sel : newS.length)
  let p = 0
  while (p < min && oldS[p] === newS[p]) p++
  p = snapPair(newS, p)
  if (anchored) return { start: p, end, text: newS.slice(p, sel) }
  let s = 0
  while (
    s < oldS.length - p &&
    s < newS.length - p &&
    oldS[oldS.length - 1 - s] === newS[newS.length - 1 - s]
  ) {
    s++
  }
  return { start: p, end: oldS.length - s, text: newS.slice(p, newS.length - s) }
}

/** 别把代理对（emoji）切开：偏移落在代理对中间就往前退一个。 */
function snapPair(s: string, i: number): number {
  if (i > 0 && i < s.length) {
    const c = s.charCodeAt(i - 1)
    if (c >= 0xd800 && c <= 0xdbff) return i - 1
  }
  return i
}
