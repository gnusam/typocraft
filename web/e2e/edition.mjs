// Édition de bout en bout : clics et frappes X réels dans l'application compilée, puis
// vérification des octets enregistrés. Lancé par run.sh, qui fournit l'écran (DISPLAY),
// un HOME jetable et une session D-Bus privée.
//
// Le curseur est trouvé à l'écran par sa couleur (--accent du thème clair) : après une
// recherche (Ctrl+F) il est posé sur le mot cherché, et un clic à cet endroit donne le focus
// au bloc sans dépendre de la mise en page, qui change avec le DPI.

import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const bin = process.env.E2E_BIN
const work = process.env.E2E_WORK
const fixture = new URL('./fixtures/edition.md', import.meta.url)
/** Fond des nœuds mermaid (thème par défaut) : le schéma est dessiné. */
const MERMAID = ['-fill', 'black', '+opaque', '#ECECFF', '-fill', 'white', '-opaque', '#ECECFF']
/**
 * Pixels nettement bleus (bleu moins rouge > 35 %) : le curseur (#0969DA), y compris lissé sur
 * fond blanc à une échelle fractionnaire. Le texte gris et le schéma mermaid n'y passent pas.
 * Les liens (#0000EE) sont bleus aussi : ils sont écartés parce que leur vert ne dépasse jamais
 * leur rouge, même lissé sur fond blanc, alors que le curseur a toujours plus de vert que de
 * rouge (vert moins rouge > 8 %). Un seuil sur le vert seul ne suffisait pas : à 84 dpi, un
 * jambage lissé de lien (1x11) passait pour le curseur quand celui-ci n'était pas encore
 * dessiné, et le clic partait sur le lien.
 */
const CARET = [
  '(', '+clone', '-color-matrix', '-1 0 1 -1 0 1 -1 0 1', '-threshold', '35%', ')',
  '(', '-clone', '0', '-color-matrix', '-1 1 0 -1 1 0 -1 1 0', '-threshold', '8%', ')',
  '-delete', '0', '-compose', 'Multiply', '-composite', '-colorspace', 'sRGB',
]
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

    // Sélection à la souris dans un seul paragraphe (suivi du schéma) : Retour arrière, Suppr et
    // une frappe doivent agir sur ce qui est surligné, que le bouton soit relâché sur le texte,
    // à droite du dernier caractère ou plus bas, sur le schéma.
    const mid = (b) => ({ x: b.x + Math.floor(b.w / 2), y: b.y + Math.floor(b.h / 2) })
    /** Glisse de `from` à `to` bouton enfoncé, par étapes comme une main. */
    const drag = async (from, to) => {
      xdo('mousemove', String(from.x), String(from.y))
      await sleep(200)
      xdo('mousedown', '1')
      await sleep(200)
      for (const f of [0.3, 0.6, 1]) {
        xdo('mousemove', String(Math.round(from.x + (to.x - from.x) * f)), String(Math.round(from.y + (to.y - from.y) * f)))
        await sleep(120)
      }
      await sleep(200)
      xdo('mouseup', '1')
      await sleep(300)
    }
    /** Début de `token` dans le paragraphe, à hauteur de ligne. */
    const startOf = async (token) => {
      // La recherche fait défiler la vue, et activer le bloc la fait encore bouger : un clic sur
      // le mot, puis la position est reprise tant qu'elle change.
      let c = await caretAt(token)
      xdo('mousemove', String(c.x + 1), String(c.y + Math.floor(c.h / 2)), 'click', '1')
      for (let i = 0; i < 10; i++) {
        await sleep(500)
        const next = await caretAt(token)
        const still = next.x === c.x && next.y === c.y
        c = next
        if (still) break
      }
      return { x: c.x + 1, y: c.y + Math.floor(c.h / 2), h: c.h }
    }
    // Le paragraphe d'essai porte un lien à longue URL (le texte rendu ne s'alignait plus sur la
    // source : le point de la souris n'avait pas d'équivalent, la sélection n'existait pas et
    // rien ne partait). Chaque cas : de `begin` jusqu'à la fin du paragraphe, bouton relâché à
    // droite de la dernière ligne, puis la touche ; Ctrl+Z rend le texte.
    let from
    const link = 'le debut du texte, [un lien](https://example.org/chemin/tres/long/qui/depasse/largement/soixante-quatre/caracteres/index.html) puis la fin du texte.'
    const cases = [
      { label: 'lien à longue URL, Retour arrière', begin: 'le debut du texte', last: 'la fin du texte', cut: link, key: 'BackSpace' },
      { label: 'lien à longue URL, Suppr', begin: 'le debut du texte', last: 'la fin du texte', cut: link, key: 'Delete' },
      { label: 'lien à longue URL, frappe', begin: 'le debut du texte', last: 'la fin du texte', cut: link, key: 'Q', becomes: 'Q' },
    ]
    for (const c of cases) {
      const end = await startOf(c.last)
      from = await startOf(c.begin)
      await drag(from, { x: 1500, y: end.y })
      if (c.key.length === 1) await type(c.key)
      else await key(c.key)
      await saved(doc, text.replace(c.cut, c.becomes ?? ''), `sélection jusqu’en fin de paragraphe (${c.label})`)
      await key('ctrl+z')
      await sleep(300)
      text = await saved(doc, text, `suppression annulée (${c.label})`)
    }
    // Bouton relâché sur le schéma, sous le paragraphe : le point n'a pas d'équivalent dans la
    // source, la sélection reste où elle était et le schéma garde sa place (jamais collé au texte).
    {
      from = await startOf('le debut du texte')
      await drag(from, mid(box(shot(), MERMAID)))
      await key('Delete')
      xdo('key', 'ctrl+s')
      await sleep(800)
      const got = readFileSync(doc, 'utf8')
      check(got.includes('\n\n```mermaid\nflowchart LR') && got.includes('Autre compte rendu : '), 'sélection relâchée sur le schéma, Suppr', JSON.stringify(got.slice(300, 700)))
      await key('ctrl+z')
      await sleep(300)
      text = await saved(doc, text, 'suppression annulée (schéma)')
    }
    // Milieu de paragraphe, avant le lien : la frappe remplace la sélection, Retour arrière la supprime.
    for (const [label, press, becomes] of [['frappe', 'X', 'X'], ['Retour arrière', 'BackSpace', '']]) {
      from = await startOf('debut du')
      await drag(from, await startOf('texte,'))
      if (press.length === 1) await type(press)
      else await key(press)
      await saved(doc, text.replace('debut du texte,', `${becomes}texte,`), `sélection en milieu de paragraphe (${label})`)
      await key('ctrl+z')
      await sleep(300)
      text = await saved(doc, text, `suppression annulée (milieu, ${label})`)
    }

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
  // Fenêtre de la première instance détruite avant d'ouvrir la seconde (sinon `search` peut
  // tomber sur une fenêtre en cours de destruction).
  await new Promise((r) => (app.exitCode !== null || app.signalCode !== null ? r() : app.once('exit', r)))
  for (let i = 0; i < 50 && spawnSync('xdotool', ['search', '--name', '^Typocraft$']).status === 0; i++) await sleep(100)
  await races()
  if (failures.length) throw new Error(`${failures.length} cas en échec : ${failures.join(' ; ')}`)
}

