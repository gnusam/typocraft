/** Filtre fuzzy de la bibliothèque : le nom d'abord, le chemin à défaut, sans accents ni casse. */

export function fold(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

/** Début d'un mot : début du texte, ou juste après un séparateur. */
function boundary(text: string, i: number): boolean {
  return i === 0 || '/\\-_. '.includes(text[i - 1])
}

/** Score d'un terme sur un texte, tous deux pliés ; `null` s'il n'y est pas, même en pointillés. */
function termScore(term: string, text: string): number | null {
  const i = text.indexOf(term)
  if (i >= 0) {
    return 200 + 10 * term.length + (i === 0 ? 40 : boundary(text, i) ? 25 : 0) - Math.min(i, 30)
  }
  // Sous-séquence gloutonne : chaque caractère est cherché après le précédent.
  let score = 0
  let first = -1
  let last = -1
  for (const char of term) {
    const at = text.indexOf(char, last + 1)
    if (at < 0) return null
    score += 10 + (first >= 0 && at === last + 1 ? 8 : 0) + (boundary(text, at) ? 6 : 0)
    if (first < 0) first = at
    last = at
  }
  return score - Math.min(last - first + 1 - term.length, 40)
}

function termsOf(query: string): string[] {
  return fold(query).split(/\s+/).filter(Boolean)
}

/** Tous les termes doivent se trouver ; un terme trouvé dans le nom pèse plus que dans le chemin. */
export function fuzzyScore(query: string, name: string, rel: string): number | null {
  const foldedName = fold(name)
  const foldedRel = fold(rel)
  let total = 0
  for (const term of termsOf(query)) {
    const inName = termScore(term, foldedName)
    const score = inName !== null ? inName + 1000 : termScore(term, foldedRel)
    if (score === null) return null
    total += score
  }
  return total
}

/** Meilleur score d'abord, puis chemin le plus court, puis ordre reçu. */
export function fuzzyRank<T>(query: string, items: readonly T[], key: (item: T) => { name: string; rel: string }): T[] {
  if (termsOf(query).length === 0) return [...items]
  const found: { item: T; score: number; length: number }[] = []
  for (const item of items) {
    const { name, rel } = key(item)
    const score = fuzzyScore(query, name, rel)
    if (score !== null) found.push({ item, score, length: rel.length })
  }
  // Le tri est stable : à égalité, l'ordre d'entrée reste.
  return found.sort((a, b) => b.score - a.score || a.length - b.length).map((f) => f.item)
}
