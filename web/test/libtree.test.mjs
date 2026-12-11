// libtree.ts : l'arbre de la bibliothèque et la mémoire des dossiers dépliés.
//
// Lancement : npm test (Node >= 22.6), sans dépendance.

import assert from 'node:assert/strict'
import { ancestors, baseName, dirName, mergeByPath, missing, readExpanded, rows, writeExpanded } from '../src/libtree.ts'

assert.deepEqual(ancestors('a/b/c.md'), ['a', 'a/b'])
assert.deepEqual(ancestors('c.md'), [])
assert.deepEqual([baseName('a/b/c.md'), baseName('c.md')], ['c.md', 'c.md'])
assert.deepEqual([dirName('a/b/c.md'), dirName('c.md')], ['a/b', ''])

const listing = (dirs, notes) => ({ dirs: dirs.map((rel) => ({ name: baseName(rel), rel })), notes })
const cache = new Map([
  ['', listing(['Doc2', 'doc'], ['b', 'a'])],
  ['doc', listing(['doc/sub'], ['z'])],
])
const open = new Set(['doc', 'Doc2'])
const shape = (list) => list.map((r) => [r.kind === 'note' ? r.note : (r.name ?? r.kind), r.depth])
assert.deepEqual(shape(rows(cache, open)), [
  ['doc', 0],
  ['sub', 1],
  ['z', 1],
  ['Doc2', 0],
  ['loading', 1],
  ['b', 0],
  ['a', 0],
])
assert.deepEqual(rows(cache, open).filter((r) => r.kind === 'dir').map((r) => r.open), [true, false, true])
assert.deepEqual(shape(rows(new Map([...cache, ['Doc2', listing([], [])]]), new Set(['Doc2']))), [
  ['doc', 0],
  ['Doc2', 0],
  ['empty', 1],
  ['b', 0],
  ['a', 0],
])
assert.deepEqual(shape(rows(new Map(), open)), [['loading', 0]])

// Seuls les dossiers ouverts atteints par le cache sont à lire, jamais la racine.
assert.deepEqual(missing(cache, open, new Set(['doc'])), ['Doc2'])
assert.deepEqual(missing(cache, open, new Set()).sort(), ['Doc2', 'doc'])
assert.deepEqual(missing(cache, new Set(['doc/sub', 'Doc2', 'Doc2/x']), new Set()), ['Doc2'])
assert.deepEqual(missing(new Map(), open, new Set()), [])

const note = (path, from) => ({ path, from })
assert.deepEqual(mergeByPath([note('/b', 1), note('/a', 1)], [note('/a', 2), note('/c', 2)], [note('/c', 3)]), [
  note('/b', 1),
  note('/a', 1),
  note('/c', 2),
])

// Aller-retour, et JSON corrompu toléré.
const raw = writeExpanded(null, '/notes', ['doc', 'doc/sub'])
assert.deepEqual(readExpanded(raw, '/notes'), ['doc', 'doc/sub'])
assert.deepEqual(readExpanded(raw, '/autre'), [])
assert.deepEqual(readExpanded('{oups', '/notes'), [])
assert.deepEqual(readExpanded('null', '/notes'), [])
assert.deepEqual(readExpanded(writeExpanded('{oups', '/notes', ['a']), '/notes'), ['a'])

// La 31e racine fait sortir la première ; réécrire une racine la remet en dernier.
let full = null
for (let i = 1; i <= 30; i++) full = writeExpanded(full, `/r${i}`, [])
const roots = (json) => Object.keys(JSON.parse(json))
assert.equal(roots(writeExpanded(full, '/r31', [])).length, 30)
assert.equal(roots(writeExpanded(full, '/r31', []))[0], '/r2')
const again = writeExpanded(full, '/r1', ['doc'])
assert.equal(roots(again).at(-1), '/r1')
assert.equal(roots(writeExpanded(again, '/r31', []))[0], '/r3')

console.log('libtree ok')
