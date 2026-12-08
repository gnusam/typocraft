// Édition de bout en bout : clics et frappes X réels dans l'application compilée, puis
// vérification des octets enregistrés. Lancé par run.sh, qui fournit l'écran (DISPLAY),
// un HOME jetable et une session D-Bus privée.
//
// Le curseur est trouvé à l'écran par sa couleur (--accent du thème clair) : après une
// recherche (Ctrl+F) il est posé sur le mot cherché, et un clic à cet endroit donne le focus
// au bloc sans dépendre de la mise en page, qui change avec le DPI.

import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const bin = process.env.E2E_BIN
const work = process.env.E2E_WORK
const fixture = new URL('./fixtures/edition.md', import.meta.url)
const CARET = '#0969DA'
/** Fond des nœuds mermaid (thème par défaut) : le schéma est dessiné. */
const MERMAID = '#ECECFF'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' })
const xdo = (...args) => run('xdotool', args)

let shots = 0
function shot() {
  const file = join(work, `ecran-${String(++shots).padStart(3, '0')}.png`)
  run('import', ['-window', 'root', file])
  return file
}

/** Rectangle des pixels de couleur `color` sous la barre d'outils, ou null. */
function box(file, color) {
  const out = execFileSync('convert', [
    file, '-crop', '+0+100', '+repage',
    '-fill', 'black', '+opaque', color, '-fill', 'white', '-opaque', color,
    '-format', '%@', 'info:',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const m = /^(\d+)x(\d+)\+(\d+)\+(\d+)$/.exec(out)
  if (!m || m[1] === '0' || m[2] === '0') return null
  return { x: Number(m[3]), y: Number(m[4]) + 100, w: Number(m[1]), h: Number(m[2]) }
}

/**
 * Le curseur. Quand le proxy a le focus, WebKitGTK dessine aussi son cadre de la même couleur :
 * le curseur en est le bord gauche.
 */
function caretBox(file) {
  const b = box(file, CARET)
  return b && b.w <= 12 && b.h >= 8 ? b : null
}

async function waitCaret() {
  for (let i = 0; i < 30; i++) {
    const box = caretBox(shot())
    if (box) return box
    await sleep(100)
  }
  throw new Error('curseur introuvable à l’écran')
}

/** Pose le curseur au début de `token` par la recherche, puis clique dessus. */
async function clickOn(token) {
  xdo('key', 'ctrl+f')
  await sleep(300)
  xdo('type', '--delay', '20', token)
  await sleep(600)
  xdo('key', 'Escape')
  await sleep(300)
  const c = await waitCaret()
  xdo('mousemove', String(c.x + 1), String(c.y + Math.floor(c.h / 2)), 'click', '1')
  await sleep(300)
  return c
}

/** Position du curseur au début de `token`, sans cliquer. */
async function caretAt(token) {
  xdo('key', 'ctrl+f')
  await sleep(300)
  xdo('type', '--delay', '20', token)
  await sleep(600)
  xdo('key', 'Escape')
  await sleep(300)
  return waitCaret()
}

const type = async (text, delay = 40) => {
  xdo('type', '--delay', String(delay), text)
  await sleep(200)
}
const key = async (...keys) => {
  for (const k of keys) {
    xdo('key', k)
    await sleep(150)
  }
}

/** Cas en échec. Chaque cas repart du fichier réel : un échec n'entraîne pas les suivants. */
const failures = []

function check(ok, label, detail = '') {
  if (ok) console.log(`ok - ${label}`)
  else {
    console.log(`ÉCHEC - ${label} ${detail}`)
    failures.push(label)
  }
}

/** Enregistre, attend que le fichier contienne exactement `want` et rend son contenu. */
async function saved(doc, want, label) {
  let got = ''
  for (let round = 0; round < 2; round++) {
    xdo('key', 'ctrl+s')
    for (let i = 0; i < 30; i++) {
      await sleep(100)
      got = readFileSync(doc, 'utf8')
      if (got === want) break
    }
    if (got === want) break
  }
  if (got !== want) {
    try {
      assert.equal(got, want)
    } catch (e) {
      check(false, label, `\n${e.message}`)
      return got
    }
  }
  check(true, label)
  return got
}

/**
 * Une zone n'a pas bougé d'une capture à l'autre (pas de re-rendu visible). WebKitGTK ne
 * repeint pas toujours les traits fins d'un SVG au pixel près (flèches mermaid) : quelques
 * centaines de pixels de tolérance ; un bloc effacé ou redessiné en change des milliers.
 */
function changedPixels(a, b, area) {
  const geo = `${area.w}x${area.h}+${area.x}+${area.y}`
  const r = spawnSync('compare', ['-metric', 'AE', '-fuzz', '10%', '-extract', geo, a, b, 'null:'], { encoding: 'utf8' })
  const n = Number.parseFloat(r.stderr)
  return r.status !== 2 && Number.isFinite(n) ? n : Infinity
}
const sameArea = (a, b, area) => changedPixels(a, b, area) <= 400

async function main() {
  mkdirSync(join(work, 'doc'), { recursive: true })
  const doc = join(work, 'doc', 'edition.md')
  copyFileSync(fixture, doc)
  let text = readFileSync(doc, 'utf8')
  const app = spawn(bin, [doc], { stdio: ['ignore', 'inherit', 'inherit'] })
  try {
    const win = xdo('search', '--sync', '--name', '^Typocraft$').trim().split('\n').pop()
    xdo('windowfocus', '--sync', win)
    // Rendu initial terminé : le schéma est dessiné et trois captures se suivent identiques.
    const page = { x: 420, y: 100, w: 1170, h: 890 }
    let prev = shot()
    let stable = 0
    for (let i = 0; i < 80 && stable < 2; i++) {
      await sleep(250)
      const next = shot()
      stable = box(next, MERMAID) && sameArea(prev, next, page) ? stable + 1 : 0
      prev = next
    }

    // Entrée sous le schéma, frappe rapide derrière : ce qui est au-dessus n'est ni effacé ni
    // redessiné (pas de clignotement). Fait en premier, à l'ouverture : la vue ne défile pas.
    await clickOn('Sous le')
    await key('End')
    const c = await waitCaret()
    const above = { x: 420, y: 110, w: 1170, h: Math.max(10, c.y - 140) }
    const before = shot()
    // Nouveau bloc, puis retour simple dans ce bloc (même nombre de blocs : c'est ce cas qui
    // faisait reconstruire toute la vue).
    await key('Return')
    await type('Fin', 1)
    const after = [shot(), shot()]
    await key('shift+Return')
    await type('2', 1)
    after.push(shot(), shot(), shot())
    await sleep(500)
    after.push(shot())
    const changed = after.map((a) => changedPixels(before, a, above))
    check(changed.every((n) => n <= 400), 'pas de re-rendu de la page à l’Entrée', `pixels changés ${changed.join(' ')} (${before})`)
    text = text.replace('Sous le schéma.\n', 'Sous le schéma.\n\nFin\n2\n')
    text = await saved(doc, text, 'nouveau paragraphe sous le schéma')

    // Un retour simple de la source s'affiche comme un retour à la ligne : le début de la
    // seconde ligne est sous le début de la première.
    const l1 = await caretAt('Ligne une')
    const l2 = await caretAt('ligne deux')
    check(Math.abs(l2.x - l1.x) <= 3 && l2.y > l1.y + 5, 'retour simple affiché à la ligne', JSON.stringify({ l1, l2 }))
    // Clic au début de la seconde ligne affichée : la frappe va après le retour.
    await clickOn('ligne deux')
    await type('X')
    text = text.replace('\nligne deux', '\nXligne deux')
    text = await saved(doc, text, 'clic après un retour simple affiché')

    // Clic dans un paragraphe, fin de ligne, Entrée : nouveau paragraphe, frappe rapide derrière.
    const p = await caretAt('assez long')
    xdo('mousemove', String(p.x + 40), String(p.y + Math.floor(p.h / 2)), 'click', '1')
    await sleep(300)
    await key('End')
    await type(' AAA')
    await key('Return')
    await type('BBB', 1)
    await key('shift+Return')
    await type('CCC')
    text = text.replace('même en grand affichage.\n', 'même en grand affichage. AAA\n\nBBB\nCCC\n')
    text = await saved(doc, text, 'Entrée puis Maj+Entrée en fin de paragraphe')

    // Entrée sans rien taper puis clic ailleurs : aucune ligne vide ne s'accumule.
    await key('Return', 'Return')
    xdo('mousemove', String(p.x + 40), String(p.y + Math.floor(p.h / 2)), 'click', '1')
    await sleep(300)
    await key('End')
    await type('Z')
    text = text.replace(' AAA\n', ' AAAZ\n')
    text = await saved(doc, text, 'Entrée abandonnée : rien d’écrit')

    // Liste : Entrée continue la liste, Entrée sur un point vide en sort.
    await clickOn('second point')
    await key('End', 'Return')
    await type('third')
    await key('Return', 'Return')
    await type('Apres')
    text = text.replace('- second point\n', '- second point\n- third\n\nApres\n')
    text = await saved(doc, text, 'Entrée dans une liste')

    // Citation : nouveau paragraphe dans la citation.
    await clickOn('Une citation')
    await key('End', 'Return')
    await type('suite')
    text = text.replace('> Une citation\n', '> Une citation\n>\n> suite\n')
    text = await saved(doc, text, 'Entrée dans une citation')

    // Bloc de code : simple retour dans le bloc.
    await clickOn('code')
    await key('End', 'Return')
    await type('ligne2')
    text = text.replace('```text\ncode\n', '```text\ncode\nligne2\n')
    text = await saved(doc, text, 'Entrée dans un bloc de code')

    // Tableau : nouvelle ligne vide sous la ligne courante, curseur dans sa première cellule.
    await clickOn('alpha')
    await key('End', 'Return')
    await type('beta')
    text = text.replace('| alpha | 1 |\n', '| alpha | 1 |\n| beta |  |\n')
    text = await saved(doc, text, 'Entrée dans un tableau')

    // Milieu de paragraphe : coupe en deux paragraphes, curseur au début du second.
    await clickOn('Suite du')
    await key('Return')
    await type('Ici ')
    text = text.replace('Dernier paragraphe. Suite du dernier.', 'Dernier paragraphe. \n\nIci Suite du dernier.')
    text = await saved(doc, text, 'Entrée au milieu d’un paragraphe')
  } finally {
    app.kill()
  }
  if (failures.length) throw new Error(`${failures.length} cas en échec : ${failures.join(' ; ')}`)
}

main().catch((e) => {
  console.error(e.message ?? e)
  process.exit(1)
})
