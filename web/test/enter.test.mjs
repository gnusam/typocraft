// enter.ts : ce que fait Entrée selon le bloc. Le texte rendu est celui envoyé à Rust ; la
// marque (`tail`) reste en attente dans le proxy jusqu'à la première frappe. Des retours à la
// ligne seuls ne sont jamais en attente : une ligne c'est une ligne.
//
// Lancement : npm test (Node >= 22.6), sans dépendance.

import assert from 'node:assert/strict'
import { planEnter } from '../src/enter.ts'

const KIND = { PARAGRAPH: 'paragraph', H2: 'heading', LIST: 'list', QUOTE: 'quote', CODE: 'code', TABLE: 'table', RULE: 'rule' }

const at = (kind, text, caret, shift = false, tail = '') =>
  planEnter(kind, text, tail, caret ?? text.length + tail.length, caret ?? text.length + tail.length, shift)

// Paragraphe : fin -> un `\n` écrit tout de suite, avec ou sans Maj.
assert.deepEqual(at(KIND.PARAGRAPH, 'abc'), { text: 'abc\n', caret: 4, tail: '' })
assert.deepEqual(at(KIND.PARAGRAPH, 'abc', undefined, true), { text: 'abc\n', caret: 4, tail: '' })
// Entrée répétée trois fois sur une ligne vide : trois `\n`.
let blank = ''
for (let i = 1; i <= 3; i++) {
  const plan = at(KIND.PARAGRAPH, blank, i - 1)
  assert.deepEqual(plan, { text: '\n'.repeat(i), caret: i, tail: '' })
  blank = plan.text
}
// Milieu : coupe au curseur, sans espace laissé en fin de ligne ; la suite commence au mot.
assert.deepEqual(at(KIND.PARAGRAPH, 'ab cd', 3), { text: 'ab\ncd', caret: 3, tail: '' })
assert.deepEqual(at(KIND.PARAGRAPH, 'ab cd', 3, true), { text: 'ab\ncd', caret: 3, tail: '' })
assert.deepEqual(at(KIND.PARAGRAPH, 'Hello world', 5), { text: 'Hello\nworld', caret: 6, tail: '' })
// Sur un retour existant : un de plus, donc une ligne vide.
assert.deepEqual(at(KIND.PARAGRAPH, 'ab\ncd', 2), { text: 'ab\n\ncd', caret: 3, tail: '' })
assert.deepEqual(at(KIND.PARAGRAPH, 'ab\ncd', 3), { text: 'ab\n\ncd', caret: 4, tail: '' })
// Début de bloc : une ligne vide au-dessus.
assert.deepEqual(at(KIND.PARAGRAPH, 'abc', 0), { text: '\nabc', caret: 1, tail: '' })
// Sélection : remplacée par la coupure.
assert.deepEqual(planEnter(KIND.PARAGRAPH, 'ab XX cd', '', 3, 5, false), { text: 'ab\ncd', caret: 3, tail: '' })
// Titre et filet : une ligne dessous.
assert.deepEqual(at(KIND.H2, '## Titre'), { text: '## Titre\n', caret: 9, tail: '' })
assert.deepEqual(at(KIND.H2, '## Titre', undefined, true), { text: '## Titre\n', caret: 9, tail: '' })
assert.deepEqual(at(KIND.RULE, '---'), { text: '---\n', caret: 4, tail: '' })

// Liste : nouveau point en attente, numéro suivant, case vide pour une tâche.
assert.deepEqual(at(KIND.LIST, '- a\n- b'), { text: '- a\n- b', caret: 7, tail: '\n- ' })
assert.deepEqual(at(KIND.LIST, '1. a\n2. b'), { text: '1. a\n2. b', caret: 9, tail: '\n3. ' })
assert.deepEqual(at(KIND.LIST, '- [x] a'), { text: '- [x] a', caret: 7, tail: '\n- [ ] ' })
// Point vide en attente puis Entrée : sortie de la liste, la ligne vide s'écrit.
assert.deepEqual(at(KIND.LIST, '- a', undefined, false, '\n- '), { text: '- a\n\n', caret: 5, tail: '' })
// Point vide écrit dans le fichier : il est retiré.
assert.deepEqual(at(KIND.LIST, '- a\n- '), { text: '- a\n\n', caret: 5, tail: '' })
// Point imbriqué vide : il remonte d'un niveau.
assert.deepEqual(at(KIND.LIST, '- a\n  - b', undefined, false, '\n  - '), { text: '- a\n  - b', caret: 9, tail: '\n- ' })
// Milieu d'un point : coupé en deux points.
assert.deepEqual(at(KIND.LIST, '- ab\n- c', 3), { text: '- a\n- b\n- c', caret: 6, tail: '' })
// Maj+Entrée : retour dans le point, aligné sur son texte.
assert.deepEqual(at(KIND.LIST, '- ab', 3, true), { text: '- a\n  b', caret: 6, tail: '' })

