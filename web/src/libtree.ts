/** Arbre de la bibliothèque, construit sur les chemins relatifs des notes, et dossiers dépliés. */

export type DirNode<T> = {
  name: string
  /** Chemin relatif du dossier, séparé par `/` ; vide à la racine. */
  rel: string
  dirs: DirNode<T>[]
  notes: T[]
  /** Notes du dossier et de ses descendants. */
  count: number
}

export function baseName(rel: string): string {
  return rel.slice(rel.lastIndexOf('/') + 1)
}

export function dirName(rel: string): string {
  return rel.slice(0, Math.max(rel.lastIndexOf('/'), 0))
}

/** Dossiers qui mènent à `rel`, du plus haut au plus profond. */
export function ancestors(rel: string): string[] {
  const parts = rel.split('/')
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'))
}

/** Les notes gardent l'ordre reçu (par date) ; les dossiers sont triés par nom. */
export function buildTree<T extends { rel: string }>(notes: readonly T[]): DirNode<T> {
  const node = (rel: string): DirNode<T> => ({ name: baseName(rel), rel, dirs: [], notes: [], count: 0 })
  const root = node('')
  const byRel = new Map([['', root]])
  for (const note of notes) {
    let dir = root
    dir.count++
    for (const rel of ancestors(note.rel)) {
      let next = byRel.get(rel)
      if (!next) {
        next = node(rel)
        byRel.set(rel, next)
        dir.dirs.push(next)
      }
      dir = next
      dir.count++
    }
    dir.notes.push(note)
  }
  for (const dir of byRel.values()) {
    dir.dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }))
  }
  return root
}

/** Valeur stockée : `{ "<racine>": ["doc", "doc/sub"] }`. Illisible, elle est oubliée. */
function parseStore(raw: string | null): Record<string, unknown> {
  try {
    const data: unknown = JSON.parse(raw ?? '{}')
    return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export function readExpanded(raw: string | null, root: string): string[] {
  const list = parseStore(raw)[root]
  return Array.isArray(list) ? list.filter((rel): rel is string => typeof rel === 'string') : []
}

/** La racine écrite passe en dernier : au-delà de `max`, la plus ancienne écriture sort. */
export function writeExpanded(raw: string | null, root: string, rels: readonly string[], max = 30): string {
  const store = parseStore(raw)
  delete store[root]
  store[root] = rels
  const roots = Object.keys(store)
  for (const old of roots.slice(0, Math.max(roots.length - max, 0))) delete store[old]
  return JSON.stringify(store)
}
