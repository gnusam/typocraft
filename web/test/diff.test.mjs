// diff.ts : l'édition envoyée à Rust, ancrée au curseur quand il est connu. Rust pose le sien au
// bout du texte inséré : un `\n` ajouté devant un autre doit partir avant lui.
//
// Lancement : npm test (Node >= 22.6), sans dépendance.

import assert from 'node:assert/strict'
import { diff } from '../src/diff.ts'

/** Vérifie l'intervalle rendu, et qu'il donne bien `value`. */
function check(base, value, sel, want) {
  const d = diff(base, value, sel)
  assert.deepEqual(d, want, JSON.stringify({ base, value, sel }))
  if (d) assert.equal(base.slice(0, d.start) + d.text + base.slice(d.end), value)
}

// Sans curseur : préfixe et suffixe communs.
check('a\nb', 'a\n\nb', undefined, { start: 2, end: 2, text: '\n' })
check('abc', 'abc', 1, null)
// Entrée en fin d'une ligne non finale : le `\n` part au curseur, pas derrière celui qui suit.
check('a\nb', 'a\n\nb', 2, { start: 1, end: 1, text: '\n' })
check('un\ndeux\ntrois', 'un\ndeux\n\ntrois', 8, { start: 7, end: 7, text: '\n' })
// Entrée au milieu : l'espace devant la coupe est remplacé par le retour.
check('ab cd', 'ab\ncd', 3, { start: 2, end: 3, text: '\n' })
// Lettre répétée, et Retour arrière ou Suppr dans une répétition.
check('aa', 'aaa', 1, { start: 0, end: 0, text: 'a' })
check('aaa', 'aa', 1, { start: 1, end: 2, text: '' })
// La suite du curseur a changé (mise en forme : curseur au début de la sélection).
check('a x b', 'a **x** b', 4, { start: 2, end: 3, text: '**x**' })
// Une paire de substitution n'est pas coupée.
check('😀', '😃', 2, { start: 0, end: 2, text: '😃' })
