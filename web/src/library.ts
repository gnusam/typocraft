/** 笔记库：全部笔记 / 无标签 / 星标 / 标签。正文仍由编辑器打开。 */

import { locale, t } from './i18n'
import { ancestors, baseName, buildTree, dirName, readExpanded, writeExpanded, type DirNode } from './libtree'

/** Dossiers dépliés, mémorisés par racine. */
const EXPANDED_KEY = 'typocraft.lib.expanded'

export type NoteCard = {
  path: string
  /** Chemin relatif au dossier de la bibliothèque, séparé par `/`. */
  rel: string
  title: string
  preview: string
  modified_ms: number
  tags: string[]
  starred: boolean
}

export type LibraryFilter =
  | { kind: 'all' }
  | { kind: 'untagged' }
  | { kind: 'starred' }
  | { kind: 'recent' }
  | { kind: 'tag'; tag: string }

type Handlers = {
  onOpen: (path: string) => void
  /** Ouverture d'un récent par son rang dans `settings.recent` (passe par `claim_recent`). */
  onOpenRecent: (index: number) => void
  onToggleStar: (note: NoteCard) => void
  onPickRoot: () => void
  onCreate: () => void
  onTrash: () => void
  onTags: (note: NoteCard, tags: string[]) => void
}

export function createLibrary(h: Handlers) {
  const el = document.createElement('aside')
  el.id = 'library'
  el.innerHTML = `
    <nav id="lib-nav" aria-label="${t.libCategories}"></nav>
    <section id="lib-list">
      <header class="lib-list-head">
        <strong id="lib-title">${t.libAllNotes}</strong>
        <button type="button" id="lib-new" class="lib-text">${t.libNew}</button>
      </header>
      <div id="lib-tags" class="lib-tags"></div>
      <div id="lib-cards"></div>
    </section>
  `
  const nav = el.querySelector<HTMLElement>('#lib-nav')!
  const title = el.querySelector<HTMLElement>('#lib-title')!
  const cards = el.querySelector<HTMLElement>('#lib-cards')!
  const tagRow = el.querySelector<HTMLElement>('#lib-tags')!
  el.querySelector('#lib-new')!.addEventListener('click', () => h.onCreate())

  let notes: NoteCard[] = []
  /** Chemins récents, du plus récent au plus ancien : indépendants du dossier de notes. */
  let recent: string[] = []
  let root = ''
  let active = ''
  let filter: LibraryFilter = { kind: 'all' }
  let expanded = new Set<string>()
  /** Document dont les dossiers ont déjà été dépliés : un dossier replié à la main le reste. */
  let revealed = ''

  const persist = () => {
    try {
      localStorage.setItem(EXPANDED_KEY, writeExpanded(localStorage.getItem(EXPANDED_KEY), root, [...expanded]))
    } catch {
      // Stockage refusé ou plein : l'arbre reste déplié pour la session.
    }
  }

  const reveal = () => {
    if (!root || active === revealed) return
    const note = notes.find((n) => n.path === active)
    if (!note) return
    for (const rel of ancestors(note.rel)) expanded.add(rel)
    revealed = active
    persist()
  }

  const filtered = (): NoteCard[] => {
    const current = filter
    if (current.kind === 'starred') return notes.filter((n) => n.starred)
    if (current.kind === 'untagged') return notes.filter((n) => n.tags.length === 0)
    if (current.kind === 'tag') return notes.filter((n) => n.tags.includes(current.tag))
    return notes
  }

  const paint = () => {
    const current = filter
    const tags = [...new Set(notes.flatMap((n) => n.tags))].sort((a, b) => a.localeCompare(b, locale))
    nav.replaceChildren()
    const addBtn = (label: string, count: number, on: boolean, click: () => void) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'lib-nav-btn' + (on ? ' on' : '')
      b.innerHTML = `<span>${label}</span><em>${count}</em>`
      b.onclick = click
      nav.appendChild(b)
    }
    if (!root) {
      const empty = document.createElement('div')
      empty.className = 'lib-empty'
      empty.innerHTML = `<p>${t.libEmptyRoot}</p>`
      const pick = document.createElement('button')
      pick.type = 'button'
      pick.className = 'lib-pick'
      pick.textContent = t.libPickRoot
      pick.onclick = () => h.onPickRoot()
      empty.appendChild(pick)
      nav.appendChild(empty)
      // Les récents ne dépendent pas du dossier de notes : accessibles même sans bibliothèque.
      addBtn(t.libRecent, recent.length, filter.kind === 'recent', () => setFilter({ kind: 'recent' }))
    } else {
      addBtn(t.libAll, notes.length, filter.kind === 'all', () => setFilter({ kind: 'all' }))
      addBtn(
        t.libUntagged,
        notes.filter((n) => n.tags.length === 0).length,
        filter.kind === 'untagged',
        () => setFilter({ kind: 'untagged' }),
      )
      addBtn(
        t.libStarred,
        notes.filter((n) => n.starred).length,
        filter.kind === 'starred',
        () => setFilter({ kind: 'starred' }),
      )
      addBtn(t.libRecent, recent.length, filter.kind === 'recent', () => setFilter({ kind: 'recent' }))
      const trash = document.createElement('button')
      trash.type = 'button'
      trash.className = 'lib-nav-btn'
      trash.innerHTML = `<span>${t.trashTitle}</span>`
      trash.onclick = () => h.onTrash()
      nav.appendChild(trash)
      if (tags.length) {
        const cap = document.createElement('p')
        cap.className = 'lib-cap'
        cap.textContent = t.libTags
        nav.appendChild(cap)
        for (const tag of tags) {
          addBtn(
            `#${tag}`,
            notes.filter((n) => n.tags.includes(tag)).length,
            current.kind === 'tag' && current.tag === tag,
            () => setFilter({ kind: 'tag', tag }),
          )
        }
      }
      const change = document.createElement('button')
      change.type = 'button'
      change.className = 'lib-nav-btn faint'
      change.textContent = t.libChangeRoot
      change.onclick = () => h.onPickRoot()
      nav.appendChild(change)
    }

    title.textContent =
      current.kind === 'all'
        ? t.libAllNotes
        : current.kind === 'untagged'
          ? t.libUntagged
          : current.kind === 'starred'
            ? t.libStarred
            : current.kind === 'recent'
              ? t.libRecent
              : `#${current.tag}`

    // La liste est reconstruite : le défilement est rendu tel quel.
    const scroll = cards.scrollTop
    cards.replaceChildren()
    try {
      paintCards()
    } finally {
      cards.scrollTop = scroll
    }
  }

  const paintCards = () => {
    if (filter.kind === 'recent') {
      paintRecent()
      return
    }
    const list = filtered()
    if (!root) {
      cards.innerHTML = ''
      tagRow.replaceChildren()
      return
    }
    if (list.length === 0) {
      const p = document.createElement('p')
      p.className = 'lib-empty'
      p.textContent = notes.length === 0 ? t.libNoFile : t.libNoNote
      cards.appendChild(p)
    }
    if (filter.kind === 'all') paintTree(buildTree(list), 0)
    else for (const note of list) cards.appendChild(cardRow(note, 0, true))
    paintTags()
  }

  /** Une carte ; `flat` : hors de l'arbre, le dossier relatif passe en méta. */
  const cardRow = (note: NoteCard, depth: number, flat: boolean): HTMLButtonElement => {
    const row = document.createElement('button')
    row.type = 'button'
    row.className = 'lib-card' + (note.path === active ? ' on' : '')
    row.title = note.title
    row.style.paddingLeft = indent(depth)
    const when = note.modified_ms ? fmt(note.modified_ms) : ''
    row.innerHTML = `<span class="lib-card-title"></span><span class="lib-card-preview"></span><span class="lib-card-meta"></span>`
    row.querySelector('.lib-card-title')!.textContent = baseName(note.rel)
    row.querySelector('.lib-card-preview')!.textContent = note.preview || t.libNoPreview
    row.querySelector('.lib-card-meta')!.textContent = [
      flat ? dirName(note.rel) : '',
      note.tags.map((tag) => `#${tag}`).join(' '),
      when,
    ]
      .filter(Boolean)
      .join('  ·  ')
    const star = document.createElement('span')
    star.className = 'lib-star' + (note.starred ? ' on' : '')
    star.textContent = note.starred ? '★' : '☆'
    star.title = note.starred ? t.libUnstar : t.libStar
    star.onclick = (e) => {
      e.stopPropagation()
      h.onToggleStar(note)
    }
    row.appendChild(star)
    row.onclick = () => h.onOpen(note.path)
    return row
  }

  /** Dossiers d'abord, puis les notes du niveau ; un dossier replié ne rend pas son contenu. */
  const paintTree = (node: DirNode<NoteCard>, depth: number) => {
    for (const dir of node.dirs) {
      const open = expanded.has(dir.rel)
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'lib-dir'
      row.setAttribute('aria-expanded', String(open))
      row.style.paddingLeft = indent(depth)
      row.innerHTML = `<span class="lib-dir-arrow"></span><span class="lib-dir-name"></span><em>${dir.count}</em>`
      row.querySelector('.lib-dir-name')!.textContent = dir.name
      row.onclick = () => {
        if (!expanded.delete(dir.rel)) expanded.add(dir.rel)
        persist()
        paint()
      }
      cards.appendChild(row)
      if (open) paintTree(dir, depth + 1)
    }
    for (const note of node.notes) cards.appendChild(cardRow(note, depth, false))
  }

  /** Liste des récents : nom du fichier, puis son dossier en discret. Pas de tags ni de favori. */
  const paintRecent = () => {
    tagRow.replaceChildren()
    tagRow.hidden = true
    if (recent.length === 0) {
      const p = document.createElement('p')
      p.className = 'lib-empty'
      p.textContent = t.appRecentEmpty
      cards.appendChild(p)
      return
    }
    recent.forEach((path, index) => {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'lib-card' + (path === active ? ' on' : '')
      row.title = path
      row.innerHTML = `<span class="lib-card-title"></span><span class="lib-card-meta"></span>`
      row.querySelector('.lib-card-title')!.textContent = path.split(/[\\/]/).filter(Boolean).pop() || path
      row.querySelector('.lib-card-meta')!.textContent = path.replace(/[\\/][^\\/]*$/, '')
      row.onclick = () => h.onOpenRecent(index)
      cards.appendChild(row)
    })
  }

  const paintTags = () => {
    tagRow.replaceChildren()
    const cur = notes.find((n) => n.path === active)
    if (!cur) {
      tagRow.hidden = true
      return
    }
    tagRow.hidden = false
    const label = document.createElement('span')
    label.className = 'lib-tag-label'
    label.textContent = t.libNoteTags
    tagRow.appendChild(label)
    for (const tag of cur.tags) {
      const chip = document.createElement('button')
      chip.type = 'button'
      chip.className = 'lib-chip'
      chip.textContent = `#${tag} ×`
      chip.onclick = () => h.onTags(cur, cur.tags.filter((t) => t !== tag))
      tagRow.appendChild(chip)
    }
    const input = document.createElement('input')
    input.className = 'lib-tag-input'
    input.placeholder = t.libAddTag
    input.onkeydown = (e) => {
      if (e.key !== 'Enter') return
      const tag = input.value.trim().replace(/^#/, '')
      if (!tag) return
      e.preventDefault()
      h.onTags(cur, [...cur.tags, tag])
    }
    tagRow.appendChild(input)
  }

  const setFilter = (next: LibraryFilter) => {
    filter = next
    paint()
    cards.scrollTop = 0
  }

  return {
    el,
    setOpen(on: boolean) {
      el.hidden = !on
    },
    setRoot(path: string) {
      if (path !== root) {
        root = path
        expanded = new Set(readExpanded(localStorage.getItem(EXPANDED_KEY), root))
        revealed = ''
      }
      paint()
    },
    setRecent(next: string[]) {
      recent = next
      paint()
    },
    setNotes(next: NoteCard[]) {
      notes = next
      reveal()
      paint()
    },
    setActive(path: string) {
      active = path
      reveal()
      paint()
    },
    getNotes(): NoteCard[] {
      return notes
    },
    titleOf(path: string): string {
      return notes.find((n) => n.path === path)?.title ?? ''
    },
  }
}

/** Retrait d'une ligne de l'arbre selon sa profondeur. */
function indent(depth: number): string {
  return `${8 + depth * 14}px`
}

function fmt(ms: number): string {
  return new Date(ms).toLocaleString(locale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}
