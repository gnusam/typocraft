/** Arbre de la bibliothèque, chargé dossier par dossier, et dossiers dépliés. */

export type DirEntry = { name: string; rel: string }

/** Contenu direct d'un dossier lu. */
export type Listing<T> = { dirs: readonly DirEntry[]; notes: readonly T[] }

export type Row<T> =
  | { kind: 'dir'; name: string; rel: string; depth: number; open: boolean }
  | { kind: 'note'; note: T; depth: number }
  | { kind: 'empty'; depth: number }
  | { kind: 'loading'; depth: number }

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

/** Dossiers d'abord, triés par nom, puis les notes dans l'ordre reçu (par date). */
export function rows<T>(cache: ReadonlyMap<string, Listing<T>>, expanded: ReadonlySet<string>): Row<T>[] {
  const out: Row<T>[] = []
  const walk = (rel: string, depth: number) => {
    const listing = cache.get(rel)
    if (!listing) {
      out.push({ kind: 'loading', depth })
      return
    }
    const dirs = [...listing.dirs].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }))
    for (const dir of dirs) {
      const open = expanded.has(dir.rel)
      out.push({ kind: 'dir', name: dir.name, rel: dir.rel, depth, open })
      if (open) walk(dir.rel, depth + 1)
    }
    for (const note of listing.notes) out.push({ kind: 'note', note, depth })
    if (dirs.length === 0 && listing.notes.length === 0) out.push({ kind: 'empty', depth })
  }
  walk('', 0)
  return out
}

/** Dossiers ouverts et visibles qui restent à lire. */
export function missing<T>(
  cache: ReadonlyMap<string, Listing<T>>,
  expanded: ReadonlySet<string>,
  fresh: ReadonlySet<string>,
): string[] {
  const out: string[] = []
  const walk = (rel: string) => {
    for (const dir of cache.get(rel)?.dirs ?? []) {
      if (!expanded.has(dir.rel)) continue
      if (!fresh.has(dir.rel)) out.push(dir.rel)
      walk(dir.rel)
    }
  }
  walk('')
  return out
}

/** Concaténation sans doublon de chemin : le premier gagne. */
export function mergeByPath<T extends { path: string }>(...lists: readonly (readonly T[])[]): T[] {
  const byPath = new Map<string, T>()
  for (const list of lists) {
    for (const item of list) if (!byPath.has(item.path)) byPath.set(item.path, item)
  }
  return [...byPath.values()]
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
