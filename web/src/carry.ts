/**
 * Report des frappes arrivées pendant une édition qui a changé le bloc actif (Entrée, saut de ligne
 * retiré) : elles sont dans le proxy, écrites par-dessus l'ancien texte.
 *
 * Calcul pur sur les sources normalisées, en offsets UTF-16.
 */

/**
 * Reporte dans `next` (curseur `at`) ce qui a été tapé par-dessus `expect` (curseur `sel`) et a
 * donné `typed` (curseur `caret`) ; `extra` est la différence entre les deux. `null` si rien n'a
 * été tapé ou si la frappe tombe hors de `next`.
 */
export function carryTyping(
  expect: string,
  sel: number,
  typed: string,
  caret: number,
  extra: { start: number; end: number; text: string } | null,
  next: string,
  at: number,
): { text: string; caret: number } | null {
  const shift = sel - at
  if (!extra || caret < shift) return null
  // Insertion au curseur, le cas courant. La différence la place plus loin quand la lettre tapée
  // répète la suivante, or cette suivante a pu être retirée de `next`.
  const n = typed.length - expect.length
  if (n > 0 && typed.slice(0, sel) === expect.slice(0, sel) && typed.slice(sel + n) === expect.slice(sel)) {
    return { text: next.slice(0, at) + typed.slice(sel, sel + n) + next.slice(at), caret: caret - shift }
  }
  if (extra.start < shift || extra.end - shift > next.length) return null
  return { text: next.slice(0, extra.start - shift) + extra.text + next.slice(extra.end - shift), caret: caret - shift }
}
