// Langue de l'interface, fixée pour la vie de la page. Rust la résout et la pose
// avant tout script (`app/i18n.rs`) ; sans lui (vite dans un navigateur), le
// navigateur décide.

import { en } from './en'
import { es } from './es'
import { fr, type Messages } from './fr'

export type Lang = 'fr' | 'en' | 'es'

declare global {
  interface Window {
    __TYPOCRAFT_LANG__?: string
  }
}

const catalogs: Record<Lang, Messages> = { fr, en, es }
const locales: Record<Lang, string> = { fr: 'fr-FR', en: 'en-US', es: 'es-ES' }

function detect(): Lang {
  for (const tag of [window.__TYPOCRAFT_LANG__, ...navigator.languages]) {
    const code = tag?.split('-')[0].toLowerCase()
    if (code === 'fr' || code === 'en' || code === 'es') return code
  }
  return 'en'
}

export const lang: Lang = detect()
export const t: Messages = catalogs[lang]
export const locale = locales[lang]

const targets: [string, (el: Element, text: string) => void][] = [
  ['data-i18n', (el, text) => { el.textContent = text }],
  ['data-i18n-title', (el, text) => el.setAttribute('title', text)],
  ['data-i18n-aria-label', (el, text) => el.setAttribute('aria-label', text)],
  ['data-i18n-placeholder', (el, text) => el.setAttribute('placeholder', text)],
]

/** Remplit le HTML statique d'après ses attributs `data-i18n*`. */
export function applyStatic(root: ParentNode): void {
  document.documentElement.lang = lang
  for (const [attr, apply] of targets) {
    for (const el of root.querySelectorAll(`[${attr}]`)) {
      const text: unknown = t[el.getAttribute(attr) as keyof Messages]
      if (typeof text === 'string') apply(el, text)
    }
  }
}
