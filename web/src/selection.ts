/**
 * Unités de sélection à la souris, calculées sur la source du bloc : le mot (double clic) et le
 * paragraphe (triple clic), comme dans Typora. Fonctions pures, testées par
 * `web/test/selection.test.mjs`.
 */

const words = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null

/**
 * Le mot qui touche l'offset `i` de `text` : `[début, fin)`. Le clic tombe sur une frontière de
 * caractère, souvent juste après le mot : le mot qui finit en `i` passe avant l'espace ou la
 * ponctuation qui commence en `i`. Les marques Markdown (`**`, `` ` ``, `[`) n'en font pas partie.
 */
export function wordAt(text: string, i: number): [number, number] {
  if (!text) return [0, 0]
  i = Math.max(0, Math.min(i, text.length))
  if (words) {
    const segs = words.segment(text)
    let hit = i < text.length ? segs.containing(i) : undefined
    if (i > 0 && !hit?.isWordLike) {
      const prev = segs.containing(i - 1)
      if (prev?.isWordLike || !hit) hit = prev
    }
    return hit ? [hit.index, hit.index + hit.segment.length] : [i, i]
  }
  const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}_]/u.test(c)
  let s = i
  if (!isWord(text[s]) && isWord(text[s - 1])) s--
  if (!isWord(text[s])) return [i, i]
  let e = s
  while (s > 0 && isWord(text[s - 1])) s--
  while (e < text.length && isWord(text[e])) e++
  return [s, e]
}

/**
 * Le texte propre d'un paragraphe dans `src.slice(s, e)` (intervalle `data-src` de l'élément
 * `tag`) : sans le marqueur d'un point de liste ni sa case à cocher, sans les `#` ou le
 * soulignement d'un titre, sans les blancs autour. `cut` arrête un point de liste devant sa
 * sous-liste.
 */
export function paragraphRange(tag: string, src: string, s: number, e: number, cut = e): [number, number] {
  e = Math.min(e, cut)
  let text = src.slice(s, e)
  let head = 0
  if (tag === 'LI') {
    head = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]+\[[ xX]\](?=[ \t]|$))?[ \t]*/.exec(text)![0].length
  } else if (/^H[1-6]$/.test(tag)) {
    const setext = /\r?\n[ \t]*(?:=+|-+)[ \t]*(?:\r?\n)?$/.exec(text)
    if (setext) text = text.slice(0, setext.index)
    else {
      head = /^ {0,3}#{0,6}[ \t]*/.exec(text)![0].length
      text = text.replace(/(?:[ \t]+#+)?[ \t]*(?:\r?\n)?$/, '')
    }
  }
  head += /^\s*/.exec(text.slice(head))![0].length
  const tail = /\s*$/.exec(text.slice(head))![0].length
  return [s + head, s + Math.max(head, text.length - tail)]
}
