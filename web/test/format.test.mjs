// format.ts : la mise en forme en ligne (Ctrl+B, Ctrl+I, ...), calculée sur le texte et la sélection.
//
// Lancement : npm test (Node >= 22.6), sans dépendance.

import assert from 'node:assert/strict'
import { toggleInline } from '../src/format.ts'

const run = (value, s, e, fmt) => toggleInline(value, s, e, fmt)

// Sélection : les marques entourent, le curseur finit après la marque fermante.
assert.deepEqual(run('un mot ici', 3, 6, 'bold'), { value: 'un **mot** ici', start: 10, end: 10 })
assert.deepEqual(run('un mot ici', 3, 6, 'italic'), { value: 'un *mot* ici', start: 8, end: 8 })
assert.deepEqual(run('un mot ici', 3, 6, 'strike'), { value: 'un ~~mot~~ ici', start: 10, end: 10 })
assert.deepEqual(run('un mot ici', 3, 6, 'code'), { value: 'un `mot` ici', start: 8, end: 8 })

// Sélection à l'envers : même résultat.
assert.deepEqual(run('un mot ici', 6, 3, 'bold'), run('un mot ici', 3, 6, 'bold'))

// Les espaces de bord restent dehors.
assert.deepEqual(run('un mot ici', 2, 7, 'bold'), { value: 'un **mot** ici', start: 10, end: 10 })

// Retrait : marques dans la sélection, ou juste autour.
assert.equal(run('un **mot** ici', 3, 10, 'bold').value, 'un mot ici')
assert.equal(run('un **mot** ici', 5, 8, 'bold').value, 'un mot ici')
assert.equal(run('un *mot* ici', 4, 7, 'italic').value, 'un mot ici')

// L'italique ne prend pas le gras pour le sien, et inversement : les deux se cumulent.
assert.equal(run('un **mot** ici', 5, 8, 'italic').value, 'un ***mot*** ici')
assert.equal(run('un *mot* ici', 4, 7, 'bold').value, 'un ***mot*** ici')

// Curseur seul : paire de marques, curseur au milieu ; une seconde frappe la retire.
assert.deepEqual(run('ab', 1, 1, 'bold'), { value: 'a****b', start: 3, end: 3 })
assert.deepEqual(run('a****b', 3, 3, 'bold'), { value: 'ab', start: 1, end: 1 })
assert.deepEqual(run('', 0, 0, 'code'), { value: '``', start: 1, end: 1 })

// Sélection faite d'espaces : rien ne change.
assert.equal(run('a   b', 1, 4, 'bold').value, 'a   b')

// Lien : l'adresse est sélectionnée ; sans texte, le curseur est dans les crochets.
assert.deepEqual(run('voir ici', 5, 8, 'link'), { value: 'voir [ici](url)', start: 11, end: 14 })
assert.deepEqual(run('ab', 1, 1, 'link'), { value: 'a[](url)b', start: 2, end: 2 })

// Accents et émojis : les offsets sont ceux de la chaîne.
assert.deepEqual(run('été là', 0, 3, 'bold'), { value: '**été** là', start: 7, end: 7 })

console.log('format.test.mjs : ok')
