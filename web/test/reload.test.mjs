// reload.ts : bloc actif et curseur après un rechargement depuis le disque.
//
// Un index faux ici fait écrire la frappe suivante dans un autre bloc, sans erreur visible :
// chaque cas et chaque borne est vérifié.
//
// Lancement : npm test (Node >= 22.6), sans dépendance.

import assert from 'node:assert/strict'
import { arrival, remapActive, remapCaret } from '../src/reload.ts'

/** Fenêtre réindexée : blocs [from, from + oldLen) remplacés par [from, from + newLen). */
function win(from, oldLen, newLen, count, full = false) {
  return { win_from: from, win_old_len: oldLen, win_new_len: newLen, block_count: count, full }
}

// none : pas de bloc actif.
assert.deepEqual(remapActive(-1, win(3, 1, 1, 10)), { kind: 'none' })

// same : avant la fenêtre, jusqu'au bloc qui la précède immédiatement.
assert.deepEqual(remapActive(0, win(3, 1, 1, 10)), { kind: 'same', index: 0 })
assert.deepEqual(remapActive(2, win(3, 1, 4, 13)), { kind: 'same', index: 2 })

// shift : après la fenêtre, décalé du changement du nombre de blocs.
assert.deepEqual(remapActive(4, win(3, 1, 3, 12)), { kind: 'shift', index: 6 })
assert.deepEqual(remapActive(9, win(3, 3, 1, 8)), { kind: 'shift', index: 7 })
assert.deepEqual(remapActive(5, win(3, 2, 2, 10)), { kind: 'shift', index: 5 })
// Blocs insérés juste avant le bloc actif (fenêtre vide au départ) : il descend.
assert.deepEqual(remapActive(3, win(3, 0, 2, 12)), { kind: 'shift', index: 5 })
// Ajout en fin de document : le bloc actif est avant la fenêtre.
assert.deepEqual(remapActive(4, win(10, 0, 1, 11)), { kind: 'same', index: 4 })

// refetch : dans la fenêtre, premier et dernier bloc.
assert.deepEqual(remapActive(3, win(3, 2, 2, 10)), { kind: 'refetch', index: 3 })
assert.deepEqual(remapActive(4, win(3, 2, 2, 10)), { kind: 'refetch', index: 4 })
// Fenêtre raccourcie en fin de document : index borné au nouveau nombre de blocs.
assert.deepEqual(remapActive(9, win(7, 3, 0, 7)), { kind: 'refetch', index: 6 })
// Document reconstruit en entier : toujours relire, même avant la fenêtre annoncée.
assert.deepEqual(remapActive(2, win(0, 10, 4, 4, true)), { kind: 'refetch', index: 2 })
assert.deepEqual(remapActive(8, win(0, 10, 4, 4, true)), { kind: 'refetch', index: 3 })
// Plus aucun bloc : rien à activer.
assert.deepEqual(remapActive(0, win(0, 1, 0, 0)), { kind: 'none' })
assert.deepEqual(remapActive(5, win(0, 10, 0, 0, true)), { kind: 'none' })

// remapCaret : curseur avant, après et dans la partie modifiée.
const avant = 'Bonjour Typocraft, fin.'
const apres = 'Bonjour TYPOCRAFT, fin.'
assert.equal(remapCaret(avant, apres, 3), 3)
assert.equal(remapCaret(avant, apres, 8), 8)
assert.equal(remapCaret(avant, apres, 12), 12)
assert.equal(remapCaret(avant, apres, avant.length), apres.length)
// Insertion avant le curseur : il suit son texte.
assert.equal(remapCaret('abc def', 'abc XXX def', 5), 9)
// Suppression avant le curseur.
assert.equal(remapCaret('abc XXX def', 'abc def', 9), 5)
// Curseur dans un passage supprimé : ramené au bord de la partie modifiée.
assert.equal(remapCaret('abc XXX def', 'abc def', 6), 4)
// Ajout après le curseur : il ne bouge pas.
assert.equal(remapCaret('abc', 'abc def', 2), 2)
assert.equal(remapCaret('abc', 'abc def', 3), 3)
// Source vidée, curseur hors bornes.
assert.equal(remapCaret('abc', '', 2), 0)
assert.equal(remapCaret('abc', 'abc', 99), 3)
assert.equal(remapCaret('', 'abc', 0), 0)

// arrival : le proxy tient la source du bloc actif, monté ou non.
// Modèle du proxy : `activateBlock` ne fait rien sur un bloc non monté (il sort avant `setValue`).
function proxyAfter(proxyValue, index, src, mounted) {
  const a = arrival(index, src, mounted)
  if (a.kind === 'activate') return mounted ? a.source : proxyValue
  if (a.kind === 'hold') return a.source
  return ''
}
// Arrivée sur B (bloc actif 3 hors du viewport) depuis A : la frappe suivante est calculée
// contre la source de B, le proxy doit donc la tenir et non plus le texte de A.
assert.equal(proxyAfter('texte de A', 3, 'texte de B', false), 'texte de B')
assert.equal(proxyAfter('texte de A', 3, 'texte de B', true), 'texte de B')
// Bloc disparu ou pas de bloc actif : proxy vidé, la frappe est ignorée au lieu d'écrire.
assert.equal(proxyAfter('texte de A', 3, null, false), '')
assert.deepEqual(arrival(-1, 'x', true), { kind: 'none' })
assert.deepEqual(arrival(2, 'src', false), { kind: 'hold', source: 'src' })
assert.deepEqual(arrival(2, 'src', true), { kind: 'activate', source: 'src' })

console.log('reload: ok')
