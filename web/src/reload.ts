/**
 * Bloc actif et curseur d'un onglet : où les retrouver une fois le diff d'un rechargement
 * appliqué, et ce que doit tenir le proxy quand le bloc actif est rétabli.
 *
 * Pur, sans DOM ni import : `web/test/reload.test.mjs` le teste directement sous Node.
 */

/**
 * Rétablissement du bloc actif `index` dont la source vient d'être relue (`null` : bloc disparu).
 * - `activate` : bloc monté, `activateBlock` place le proxy et le curseur ;
 * - `hold` : bloc non monté, `activateBlock` ne ferait rien, mais le proxy doit quand même tenir
 *   cette source : sinon il garde le texte de l'onglet quitté et la frappe suivante, calculée
 *   contre la source du bloc actif, réécrirait le bloc avec l'autre texte ;
 * - `none` : plus de bloc actif, proxy vidé.
 */
export type Arrival =
  | { kind: 'activate'; source: string }
  | { kind: 'hold'; source: string }
  | { kind: 'none' }

export function arrival(index: number, src: string | null, mounted: boolean): Arrival {
  if (index < 0 || src === null) return { kind: 'none' }
  return mounted ? { kind: 'activate', source: src } : { kind: 'hold', source: src }
}

/** Les champs d'`EditOut` qui décrivent la fenêtre réindexée par le rechargement. */
export type ReloadWindow = {
  block_count: number
  win_from: number
  win_old_len: number
  win_new_len: number
  full: boolean
}

/**
 * - `none` : pas de bloc actif, ou plus aucun bloc ;
 * - `same` : bloc avant la fenêtre, index et source inchangés ;
 * - `shift` : bloc après la fenêtre, source inchangée, index décalé ;
 * - `refetch` : bloc dans la fenêtre (ou document reconstruit), source à relire.
 */
export type ActiveRemap =
  | { kind: 'none' }
  | { kind: 'same'; index: number }
  | { kind: 'shift'; index: number }
  | { kind: 'refetch'; index: number }

export function remapActive(active: number, out: ReloadWindow): ActiveRemap {
  if (active < 0) return { kind: 'none' }
  if (!out.full) {
    if (active < out.win_from) return { kind: 'same', index: active }
    if (active >= out.win_from + out.win_old_len) {
      return { kind: 'shift', index: active + out.win_new_len - out.win_old_len }
    }
  }
  if (out.block_count <= 0) return { kind: 'none' }
  return { kind: 'refetch', index: Math.min(active, out.block_count - 1) }
}

/**
 * Position du curseur dans la nouvelle source d'un bloc : avant la partie modifiée il ne
 * bouge pas, après elle il suit le texte, dedans il reste à sa place, borné à la partie
 * modifiée.
 */
export function remapCaret(before: string, after: string, caret: number): number {
  const max = Math.min(before.length, after.length)
  let head = 0
  while (head < max && before.charCodeAt(head) === after.charCodeAt(head)) head++
  let tail = 0
  while (
    tail < max - head &&
    before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)
  ) {
    tail++
  }
  if (caret <= head) return Math.max(0, Math.min(caret, after.length))
  if (caret >= before.length - tail) {
    return Math.max(0, Math.min(after.length, caret + after.length - before.length))
  }
  return Math.max(head, Math.min(caret, after.length - tail))
}
