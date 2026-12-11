// fuzzy.ts : le filtre par nom de la bibliothèque. Ordre et présence seulement, aucun score chiffré.
//
// Lancement : npm test (Node >= 22.6), sans dépendance.

import assert from 'node:assert/strict'
import { fuzzyRank, fuzzyScore } from '../src/fuzzy.ts'

const key = (rel) => ({ name: rel.slice(rel.lastIndexOf('/') + 1), rel })
const rank = (query, rels) => fuzzyRank(query, rels, key)

assert.deepEqual(rank('rdm', ['README.md']), ['README.md'])
assert.equal(fuzzyScore('xyz', 'README.md', 'README.md'), null)
for (const query of ['resume', 'RÉSUMÉ']) assert.deepEqual(rank(query, ['Résumé.md']), ['Résumé.md'])
assert.deepEqual(rank('readme', ['doc/lisez-readme-old.md', 'README.md']), ['README.md', 'doc/lisez-readme-old.md'])
// Le nom passe avant le chemin seul.
assert.deepEqual(rank('doc', ['doc/a.md', 'docs.md']), ['docs.md', 'doc/a.md'])
assert.deepEqual(rank('doc read', ['README.md', 'doc/README.md']), ['doc/README.md'])
assert.deepEqual(rank('x', ['a/b/x.md', 'a/x.md']), ['a/x.md', 'a/b/x.md'])
for (const query of ['', '   ']) assert.deepEqual(rank(query, ['b.md', 'a.md']), ['b.md', 'a.md'])

console.log('fuzzy ok')
