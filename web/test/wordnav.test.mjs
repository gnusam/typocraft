// wordnav.ts : le saut de mot de Ctrl+Gauche et Ctrl+Droite, calculé sur la source du bloc.
//
// Lancement : npm test (Node >= 22.6), sans dépendance.

import assert from 'node:assert/strict'
import { cutAt, wordStep } from '../src/wordnav.ts'

/** Offsets atteints depuis chaque position de `from`. */
const steps = (text, dir, from) => from.map((pos) => wordStep(text, pos, dir))

assert.deepEqual(steps('foo bar', 1, [0, 3]), [3, 7])
assert.deepEqual(steps('foo bar', -1, [7, 4]), [4, 0])

// Ponctuation : sautée avec les espaces, avant le mot.
assert.deepEqual(steps('a, b.', 1, [0, 1, 4]), [1, 4, 5])
assert.deepEqual(steps('a, b.', -1, [5, 3]), [3, 0])

// Accents : des lettres comme les autres.
assert.deepEqual(steps('été là', 1, [0, 3]), [3, 6])
assert.deepEqual(steps('été là', -1, [6, 4]), [4, 0])

// Saut de ligne : un non-mot.
assert.equal(wordStep('foo\nbar', 3, 1), 7)
assert.equal(wordStep('foo\nbar', 4, -1), 0)

// Chaîne vide et bornes.
assert.deepEqual([wordStep('', 0, 1), wordStep('', 0, -1)], [0, 0])
assert.deepEqual(steps('foo bar', 1, [7, 99, -5]), [7, 7, 3])
assert.deepEqual(steps('foo bar', -1, [0, -5, 99]), [0, 0, 4])

// Paire de substitution (pictogramme, U+1F600) : jamais coupée, même en partant de son milieu.
const pic = 'a \u{1F600} b'
assert.equal(wordStep(pic, 1, 1), 6)
assert.equal(wordStep(pic, 5, -1), 0)
for (let pos = 0; pos <= pic.length; pos++)
  for (const dir of [-1, 1]) assert.notEqual(wordStep(pic, pos, dir), 3, `depuis ${pos}, sens ${dir}`)

// Lettre hors du plan de base (U+1D49C) : un caractère de mot, pris en entier.
assert.equal(wordStep('\u{1D49C}b c', 0, 1), 3)
assert.equal(wordStep('\u{1D49C}b c', 3, -1), 0)

// Retour arrière et Suppr : rien au bord du texte, sinon un caractère, une paire comprise, ou un mot.
for (const word of [false, true]) {
  assert.equal(cutAt('ab', 0, -1, word), null)
  assert.equal(cutAt('ab', 2, 1, word), null)
  assert.equal(cutAt('', 0, -1, word), null)
}
assert.deepEqual(cutAt('a\nb', 2, -1, false), { start: 1, end: 2 })
assert.deepEqual(cutAt('a\nb', 1, 1, false), { start: 1, end: 2 })
assert.deepEqual(cutAt(pic, 4, -1, false), { start: 2, end: 4 })
assert.deepEqual(cutAt(pic, 2, 1, false), { start: 2, end: 4 })
assert.deepEqual(cutAt('foo bar', 7, -1, true), { start: 4, end: 7 })
assert.deepEqual(cutAt('foo bar', 3, 1, true), { start: 3, end: 7 })

console.log('ok - wordnav')