// Bloc de code clôturé dans un point : Entrée y ajoute une ligne de code, pas un point.
const fenced = '- a\n  ```\n  code\n  ```'
assert.deepEqual(at(KIND.LIST, fenced, 16), { text: '- a\n  ```\n  code\n  \n  ```', caret: 19, tail: '' })
// Sur la ligne d'ouverture, y compris quand elle porte la puce.
assert.deepEqual(at(KIND.LIST, '- ```\n  x\n  ```', 5), { text: '- ```\n  \n  x\n  ```', caret: 8, tail: '' })
// Après la clôture : point suivant, comme ailleurs dans la liste.
assert.deepEqual(at(KIND.LIST, fenced), { text: fenced, caret: fenced.length, tail: '\n- ' })
// Code en ligne entre ``` en tête de point : pas une clôture, Entrée ouvre le point suivant.
assert.deepEqual(at(KIND.LIST, '- ```x``` y'), { text: '- ```x``` y', caret: 11, tail: '\n- ' })
// Même chose dans une citation : la ligne garde son `>`.
assert.deepEqual(at(KIND.QUOTE, '> ```\n> code\n> ```', 12), { text: '> ```\n> code\n> \n> ```', caret: 15, tail: '' })

// Citation : nouveau paragraphe dans la citation, puis sortie sur la ligne vide.
assert.deepEqual(at(KIND.QUOTE, '> a'), { text: '> a', caret: 3, tail: '\n>\n> ' })
assert.deepEqual(at(KIND.QUOTE, '> a', undefined, false, '\n>\n> '), { text: '> a\n\n', caret: 5, tail: '' })
assert.deepEqual(at(KIND.QUOTE, '> ab', 3), { text: '> a\n>\n> b', caret: 8, tail: '' })
// Le retrait d'une ligne suivante (code indenté, point de liste) n'est jamais perdu.
assert.ok(at(KIND.QUOTE, '>     code\n>     more', 10).text.endsWith('\n>     more'))
assert.ok(at(KIND.QUOTE, '> - a\n>   b\n>   c', 11).text.endsWith('\n>   c'))
// Fin d'une ligne suivie d'une ligne du même paragraphe (paresseuse ou avec `>`) : elle passe
// dans le nouveau paragraphe, curseur devant elle (sinon le paragraphe vide n'a pas de bloc).
assert.deepEqual(at(KIND.QUOTE, '> a\nlazy', 3), { text: '> a\n>\n> lazy', caret: 8, tail: '' })
assert.deepEqual(at(KIND.QUOTE, '> a\n> b', 3), { text: '> a\n>\n> b', caret: 8, tail: '' })
// Ligne suivante qui ouvre un bloc (ici un point de liste) : elle reste où elle est.
assert.deepEqual(at(KIND.QUOTE, '> a\n> - b', 3), { text: '> a\n>\n> \n> - b', caret: 8, tail: '' })
// Ligne `>` vide entre deux paragraphes : celui du dessous n'est pas une suite.
assert.deepEqual(at(KIND.QUOTE, '> a\n>\n> b', 5), { text: '> a\n>\n>\n>\n> b', caret: 9, tail: '' })

// Bloc de code : simple retour avec le retrait de la ligne ; après la clôture, une seule ligne.
assert.deepEqual(at(KIND.CODE, '```\n  code\n```', 10), { text: '```\n  code\n  \n```', caret: 13, tail: '' })
assert.deepEqual(at(KIND.CODE, '```\ncode\n```'), { text: '```\ncode\n```\n', caret: 13, tail: '' })
assert.deepEqual(at(KIND.CODE, '~~~ sh\ncode\n~~~'), { text: '~~~ sh\ncode\n~~~\n', caret: 16, tail: '' })
// Un bloc HTML ne se ferme que sur une ligne vide.
assert.deepEqual(at('verbatim', '<div>a</div>'), { text: '<div>a</div>\n\n', caret: 14, tail: '' })

// Tableau : ligne vide sous la ligne courante (sous la séparation depuis l'en-tête), curseur
// dans sa première cellule ; Entrée sur une dernière ligne vide : sortie du tableau.
const table = '| a | b |\n| --- | --- |\n| 1 | 2 |'
assert.deepEqual(at(KIND.TABLE, table), { text: table + '\n|  |  |', caret: table.length + 3, tail: '' })
assert.deepEqual(at(KIND.TABLE, table, 3), {
  text: '| a | b |\n| --- | --- |\n|  |  |\n| 1 | 2 |',
  caret: 26,
  tail: '',
})
assert.deepEqual(at(KIND.TABLE, table + '\n|  |  |'), { text: table + '\n\n', caret: table.length + 2, tail: '' })

console.log('enter.test.mjs : ok')
