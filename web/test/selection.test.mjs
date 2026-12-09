// selection.ts : unités du double clic (mot) et du triple clic (paragraphe), calculées sur la
// source du bloc comme Typora les donne : le mot sans ses marques Markdown, le point de liste
// sans son marqueur.
//
// Lancement : npm test (Node >= 22.6), sans dépendance.

import assert from 'node:assert/strict'
import { paragraphRange, wordAt } from '../src/selection.ts'

/** Mot touché à l'offset de `at` (+ `shift`) dans `text`. */
const word = (text, at, shift = 0) => {
  const [s, e] = wordAt(text, text.indexOf(at) + shift)
  return text.slice(s, e)
}

// Début, milieu et fin du mot : le clic tombe sur une frontière, souvent juste après le mot.
const p = 'Une phrase de résolution moyenne.'
assert.equal(word(p, 'résolution'), 'résolution')
assert.equal(word(p, 'résolution', 4), 'résolution')
assert.equal(word(p, 'résolution', 'résolution'.length), 'résolution')
assert.equal(word(p, 'moyenne', 'moyenne'.length), 'moyenne')
assert.equal(word(p, 'Une'), 'Une')

// Marques Markdown : le mot seul, la frappe garde le gras, le lien et le code.
const f = 'Texte avec **gras** puis un [lien](https://example.org) et du `code` final.'
assert.equal(word(f, 'gras', 2), 'gras')
assert.equal(word(f, 'lien', 1), 'lien')
assert.equal(word(f, 'code', 4), 'code')
assert.deepEqual(wordAt('', 0), [0, 0])

/** Paragraphe propre de l'élément `tag` couvrant toute la source `src`. */
const para = (tag, src, cut) => {
  const [s, e] = paragraphRange(tag, src, 0, src.length, cut)
  return src.slice(s, e)
}

assert.equal(para('P', 'Un **paragraphe**\nsur deux lignes.\n'), 'Un **paragraphe**\nsur deux lignes.')
assert.equal(para('LI', '- premier point'), 'premier point')
assert.equal(para('LI', '  12. point numéroté\n'), 'point numéroté')
assert.equal(para('LI', '- [x] tâche faite'), 'tâche faite')
assert.equal(para('LI', '* [lien](u) en tête'), '[lien](u) en tête')
// Point de liste suivi d'une sous-liste : arrêté devant elle.
const nested = '- parent\n  - enfant'
assert.equal(para('LI', nested, nested.indexOf('  - enfant')), 'parent')
assert.equal(para('H2', '## Titre ##'), 'Titre')
assert.equal(para('H1', '# C#'), 'C#')
assert.equal(para('H1', 'Titre souligné\r\n=====\r\n'), 'Titre souligné')
assert.equal(para('TD', ' alpha '), 'alpha')
// Intervalle au milieu d'une source plus longue : offsets absolus.
const src = 'avant\n- dedans\napres'
const s0 = src.indexOf('- dedans')
assert.deepEqual(paragraphRange('LI', src, s0, s0 + '- dedans\n'.length), [s0 + 2, s0 + '- dedans'.length])

console.log('ok - selection')
