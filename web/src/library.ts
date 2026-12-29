/** 笔记库：全部笔记 / 无标签 / 星标 / 标签。正文仍由编辑器打开。 */

import { fuzzyRank } from './fuzzy'
import { locale, t } from './i18n'
import { ancestors, baseName, dirName, mergeByPath, missing, readExpanded, rows, writeExpanded } from './libtree'

/** Dossiers dépliés, mémorisés par racine. */
const EXPANDED_KEY = 'typocraft.lib.expanded'

/** Lectures de dossiers menées de front : le disque peut être lent (réseau, `~`). */
const MAX_IN_FLIGHT = 2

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

/** Un dossier de la bibliothèque lu au dépliage (`list_dir`), sans ses sous-dossiers. */
export type DirListing = {
  root: string
  origin: 'session' | 'document' | 'launch'
  /** Celui de la demande, `''` pour la racine. */
  rel: string
  /** Chemin relatif du document de l'onglet, `''` s'il n'est pas sous la racine. */
  doc_rel: string
  dirs: { name: string; rel: string }[]
  notes: NoteCard[]
  truncated: boolean
}

/** Un dossier épinglé (`list_favorites`) ; `active` : ouvert pour la session, `shown` : affiché. */
export type Favorite = {
  name: string
  path: string
  active: boolean
  shown: boolean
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
  /** Lecture d'un dossier déplié ; `null` s'il ne se lit pas. */
  onListDir: (rel: string) => Promise<DirListing | null>
  onCreate: () => void
  onTrash: () => void
  onTags: (note: NoteCard, tags: string[]) => void
  /** Dossier de l'arbre à épingler, `''` pour la racine affichée. */
  onPinFolder: (rel: string) => void
  /** Épingle un dossier choisi par le dialogue natif. */
  onPickFavorite: () => void
  /** Favori désigné par son rang : le chemin reste du côté de Rust. */
  onOpenFavorite: (index: number) => void
  /** `path` : le chemin affiché à ce rang, que Rust compare avant de retirer. */
  onRemoveFavorite: (index: number, path: string, active: boolean) => void
  onLeaveFavorite: () => void
}

