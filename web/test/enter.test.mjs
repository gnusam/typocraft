// enter.ts : ce que fait Entrée selon le bloc. Le texte rendu est celui envoyé à Rust ; la
// marque (`tail`) reste en attente dans le proxy jusqu'à la première frappe.
//
// Lancement : npm test (Node >= 22.6), sans dépendance.

import assert from 'node:assert/strict'
import { planEnter } from '../src/enter.ts'

const KIND = { PARAGRAPH: 'paragraph', H2: 'heading', LIST: 'list', QUOTE: 'quote', CODE: 'code', TABLE: 'table' }

const at = (kind, text, caret, shift = false, tail = '') =>
  planEnter(kind, text, tail, caret ?? text.length + tail.length, caret ?? text.length + tail.length, shift)

// Paragraphe : fin -> nouveau paragraphe en attente, rien d'envoyé.
assert.deepEqual(at(KIND.PARAGRAPH, 'abc'), { text: 'abc', caret: 3, tail: '\n\n' })
// Entrée sur le paragraphe vide en attente : rien de plus (pas de lignes vides empilées).
assert.equal(at(KIND.PARAGRAPH, 'abc', undefined, false, '\n\n'), null)
// Maj+Entrée en fin : retour à la ligne en attente ; puis Entrée : il devient un paragraphe.
assert.deepEqual(at(KIND.PARAGRAPH, 'abc', undefined, true), { text: 'abc', caret: 3, tail: '\n' })
assert.deepEqual(at(KIND.PARAGRAPH, 'abc', undefined, false, '\n'), { text: 'abc', caret: 3, tail: '\n\n' })
// Milieu : coupe, curseur au début du second paragraphe ; Maj+Entrée : retour simple.
assert.deepEqual(at(KIND.PARAGRAPH, 'ab cd', 3), { text: 'ab \n\ncd', caret: 5, tail: '' })
assert.deepEqual(at(KIND.PARAGRAPH, 'ab cd', 3, true), { text: 'ab \ncd', caret: 4, tail: '' })
// Sur un retour simple existant : il devient la ligne vide, sans en ajouter.
assert.deepEqual(at(KIND.PARAGRAPH, 'ab\ncd', 2), { text: 'ab\n\ncd', caret: 4, tail: '' })
assert.deepEqual(at(KIND.PARAGRAPH, 'ab\ncd', 3), { text: 'ab\n\ncd', caret: 4, tail: '' })
// Début de paragraphe : un paragraphe vide au-dessus ne s'écrit pas en Markdown.
assert.equal(at(KIND.PARAGRAPH, 'abc', 0), null)
// Sélection : remplacée par la coupure.
assert.deepEqual(planEnter(KIND.PARAGRAPH, 'ab XX cd', '', 3, 5, false), { text: 'ab \n\n cd', caret: 5, tail: '' })
// Titre : Maj+Entrée agit comme Entrée (un titre ATX tient sur une ligne).
assert.deepEqual(at(KIND.H2, '## Titre', undefined, true), { text: '## Titre', caret: 8, tail: '\n\n' })

// Liste : nouveau point en attente, numéro suivant, case vide pour une tâche.
assert.deepEqual(at(KIND.LIST, '- a\n- b'), { text: '- a\n- b', caret: 7, tail: '\n- ' })
assert.deepEqual(at(KIND.LIST, '1. a\n2. b'), { text: '1. a\n2. b', caret: 9, tail: '\n3. ' })
assert.deepEqual(at(KIND.LIST, '- [x] a'), { text: '- [x] a', caret: 7, tail: '\n- [ ] ' })
// Point vide en attente puis Entrée : sortie de la liste, nouveau paragraphe en attente.
assert.deepEqual(at(KIND.LIST, '- a', undefined, false, '\n- '), { text: '- a', caret: 3, tail: '\n\n' })
// Point vide écrit dans le fichier : il est retiré, puis le paragraphe attend.
assert.deepEqual(at(KIND.LIST, '- a\n- '), { text: '- a', caret: 3, tail: '\n\n' })
// Point imbriqué vide : il remonte d'un niveau.
assert.deepEqual(at(KIND.LIST, '- a\n  - b', undefined, false, '\n  - '), { text: '- a\n  - b', caret: 9, tail: '\n- ' })
// Milieu d'un point : coupé en deux points.
assert.deepEqual(at(KIND.LIST, '- ab\n- c', 3), { text: '- a\n- b\n- c', caret: 6, tail: '' })
// Maj+Entrée : retour dans le point, aligné sur son texte.
assert.deepEqual(at(KIND.LIST, '- ab', 3, true), { text: '- a\n  b', caret: 6, tail: '' })

// Citation : nouveau paragraphe dans la citation, puis sortie sur la ligne vide.
assert.deepEqual(at(KIND.QUOTE, '> a'), { text: '> a', caret: 3, tail: '\n>\n> ' })
assert.deepEqual(at(KIND.QUOTE, '> a', undefined, false, '\n>\n> '), { text: '> a', caret: 3, tail: '\n\n' })
assert.deepEqual(at(KIND.QUOTE, '> ab', 3), { text: '> a\n>\n> b', caret: 8, tail: '' })

// Bloc de code : simple retour avec le retrait de la ligne ; après la clôture, paragraphe.
assert.deepEqual(at(KIND.CODE, '```\n  code\n```', 10), { text: '```\n  code\n  \n```', caret: 13, tail: '' })
assert.deepEqual(at(KIND.CODE, '```\ncode\n```'), { text: '```\ncode\n```', caret: 12, tail: '\n\n' })

// Tableau : ligne vide sous la ligne courante (sous la séparation depuis l'en-tête), curseur
// dans sa première cellule ; Entrée sur une dernière ligne vide : sortie du tableau.
const table = '| a | b |\n| --- | --- |\n| 1 | 2 |'
assert.deepEqual(at(KIND.TABLE, table), { text: table + '\n|  |  |', caret: table.length + 3, tail: '' })
assert.deepEqual(at(KIND.TABLE, table, 3), {
  text: '| a | b |\n| --- | --- |\n|  |  |\n| 1 | 2 |',
  caret: 26,
  tail: '',
})
assert.deepEqual(at(KIND.TABLE, table + '\n|  |  |'), { text: table, caret: table.length, tail: '\n\n' })

console.log('enter.test.mjs : ok')
