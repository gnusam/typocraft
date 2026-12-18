// format.ts : la mise en forme en ligne (gras, italique, barré, code, lien) calculée sur le texte
// d'un champ et sa sélection. Fonctions pures : main.ts applique le résultat au champ.
//
// Lancement des tests : npm test (Node >= 22.6), sans dépendance.

export type InlineFormat = 'bold' | 'italic' | 'strike' | 'code' | 'link'

/** Texte du champ après la commande, avec la sélection à y poser (début, fin). */
export type FormatResult = { value: string; start: number; end: number }

const MARKS: Record<Exclude<InlineFormat, 'link'>, string> = {
  bold: '**',
  italic: '*',
  strike: '~~',
  code: '`',
}

/** Le caractère voisin prolonge-t-il la marque (`*` collé à `**` : c'est du gras, pas de l'italique) ? */
function extendsMark(ch: string | undefined, mark: string): boolean {
  return mark.length === 1 && ch === mark
}

/**
 * Applique ou retire une marque autour de la sélection [s, e). Sélection vide : la paire de marques
 * est posée avec le curseur entre les deux, ou retirée si le curseur y est déjà. Sélection pleine :
 * les espaces de ses bords restent dehors (une marque collée à une espace n'est pas du Markdown),
 * puis les marques sont retirées si elles entourent déjà le texte (dedans ou dehors) et posées sinon.
 * Le curseur finit après la marque fermante, pour continuer à écrire.
 */
export function toggleInline(value: string, s: number, e: number, fmt: InlineFormat): FormatResult {
  if (fmt === 'link') return makeLink(value, s, e)
  const mark = MARKS[fmt]
  const n = mark.length
  if (s > e) [s, e] = [e, s]

  if (s === e) {
    const around = value.slice(s - n, s) === mark && value.slice(e, e + n) === mark
    if (around && !extendsMark(value[s - n - 1], mark) && !extendsMark(value[e + n], mark)) {
      return { value: value.slice(0, s - n) + value.slice(e + n), start: s - n, end: s - n }
    }
    return { value: value.slice(0, s) + mark + mark + value.slice(e), start: s + n, end: s + n }
  }

  // Les espaces de bord restent hors des marques.
  while (s < e && /\s/.test(value[s])) s++
  while (e > s && /\s/.test(value[e - 1])) e--
  if (s === e) return { value, start: s, end: e }

  const inner = value.slice(s, e)
  // Marques déjà dans la sélection : `**texte**` sélectionné en entier.
  if (
    inner.length >= 2 * n + 1 &&
    inner.startsWith(mark) &&
    inner.endsWith(mark) &&
    !extendsMark(inner[n], mark) &&
    !extendsMark(inner[inner.length - n - 1], mark)
  ) {
    const bare = inner.slice(n, inner.length - n)
    return { value: value.slice(0, s) + bare + value.slice(e), start: s + bare.length, end: s + bare.length }
  }
  // Marques juste autour de la sélection : `**` `texte` `**`.
  if (
    value.slice(s - n, s) === mark &&
    value.slice(e, e + n) === mark &&
    !extendsMark(value[s - n - 1], mark) &&
    !extendsMark(value[e + n], mark)
  ) {
    const at = s - n + inner.length
    return { value: value.slice(0, s - n) + inner + value.slice(e + n), start: at, end: at }
  }
  const at = e + 2 * n
  return { value: value.slice(0, s) + mark + inner + mark + value.slice(e), start: at, end: at }
}

/** `[texte](url)` : l'adresse est sélectionnée, prête à être remplacée ; sans texte, le curseur est entre crochets. */
function makeLink(value: string, s: number, e: number): FormatResult {
  if (s > e) [s, e] = [e, s]
  const text = value.slice(s, e)
  const head = value.slice(0, s)
  const tail = value.slice(e)
  if (!text) return { value: `${head}[](url)${tail}`, start: s + 1, end: s + 1 }
  const urlAt = s + text.length + 3
  return { value: `${head}[${text}](url)${tail}`, start: urlAt, end: urlAt + 3 }
}