/**
 * Frappes arrivées avant la réponse de Rust à une Entrée. Sur un gros document, chaque Entrée
 * reconstruit l'index des blocs : la réponse tarde de façon sûre, et la course se joue à coup sûr.
 */
async function races() {
  const doc = join(work, 'doc', 'courses.md')
  const filler = 'Remplissage du gros document, qui ralentit la réponse à chaque Entrée.\n\n'
  let text =
    'Coupe ici maintenant.\n\n> Citation paresseuse\nsuite paresseuse\n\nAccent sur Hello.\n\n' +
    filler.repeat(20000)
  writeFileSync(doc, text)
  const app = spawn(bin, [doc], { stdio: ['ignore', 'inherit', 'inherit'] })
  try {
    const win = xdo('search', '--sync', '--name', '^Typocraft$').trim().split('\n').pop()
    xdo('windowfocus', '--sync', win)
    await sleep(3000)

    // Frappe sans délai derrière l'Entrée : elle doit être reportée dans le texte confirmé.
    // Coupure devant une espace : le curseur confirmé tombe au début du mot, dans le nouveau
    // paragraphe.
    await clickOn('ici maintenant')
    await key('Right', 'Right', 'Right')
    xdo('key', '--delay', '1', 'Return', 'type', '--delay', '1', 'X')
    await sleep(1000)
    text = text.replace('Coupe ici maintenant.', 'Coupe ici\n\nXmaintenant.')
    text = await saved(doc, text, 'frappe sans délai après une Entrée devant une espace')

    // Citation suivie d'une ligne paresseuse : Entrée en fin de première ligne coupe le
    // paragraphe, la ligne paresseuse devient le nouveau paragraphe de la citation ; le bloc
    // confirmé reste la citation mais son texte change, et la frappe rapide est reportée.
    await clickOn('Citation paresseuse')
    await key('End')
    xdo('key', '--delay', '1', 'Return', 'type', '--delay', '1', 'X')
    await sleep(1000)
    text = text.replace('> Citation paresseuse\nsuite', '> Citation paresseuse\n>\n> Xsuite')
    text = await saved(doc, text, 'frappe sans délai après une Entrée dans une citation paresseuse')

    // Touche morte (^) sans délai après une Entrée, `e` après la réponse de Rust : la composition
    // (pré-édition du module de saisie simple de GTK) est en cours quand le bloc confirmé arrive,
    // le report de frappes attend sa fin. `edit` bloque la boucle GTK : les touches tapées pendant
    // le premier aller-retour passent après sa réponse, d'où une seconde Entrée, dont la réponse
    // tombe, elle, pendant la composition.
    const spare = run('xmodmap', ['-pke']).split('\n').find((l) => /^keycode\s+\d+ =\s*$/.test(l))
    run('xmodmap', ['-e', `${spare.trim()} dead_circumflex`])
    await clickOn('Hello')
    await key('Right', 'Right', 'Right')
    xdo('key', '--delay', '1', 'Return', 'Right', 'Return', 'dead_circumflex', 'sleep', '1.5', 'key', 'e')
    await sleep(1000)
    text = text.replace('Accent sur Hello.', 'Accent sur Hel\n\nl\n\nêo.')
    text = await saved(doc, text, 'touche morte en cours de composition au retour d’une Entrée')
  } finally {
    app.kill()
  }
}

main().catch((e) => {
  console.error(e.message ?? e)
  process.exit(1)
})