/** Punaise tracée : ni emoji ni police d'icônes. */
const PIN_ICON =
  '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 2.5h5l-.6 4.2 2.3 2.8H3.8l2.3-2.8zM8 9.5v4.5"/></svg>'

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
      <div class="lib-filter-row"><input id="lib-filter" class="lib-filter" type="text" spellcheck="false" autocomplete="off"></div>
      <div id="lib-favs">
        <div class="lib-favs-head">
          <span>${t.favTitle}</span>
          <button type="button" id="lib-fav-root" class="lib-fav-tool" hidden>${PIN_ICON}</button>
          <button type="button" id="lib-fav-add" class="lib-fav-tool" title="${t.favAdd}" aria-label="${t.favAdd}">+</button>
        </div>
        <div id="lib-fav-rows"></div>
        <button type="button" id="lib-fav-back" hidden>${t.favBack}</button>
      </div>
      <div id="lib-tags" class="lib-tags"></div>
      <div id="lib-cards"></div>
    </section>
  `
  const nav = el.querySelector<HTMLElement>('#lib-nav')!
  const title = el.querySelector<HTMLElement>('#lib-title')!
  const cards = el.querySelector<HTMLElement>('#lib-cards')!
  const tagRow = el.querySelector<HTMLElement>('#lib-tags')!
  el.querySelector('#lib-new')!.addEventListener('click', () => h.onCreate())
  const favRows = el.querySelector<HTMLElement>('#lib-fav-rows')!
  const favRoot = el.querySelector<HTMLButtonElement>('#lib-fav-root')!
  const favBack = el.querySelector<HTMLButtonElement>('#lib-fav-back')!
  el.querySelector('#lib-fav-add')!.addEventListener('click', () => h.onPickFavorite())
  favRoot.addEventListener('click', () => h.onPinFolder(''))
  favBack.addEventListener('click', () => h.onLeaveFavorite())
  // Le champ est hors de `#lib-cards` : `paint` ne le recrée pas, il garde saisie et focus.
  const search = el.querySelector<HTMLInputElement>('#lib-filter')!
  const searchRow = search.parentElement!
  search.placeholder = t.libFilter
  search.setAttribute('aria-label', t.libFilter)

  let notes: NoteCard[] = []
  /** L'index de la racine est arrivé : avant, ni compteur ni liste annoncée vide. */
  let indexed = false
  /** L'index n'a pas tout parcouru. */
  let truncated = false
  /** Chemins récents, du plus récent au plus ancien : indépendants du dossier de notes. */
  let recent: string[] = []
  let root = ''
  let active = ''
  let favorites: Favorite[] = []
  let filter: LibraryFilter = { kind: 'all' }
  let expanded = new Set<string>()
  /** Dossiers lus, par chemin relatif ; affichés tels quels pendant qu'ils sont relus. */
  const cache = new Map<string, DirListing>()
  /** Dossiers lus et pas invalidés depuis. */
  const fresh = new Set<string>()
  /** Dossiers en cours de lecture. */
  const pending = new Set<string>()
  /** Lectures non revenues, celles d'une ancienne racine comprises. */
  let inFlight = 0
  /** Chemin relatif du document de l'onglet, donné avec la liste de la racine. */
  let docRel = ''
  /** Document dont les dossiers ont déjà été dépliés : un dossier replié à la main le reste. */
  let revealed = ''
  /** Saisie du filtre ; non vide, la catégorie courante est classée par score. */
  let query = ''
  /** Ouverture du premier résultat du filtre, pour Entrée. */
  let openFirst: (() => void) | null = null

  const persist = () => {
    try {
      localStorage.setItem(EXPANDED_KEY, writeExpanded(localStorage.getItem(EXPANDED_KEY), root, [...expanded]))
    } catch {
      // Stockage refusé ou plein : l'arbre reste déplié pour la session.
    }
  }

  const reveal = () => {
    if (!docRel || active === revealed) return
    for (const rel of ancestors(docRel)) expanded.add(rel)
    revealed = active
    persist()
  }

  const load = () => {
    for (const rel of missing(cache, expanded, fresh)) {
      if (inFlight >= MAX_IN_FLIGHT) return
      if (pending.has(rel)) continue
      pending.add(rel)
      inFlight++
      const asked = root
      void h.onListDir(rel).then((listing) => {
        inFlight--
        // Racine changée entre-temps : `pending` a déjà été vidé.
        if (asked !== root) {
          load()
          return
        }
        pending.delete(rel)
        if (listing && listing.root === root) {
          setDir(listing)
          return
        }
        expanded.delete(rel)
        cache.delete(rel)
        persist()
        load()
        paint()
      })
    }
  }

  const setDir = (listing: DirListing) => {
    if (listing.root !== root) return
    cache.set(listing.rel, listing)
    fresh.add(listing.rel)
    if (listing.rel === '') {
      docRel = listing.doc_rel
      // La racine arrive à chaque rafraîchissement : seul le chemin du document est relu avec elle.
      for (const rel of ancestors(docRel)) fresh.delete(rel)
      reveal()
    }
    load()
    paint()
  }

  /** L'index, complété des notes des dossiers lus qu'il n'a pas atteintes. */
  let known: NoteCard[] = []

  const filtered = (): NoteCard[] => {
    const current = filter
    if (current.kind === 'starred') return known.filter((n) => n.starred)
    if (current.kind === 'untagged') return known.filter((n) => n.tags.length === 0)
    if (current.kind === 'tag') return known.filter((n) => n.tags.includes(current.tag))
    return known
  }

  const paint = () => {
    const current = filter
    known = mergeByPath(notes, ...[...cache.values()].map((l) => l.notes))
    const tags = [...new Set(known.flatMap((n) => n.tags))].sort((a, b) => a.localeCompare(b, locale))
    /** Compteur tiré de l'index ; `partial` : un index tronqué n'en donne qu'un minimum. */
    const tally = (count: number, partial = false) => (!indexed ? '' : partial && truncated ? `${count}+` : `${count}`)
    nav.replaceChildren()
    const addBtn = (label: string, count: string, on: boolean, click: () => void) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'lib-nav-btn' + (on ? ' on' : '')
      b.innerHTML = `<span>${label}</span><em>${count}</em>`
      b.onclick = click
      nav.appendChild(b)
    }
    if (!root) {
      // Les récents ne dépendent pas du dossier de notes : accessibles même sans bibliothèque.
      addBtn(t.libRecent, `${recent.length}`, filter.kind === 'recent', () => setFilter({ kind: 'recent' }))
    } else {
      addBtn(t.libAll, tally(known.length, true), filter.kind === 'all', () => setFilter({ kind: 'all' }))
      addBtn(
        t.libUntagged,
        tally(known.filter((n) => n.tags.length === 0).length, true),
        filter.kind === 'untagged',
        () => setFilter({ kind: 'untagged' }),
      )
      addBtn(
        t.libStarred,
        tally(known.filter((n) => n.starred).length),
        filter.kind === 'starred',
        () => setFilter({ kind: 'starred' }),
      )
      addBtn(t.libRecent, `${recent.length}`, filter.kind === 'recent', () => setFilter({ kind: 'recent' }))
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
            tally(known.filter((n) => n.tags.includes(tag)).length),
            current.kind === 'tag' && current.tag === tag,
            () => setFilter({ kind: 'tag', tag }),
          )
        }
      }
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

    searchRow.hidden = !root && current.kind !== 'recent'
    openFirst = null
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
    if (query) {
      paintMatches(list)
      paintPartial()
      paintTags()
      return
    }
    if (filter.kind === 'all') paintTree()
    else {
      if (list.length === 0 && indexed) paintEmpty(known.length === 0 ? t.libNoFile : t.libNoNote)
      for (const note of list) cards.appendChild(cardRow(note, 0, true))
      paintPartial()
    }
    paintTags()
  }

  const paintPartial = () => {
    if (!truncated) return
    const p = document.createElement('p')
    p.className = 'lib-partial'
    p.textContent = t.libPartial
    cards.appendChild(p)
  }

  const paintEmpty = (text: string): HTMLParagraphElement => {
    const p = document.createElement('p')
    p.className = 'lib-empty'
    p.textContent = text
    cards.appendChild(p)
    return p
  }

  /** Résultats du filtre : à plat, dossiers repliés compris, 200 au plus. */
  const paintMatches = (list: NoteCard[]) => {
    const found = fuzzyRank(query, list, (n) => ({ name: baseName(n.rel), rel: n.rel })).slice(0, 200)
    if (found.length === 0) {
      if (indexed) paintEmpty(t.libNoMatch)
      return
    }
    openFirst = () => h.onOpen(found[0].path)
    for (const note of found) cards.appendChild(cardRow(note, 0, true))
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

  /** L'arbre des dossiers lus ; un dossier replié ne rend pas son contenu. */
  const paintTree = () => {
    for (const item of rows<NoteCard>(cache, expanded)) {
      if (item.kind === 'note') {
        cards.appendChild(cardRow(item.note, item.depth, false))
      } else if (item.kind === 'empty') {
        paintEmpty(t.libNoFile).style.paddingLeft = indent(item.depth)
      } else if (item.kind === 'loading') {
        const wait = document.createElement('div')
        wait.className = 'lib-dir-loading'
        wait.style.paddingLeft = indent(item.depth)
        cards.appendChild(wait)
      } else {
        const row = document.createElement('button')
        row.type = 'button'
        row.className = 'lib-dir'
        row.setAttribute('aria-expanded', String(item.open))
        row.style.paddingLeft = indent(item.depth)
        row.innerHTML = `<span class="lib-dir-arrow"></span><span class="lib-dir-name"></span>`
        row.querySelector('.lib-dir-name')!.textContent = item.name
        const pin = document.createElement('span')
        pin.className = 'lib-dir-pin'
        pin.innerHTML = PIN_ICON
        pin.title = t.favPinDir
        pin.onclick = (e) => {
          e.stopPropagation()
          h.onPinFolder(item.rel)
        }
        row.appendChild(pin)
        row.onclick = () => {
          // Redéplier relit le dossier.
          if (!expanded.delete(item.rel)) {
            expanded.add(item.rel)
            fresh.delete(item.rel)
          }
          persist()
          load()
          paint()
        }
        cards.appendChild(row)
      }
    }
  }

  /** Section des dossiers favoris, hors de `#lib-cards` : visible même sans dossier lisible. */
  const paintFavorites = () => {
    favRoot.hidden = !root || favorites.some((f) => f.shown)
    favRoot.title = t.favPinRoot(fileName(root))
    favRoot.setAttribute('aria-label', favRoot.title)
    favBack.hidden = !favorites.some((f) => f.active)
    favRows.replaceChildren()
    favorites.forEach((fav, index) => {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'lib-fav' + (fav.active ? ' on' : '')
      row.title = fav.path
      row.setAttribute('aria-current', String(fav.active))
      row.innerHTML = `<span class="lib-fav-name"></span><span class="lib-fav-drop">×</span>`
      row.querySelector('.lib-fav-name')!.textContent = fav.name
      const drop = row.querySelector<HTMLElement>('.lib-fav-drop')!
      drop.title = t.favRemove
      drop.onclick = (e) => {
        e.stopPropagation()
        // La liste se repeint avant le second clic d'un double clic, qui viserait le favori remonté.
        if (e.detail > 1) return
        h.onRemoveFavorite(index, fav.path, fav.active)
      }
      // Un second clic sur le favori ouvert revient au dossier du document.
      row.onclick = () => (fav.active ? h.onLeaveFavorite() : h.onOpenFavorite(index))
      favRows.appendChild(row)
    })
  }

  /** Liste des récents : nom du fichier, puis son dossier en discret. Pas de tags ni de favori. */
  const paintRecent = () => {
    tagRow.replaceChildren()
    tagRow.hidden = true
    if (recent.length === 0) {
      paintEmpty(t.appRecentEmpty)
      return
    }
    // Le rang d'origine suit chaque chemin : c'est lui qu'attend `onOpenRecent`.
    const entries = recent.map((path, index) => ({ path, index }))
    const found = fuzzyRank(query, entries, ({ path }) => ({ name: fileName(path), rel: path.replace(/\\/g, '/') }))
    if (found.length === 0) {
      paintEmpty(t.libNoMatch)
      return
    }
    if (query) openFirst = () => h.onOpenRecent(found[0].index)
    for (const { path, index } of found) {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'lib-card' + (path === active ? ' on' : '')
      row.title = path
      row.innerHTML = `<span class="lib-card-title"></span><span class="lib-card-meta"></span>`
      row.querySelector('.lib-card-title')!.textContent = fileName(path)
      row.querySelector('.lib-card-meta')!.textContent = path.replace(/[\\/][^\\/]*$/, '')
      row.onclick = () => h.onOpenRecent(index)
      cards.appendChild(row)
    }
  }

  const paintTags = () => {
    tagRow.replaceChildren()
    const cur = known.find((n) => n.path === active)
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

  const clearSearch = () => {
    search.value = ''
    query = ''
    paint()
  }

  search.addEventListener('input', () => {
    query = search.value.trim()
    paint()
    cards.scrollTop = 0
  })
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && openFirst) {
      e.preventDefault()
      const open = openFirst
      open()
      clearSearch()
    } else if (e.key === 'Escape' && search.value) {
      // Sans quoi Échap fermerait aussi un panneau ou quitterait le plein écran.
      e.preventDefault()
      e.stopPropagation()
      clearSearch()
    }
  })

  return {
    el,
    setOpen(on: boolean) {
      el.hidden = !on
    },
    setRoot(path: string) {
      if (path !== root) {
        root = path
        // L'index de l'ancienne racine ne vaut plus ; le nouveau arrive après l'arbre.
        notes = []
        indexed = false
        truncated = false
        cache.clear()
        fresh.clear()
        pending.clear()
        docRel = ''
        expanded = new Set(readExpanded(localStorage.getItem(EXPANDED_KEY), root))
        revealed = ''
      }
      paintFavorites()
      paint()
    },
    setDir,
    setFavorites(next: Favorite[]) {
      favorites = next
      paintFavorites()
    },
    setRecent(next: string[]) {
      recent = next
      paint()
    },
    /** Index récursif : filtre, catégories et compteurs, pas l'arbre. */
    setNotes(next: NoteCard[], cut = false) {
      notes = next
      indexed = true
      truncated = cut
      paint()
    },
    setActive(path: string) {
      active = path
      // Sous une racine de session, changer d'onglet ne relit rien : le chemin vient de la note connue.
      const note = known.find((n) => n.path === path)
      if (note) {
        docRel = note.rel
        reveal()
        load()
      }
      paint()
    },
    /** La note a changé : les dossiers qui mènent à elle seront relus au prochain rafraîchissement. */
    touch(rel: string) {
      for (const dir of ancestors(rel)) fresh.delete(dir)
    },
    getNotes(): NoteCard[] {
      return notes
    },
    titleOf(path: string): string {
      return known.find((n) => n.path === path)?.title ?? ''
    },
  }
}

/** Retrait d'une ligne de l'arbre selon sa profondeur. */
function indent(depth: number): string {
  return `${8 + depth * 14}px`
}

function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() || path
}

function fmt(ms: number): string {
  return new Date(ms).toLocaleString(locale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}
