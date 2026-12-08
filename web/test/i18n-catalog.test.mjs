// Cohérence des catalogues : `tsc` voit les clés manquantes ou en trop, pas
// l'ordre, une chaîne vide, un texte resté en français ni un paramètre perdu.
//
// Lancement : npm test (Node >= 22.6), sans dépendance.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { en } from '../src/i18n/en.ts'
import { es } from '../src/i18n/es.ts'
import { fr } from '../src/i18n/fr.ts'

/** Clés dont le texte est le même qu'en français (S3, Markdown...). */
const IDENTIQUES = ['commonOk', 'setLangFr', 'setLangEn', 'setLangEs', 'setVersionCount', 'setExport', 'readNormal', 'libTags', 'htmlNoChars', 'htmlSource', 'appChars', 'appGroupApplication', 'appZoom']

/** Arguments témoins : distincts, et sans séparateur de milliers. */
const temoins = (f) => Array.from({ length: f.length }, (_, i) => 41 + 2 * i)
const rendu = (value) => (typeof value === 'function' ? value(...temoins(value)) : value)

for (const [code, catalog] of Object.entries({ fr, en, es })) {
  assert.deepEqual(Object.keys(catalog), Object.keys(fr), `${code} : mêmes clés dans le même ordre`)
  for (const [key, value] of Object.entries(catalog)) {
    const where = `${code}.${key}`
    assert.equal(typeof value, typeof fr[key], `${where} : même nature que le français`)
    if (typeof value === 'function') {
      assert.equal(value.length, fr[key].length, `${where} : même arité`)
      for (const arg of temoins(value)) {
        assert.ok(rendu(value).includes(String(arg)), `${where} : argument absent du résultat`)
      }
    }
    assert.notEqual(rendu(value).trim(), '', `${where} : vide`)
    if (code !== 'fr' && !IDENTIQUES.includes(key)) {
      assert.notEqual(rendu(value), rendu(fr[key]), `${where} : identique au français`)
    }
  }
}

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
for (const [, key] of html.matchAll(/\bdata-i18n(?:-title|-aria-label|-placeholder)?="([^"]*)"/g)) {
  assert.equal(typeof fr[key], 'string', `index.html : ${key} absente ou pas une chaîne`)
}

console.log('i18n-catalog: ok')
