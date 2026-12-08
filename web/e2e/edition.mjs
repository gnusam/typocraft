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
/** Fond des nœuds mermaid (thème par défaut) : le schéma est dessiné. */
const MERMAID = ['-fill', 'black', '+opaque', '#ECECFF', '-fill', 'white', '-opaque', '#ECECFF']
/**
 * Pixels nettement bleus (bleu moins rouge > 35 %) : le curseur (#0969DA), y compris lissé sur
 * fond blanc à une échelle fractionnaire. Le texte gris et le schéma mermaid n'y passent pas.
 */
const CARET = ['-color-matrix', '-1 0 1 -1 0 1 -1 0 1', '-threshold', '35%']
/**
 * Haut de la zone observée : sous la barre de titre d'i3, le menu et la barre d'outils (dont le
 * libellé « Édition » est bleu), qui grandissent avec l'échelle. Bords de fenêtre d'i3 exclus :
 * son indicateur de partage est bleu lui aussi.
 */
const TOP = Math.max(100, Math.round((110 * Number(process.env.E2E_DPI || 96)) / 96))
const AREA = `1590x${990 - TOP}+0+${TOP}`

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' })
const xdo = (...args) => run('xdotool', args)

let shots = 0
function shot() {
  const file = join(work, `ecran-${String(++shots).padStart(3, '0')}.png`)
  run('import', ['-window', 'root', file])
  return file
}

/** Rectangle des pixels blancs après le masque `mask` (noir ailleurs) dans `AREA`, ou null. */
function box(file, mask) {
  const out = execFileSync('convert', [file, '-crop', AREA, '+repage', ...mask, '-format', '%@', 'info:'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const m = /^(\d+)x(\d+)\+(\d+)\+(\d+)$/.exec(out)
  if (!m || m[1] === '0' || m[2] === '0') return null
  return { x: Number(m[3]), y: Number(m[4]) + TOP, w: Number(m[1]), h: Number(m[2]) }
}

/**
 * Le curseur : la plus grande tache bleue de sa forme. Quand le proxy a le focus, WebKitGTK
 * dessine aussi son cadre de la même couleur, dont le curseur est le bord gauche. À une échelle
 * fractionnaire, WebKitGTK laisse parfois un filet d'un pixel là où le curseur était, jusqu'au
 * prochain repeint : c'est une tache plus petite, écartée.
 */
function caretBox(file) {
  const out = execFileSync('convert', [
    file, '-crop', AREA, '+repage', ...CARET,
    '-define', 'connected-components:verbose=true', '-connected-components', '8', 'null:',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  let best = null
  for (const line of out.split('\n')) {
    const m = /^\s*\d+: (\d+)x(\d+)\+(\d+)\+(\d+) \S+ (\d+) srgb\(255,255,255\)/.exec(line)
    if (!m) continue
    const b = { x: Number(m[3]), y: Number(m[4]) + TOP, w: Number(m[1]), h: Number(m[2]), area: Number(m[5]) }
    if (b.w <= 20 && b.h >= 8 && (!best || b.area > best.area)) best = b
  }
  return best && { x: best.x, y: best.y, w: best.w, h: best.h }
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
    // Rendu terminé : le schéma est dessiné et trois captures se suivent identiques.
    const page = { x: 420, y: TOP, w: 1170, h: 990 - TOP }
    const settled = async () => {
      let prev = shot()
      let stable = 0
      for (let i = 0; i < 80 && stable < 2; i++) {
        await sleep(250)
        const next = shot()
        stable = box(next, MERMAID) && sameArea(prev, next, page) ? stable + 1 : 0
        prev = next
      }
    }
    await settled()

    // Entrée sous le schéma, frappe rapide derrière : rien ne bouge au-dessus du curseur dans les
    // captures. Limite : sous Xvfb, un remplacement complet de la vue (ce que faisait chaque
    // Entrée avant le correctif) ne se voit pas non plus ; la fenêtre réduite aux blocs changés
    // est vérifiée par le test Rust `entree_n_annonce_que_les_blocs_changes` et par le fuzz.
    // La recherche peut faire défiler la vue : retour en haut à la molette (le pointeur est sur
    // la page), schéma entier à l'écran.
    await clickOn('Sous le')
    xdo('click', '--repeat', '10', '--delay', '30', '4')
    await settled()
    await key('End')
    const c = await waitCaret()
    const above = { x: 420, y: TOP + 10, w: 1170, h: Math.max(10, c.y - 40 - TOP) }
    const before = shot()
    // Nouveau bloc, puis retour simple dans ce bloc.
    await key('Return')
    await type('Fin', 1)
    const after = [shot(), shot()]
    await key('shift+Return')
    await type('2', 1)
    after.push(shot(), shot(), shot())
    await sleep(500)
    after.push(shot())
    const changed = after.map((a) => changedPixels(before, a, above))
    check(changed.every((n) => n <= 400), 'rien ne bouge au-dessus du curseur à l’Entrée', `pixels changés ${changed.join(' ')} (${before})`)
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
    // Le curseur passe aussitôt au début d'une nouvelle ligne, sous la précédente (8.png : il
    // restait sur la même ligne). Le cadre du proxy, quand il est dessiné, élargit la mesure de
    // quelques pixels vers la gauche.
    const lineStart = (c, prev) => Math.abs(c.x - l1.x) <= 6 && c.y > prev.y + 5
    const endAAA = await waitCaret()
    await key('Return')
    const afterEnter = await waitCaret()
    await type('BBB', 1)
    const endBBB = await waitCaret()
    await key('shift+Return')
    const afterBreak = await waitCaret()
    await type('CCC')
    check(lineStart(afterEnter, endAAA) && lineStart(afterBreak, endBBB) && endBBB.y >= afterEnter.y - 3,
      'curseur à la ligne dès l’Entrée et la Maj+Entrée', JSON.stringify({ endAAA, afterEnter, endBBB, afterBreak }))
    text = text.replace('même en grand affichage.\n', 'même en grand affichage. AAA\n\nBBB\nCCC\n')
    text = await saved(doc, text, 'Entrée puis Maj+Entrée en fin de paragraphe')

    // Entrée sans rien taper puis clic ailleurs : aucune ligne vide ne s'accumule. La vue a pu
    // défiler en suivant le curseur : la position du paragraphe se reprend.
    await key('Return', 'Return')
    const q = await caretAt('assez long')
    xdo('mousemove', String(q.x + 40), String(q.y + Math.floor(q.h / 2)), 'click', '1')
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
