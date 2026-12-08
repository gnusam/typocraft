// caret.ts : l'alignement du texte rendu sur la source ne doit pas se perdre dans la destination
// d'un lien. Sans cela, le point cliqué d'un paragraphe contenant une longue URL n'avait aucun
// équivalent dans la source : le début du bloc le remplaçait et une sélection à la souris n'existait pas.
//
// Lancement : npm test (Node >= 22.6), sans dépendance.

import assert from 'node:assert/strict'
import { align } from '../src/caret.ts'

const url = 'https://example.org/chemin/tres/long/qui/depasse/largement/soixante-quatre/caracteres/index.html'

/** Offset source de chaque position rendue de `needle` : `map[d]` doit tomber sur `src.indexOf(needle)`. */
function check(src, dom, needle) {
  const map = align(src, dom)
  assert.ok(map, `alignement perdu pour ${src}`)
  assert.equal(map[dom.indexOf(needle)], src.indexOf(needle), `début de « ${needle} »`)
  assert.equal(map[dom.length], src.length, 'fin du texte')
  return map
}

// Lien avec une URL de plus de 64 caractères au milieu du paragraphe.
check(`Avant, [un lien](${url}) puis la fin du texte.`, 'Avant, un lien puis la fin du texte.', 'puis la fin')

// Lien avec titre et parenthèses dans l'URL, puis image : chaque destination compte pour un saut.
check(
  `Voir [un lien](${url}/a_(b) "titre long de plus de soixante caracteres pour le test") et ![img](${url}) fin.`,
  'Voir un lien et img fin.',
  ' fin.',
)

// Destination non fermée : retombe sur l'ancien comportement, sans boucler.
assert.ok(align('a ](ouverte sans fin mais courte', 'a ouverte sans fin mais courte'))

// Texte contenant « ]( » : égal à la source, jamais pris pour une destination.
check('un ](cas) rare', 'un ](cas) rare', 'rare')

console.log('ok - align')
