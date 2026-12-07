/** 笔记库：全部笔记 / 无标签 / 星标 / 标签。正文仍由编辑器打开。 */

export type NoteCard = {
  path: string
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
  | { kind: 'tag'; tag: string }

type Handlers = {
  onOpen: (path: string) => void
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
    <nav id="lib-nav" aria-label="笔记分类"></nav>
    <section id="lib-list">
      <header class="lib-list-head">
        <strong id="lib-title">全部笔记</strong>
        <button type="button" id="lib-new" class="lib-text">新建</button>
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
  let root = ''
  let active = ''
  let filter: LibraryFilter = { kind: 'all' }

  const filtered = (): NoteCard[] => {
    const current = filter
    if (current.kind === 'starred') return notes.filter((n) => n.starred)
    if (current.kind === 'untagged') return notes.filter((n) => n.tags.length === 0)
    if (current.kind === 'tag') return notes.filter((n) => n.tags.includes(current.tag))
    return notes
  }

  const paint = () => {
    const current = filter
    const tags = [...new Set(notes.flatMap((n) => n.tags))].sort((a, b) => a.localeCompare(b, 'zh'))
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
      empty.innerHTML = `<p>选一个文件夹作为笔记库。里面的 Markdown 会列在这里，正文不会被改写。</p>`
      const pick = document.createElement('button')
      pick.type = 'button'
      pick.className = 'lib-pick'
      pick.textContent = '选择笔记目录'
      pick.onclick = () => h.onPickRoot()
      empty.appendChild(pick)
      nav.appendChild(empty)
    } else {
      addBtn('全部笔记', notes.length, filter.kind === 'all', () => setFilter({ kind: 'all' }))
      addBtn(
        '无标签',
        notes.filter((n) => n.tags.length === 0).length,
        filter.kind === 'untagged',
        () => setFilter({ kind: 'untagged' }),
      )
      addBtn(
        '星标',
        notes.filter((n) => n.starred).length,
        filter.kind === 'starred',
        () => setFilter({ kind: 'starred' }),
      )
      const trash = document.createElement('button')
      trash.type = 'button'
      trash.className = 'lib-nav-btn'
      trash.innerHTML = `<span>回收站</span>`
      trash.onclick = () => h.onTrash()
      nav.appendChild(trash)
      if (tags.length) {
        const cap = document.createElement('p')
        cap.className = 'lib-cap'
        cap.textContent = '标签'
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
      change.textContent = '更换目录'
      change.onclick = () => h.onPickRoot()
      nav.appendChild(change)
    }

    title.textContent =
      current.kind === 'all'
        ? '全部笔记'
        : current.kind === 'untagged'
          ? '无标签'
          : current.kind === 'starred'
            ? '星标'
            : `#${current.tag}`

    const list = filtered()
    cards.replaceChildren()
    if (!root) {
      cards.innerHTML = ''
      tagRow.replaceChildren()
      return
    }
    if (list.length === 0) {
      const p = document.createElement('p')
      p.className = 'lib-empty'
      p.textContent = notes.length === 0 ? '这个目录里还没有 Markdown。' : '这一类里没有笔记。'
      cards.appendChild(p)
    }
    for (const note of list) {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'lib-card' + (note.path === active ? ' on' : '')
      const when = note.modified_ms ? fmt(note.modified_ms) : ''
      row.innerHTML = `<span class="lib-card-title"></span><span class="lib-card-preview"></span><span class="lib-card-meta"></span>`
      row.querySelector('.lib-card-title')!.textContent = note.title
      row.querySelector('.lib-card-preview')!.textContent = note.preview || '没有更多内容'
      row.querySelector('.lib-card-meta')!.textContent = [note.tags.map((t) => `#${t}`).join(' '), when]
        .filter(Boolean)
        .join('  ·  ')
      const star = document.createElement('span')
      star.className = 'lib-star' + (note.starred ? ' on' : '')
      star.textContent = note.starred ? '★' : '☆'
      star.title = note.starred ? '取消星标' : '加星标'
      star.onclick = (e) => {
        e.stopPropagation()
        h.onToggleStar(note)
      }
      row.appendChild(star)
      row.onclick = () => h.onOpen(note.path)
      cards.appendChild(row)
    }
    paintTags()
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
    label.textContent = '这篇的标签'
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
    input.placeholder = '加标签'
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
  }

  return {
    el,
    setOpen(on: boolean) {
      el.hidden = !on
    },
    setRoot(path: string) {
      root = path
      paint()
    },
    setNotes(next: NoteCard[]) {
      notes = next
      paint()
    },
    setActive(path: string) {
      active = path
      paint()
    },
    getNotes(): NoteCard[] {
      return notes
    },
  }
}

function fmt(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
