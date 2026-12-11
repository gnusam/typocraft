// libtree.ts : l'arbre de la bibliothèque et la mémoire des dossiers dépliés.
//
// Lancement : npm test (Node >= 22.6), sans dépendance.

import assert from 'node:assert/strict'
import { ancestors, baseName, buildTree, dirName, readExpanded, writeExpanded } from '../src/libtree.ts'

assert.deepEqual(ancestors('a/b/c.md'), ['a', 'a/b'])
assert.deepEqual(ancestors('c.md'), [])
assert.deepEqual([baseName('a/b/c.md'), baseName('c.md')], ['c.md', 'c.md'])
assert.deepEqual([dirName('a/b/c.md'), dirName('c.md')], ['a/b', ''])

const tree = buildTree(['b.md', 'doc/z.md', 'Doc2/a.md', 'doc/sub/c.md', 'a.md'].map((rel) => ({ rel })))
const rels = (notes) => notes.map((n) => n.rel)
assert.deepEqual(rels(tree.notes), ['b.md', 'a.md'])
assert.deepEqual(tree.dirs.map((d) => d.name), ['doc', 'Doc2'])
assert.equal(tree.count, 5)
const [doc] = tree.dirs
assert.equal(doc.count, 2)
assert.deepEqual(rels(doc.notes), ['doc/z.md'])
assert.deepEqual(doc.dirs.map((d) => [d.name, d.rel]), [['sub', 'doc/sub']])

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
