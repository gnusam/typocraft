// Panneau latéral pliable et redimensionnable (bibliothèque, plan).
// Largeur et état plié sont mémorisés par panneau dans localStorage.
// Plié, le panneau devient un rail étroit qui porte son nom à la verticale :
// un clic n'importe où sur le rail le déplie.

import { t } from './i18n'

export type SidePanelOptions = {
  /** Clé de stockage : `typocraft.side.<key>.*`. */
  key: string
  /** Nom affiché sur le rail plié. */
  label: string
  min: number
  max: number
  def: number
  /** Appelé pendant le glissement (`done` faux) et à la fin (`done` vrai). */
  onLayout: (done: boolean) => void
}

export type SidePanel = {
  readonly collapsed: boolean
  setCollapsed(on: boolean): void
  toggleCollapsed(): void
}

export function makeSidePanel(el: HTMLElement, o: SidePanelOptions): SidePanel {
  const wKey = `typocraft.side.${o.key}.w`
  const cKey = `typocraft.side.${o.key}.collapsed`
  const maxNow = (): number => Math.max(o.min, Math.min(o.max, Math.round(window.innerWidth * 0.45)))
  const clamp = (w: number): number => Math.max(o.min, Math.min(maxNow(), Math.round(w)))
  let width = clamp(Number(localStorage.getItem(wKey)) || o.def)
  let collapsed = localStorage.getItem(cKey) === '1'

  el.classList.add('side-panel')
  const setWidth = (w: number): void => {
    width = clamp(w)
    el.style.setProperty('--side-w', `${width}px`)
  }
  setWidth(width)

  const fold = document.createElement('button')
  fold.type = 'button'
  fold.className = 'side-fold'
  el.appendChild(fold)

  const rail = document.createElement('div')
  rail.className = 'side-rail'
  const railLabel = document.createElement('span')
  railLabel.textContent = o.label
  rail.appendChild(railLabel)
  rail.title = t.sideExpand
  rail.addEventListener('click', () => api.setCollapsed(false))
  el.appendChild(rail)

  const handle = document.createElement('div')
  handle.className = 'side-resize'
  handle.title = t.sideResize
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    handle.setPointerCapture(e.pointerId)
    const startX = e.clientX
    const startW = width
    el.classList.add('resizing')
    const move = (ev: PointerEvent): void => {
      setWidth(startW + ev.clientX - startX)
      o.onLayout(false)
    }
    const up = (): void => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      el.classList.remove('resizing')
      localStorage.setItem(wKey, String(width))
      o.onLayout(true)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
  })
  handle.addEventListener('dblclick', () => {
    setWidth(o.def)
    localStorage.setItem(wKey, String(width))
    o.onLayout(true)
  })
  el.appendChild(handle)

  const render = (): void => {
    el.classList.toggle('collapsed', collapsed)
    fold.textContent = collapsed ? '›' : '‹'
    fold.title = collapsed ? t.sideExpand : t.sideCollapse
    fold.setAttribute('aria-label', fold.title)
    fold.setAttribute('aria-expanded', collapsed ? 'false' : 'true')
  }
  fold.addEventListener('click', (e) => {
    e.stopPropagation()
    api.toggleCollapsed()
  })

  // Fenêtre rétrécie : la largeur mémorisée ne doit pas manger l'éditeur.
  window.addEventListener('resize', () => {
    const w = clamp(Number(localStorage.getItem(wKey)) || o.def)
    if (w !== width) setWidth(w)
  })

  const api: SidePanel = {
    get collapsed() {
      return collapsed
    },
    setCollapsed(on: boolean): void {
      if (on === collapsed) return
      collapsed = on
      localStorage.setItem(cKey, on ? '1' : '0')
      render()
      o.onLayout(true)
    },
    toggleCollapsed(): void {
      api.setCollapsed(!collapsed)
    },
  }
  render()
  return api
}
