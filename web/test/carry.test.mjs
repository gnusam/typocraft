// carry.ts : une lettre tapée avant le retour d'une édition arrive au bon offset du bloc confirmé.
//
// Lancement : npm test (Node >= 22.6), sans dépendance.

import assert from 'node:assert/strict'
import { carryTyping } from '../src/carry.ts'

/** Différence préfixe et suffixe communs, comme `diff` de proxy.ts (non chargeable ici : DOM). */
function diff(a, b) {
  if (a === b) return null
  let p = 0
  while (p < a.length && p < b.length && a[p] === b[p]) p++
  let s = 0
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++
  return { start: p, end: a.length - s, text: b.slice(p, b.length - s) }
}

/** `|` marque le curseur dans les trois textes ; rend le résultat sous la même forme. */
function carry(expect, typed, next) {
  const [e, t, n] = [expect, typed, next].map((s) => ({ text: s.replace('|', ''), at: s.indexOf('|') }))
  const r = carryTyping(e.text, e.at, t.text, t.at, diff(e.text, t.text), n.text, n.at)
  return r && `${r.text.slice(0, r.caret)}|${r.text.slice(r.caret)}`
}

// Retour arrière devant « b », puis « x » : bloc inchangé, ou fusionné avec celui du dessus.
assert.equal(carry('|b', 'x|b', '|b'), 'x|b')
assert.equal(carry('|b', 'x|b', 'a\n|b'), 'a\nx|b')
assert.equal(carry('|b', 'x|b', 'a|b'), 'ax|b')
// Sur une ligne vide : le curseur passe au bout du bloc du dessus.
assert.equal(carry('|', 'xy|', 'a|'), 'axy|')
// Suppr au bout de « a », puis « x ».
assert.equal(carry('a|', 'ax|', 'a|\nb'), 'ax|\nb')

// Entrée, puis « x » : le bloc confirmé est plus court que l'ancien texte.
assert.equal(carry('a\n|', 'a\nx|', '|'), 'x|')
assert.equal(carry('a\n|bc', 'a\nx|bc', '|bc'), 'x|bc')

// Lettre identique à celle que Suppr vient de retirer : elle reste au curseur.
assert.equal(carry('a|Xb', 'aX|Xb', 'a|b'), 'aX|b')
// Lettre identique à sa voisine de gauche, retirée par Retour arrière.
assert.equal(carry('ba|a', 'baa|a', 'b|a'), 'ba|a')

// Autre chose qu'une insertion au curseur : la différence, décalée.
assert.equal(carry('|bcd', '|cd', 'a\n|bcd'), 'a\n|cd')
assert.equal(carry('|bc', 'bx|c', 'a\n|bc'), 'a\nbx|c')

// Rien de tapé, ou frappe hors du bloc confirmé.
assert.equal(carry('a|', 'a|', 'a|\nb'), null)
assert.equal(carry('a\n|', 'a|', '|'), null)

console.log('ok - carry')
