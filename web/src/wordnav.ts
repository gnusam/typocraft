/**
 * Saut de mot, pour Ctrl+Gauche et Ctrl+Droite : vers l'avant, jusqu'à la fin du mot suivant ;
 * vers l'arrière, jusqu'au début du mot précédent. Un mot est une suite de lettres, de chiffres
 * et de `_` ; tout le reste, saut de ligne compris, est sauté d'abord.
 *
 * Calcul pur sur la source normalisée du bloc, en offsets UTF-16 : le pas se fait par point de
 * code, jamais au milieu d'une paire de substitution.
 */

const WORD = /[\p{L}\p{N}_]/u

/** Point de code qui commence en `pos`. */
const after = (text: string, pos: number) => String.fromCodePoint(text.codePointAt(pos)!)

/** Point de code qui finit en `pos` : deux unités UTF-16 pour une paire de substitution. */
const before = (text: string, pos: number) => {
  const pair = pos >= 2 && text.codePointAt(pos - 2)! > 0xffff
  return text.slice(pos - (pair ? 2 : 1), pos)
}

/** Offset atteint depuis `pos` dans le sens `dir`, borné à `[0, text.length]`. */
export function wordStep(text: string, pos: number, dir: -1 | 1): number {
  let at = Math.max(0, Math.min(pos, text.length))
  let inWord = false
  while (dir > 0 ? at < text.length : at > 0) {
    const ch = dir > 0 ? after(text, at) : before(text, at)
    const word = WORD.test(ch)
    if (inWord && !word) break
    inWord = word
    at += dir * ch.length
  }
  return at
}

/**
 * Ce que Retour arrière (`dir` -1) ou Suppr retire de `text` depuis le curseur `at` : un point de
 * code, ou un mot avec Ctrl. `null` au bord du texte.
 */
export function cutAt(text: string, at: number, dir: -1 | 1, word: boolean): { start: number; end: number } | null {
  if (at === (dir < 0 ? 0 : text.length)) return null
  const to = word ? wordStep(text, at, dir) : at + dir * (dir < 0 ? before(text, at) : after(text, at)).length
  return dir < 0 ? { start: to, end: at } : { start: at, end: to }
}
