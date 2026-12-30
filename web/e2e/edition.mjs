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
  // E2E_ONLY=sauts, selections, images, longdoc, navigation, span ou horsecran : ce seul cas, pour itérer sans rejouer toute la suite.
  const only = { sauts: jumps, selections, images, longdoc, navigation, span, horsecran: offscreen }[process.env.E2E_ONLY]
  if (only) {
    await only()
    if (failures.length) throw new Error(`${failures.length} cas en échec : ${failures.join(' ; ')}`)
    return
  }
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
    // source, la sélection reste où elle était, ligne vide traversée comprise : elle part avec le
    // texte, et le schéma reste un bloc à part (un bloc clôturé n'a pas besoin de ligne vide).
    {
      from = await startOf('le debut du texte')
      await drag(from, mid(box(shot(), MERMAID)))
      await key('Delete')
      xdo('key', 'ctrl+s')
      await sleep(800)
      const got = readFileSync(doc, 'utf8')
      check(got === text.replace(`${link}\n`, ''), 'sélection relâchée sur le schéma, Suppr', JSON.stringify(got.slice(40, 330)))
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
    // Nouvelle ligne, puis une autre : un seul `\n` à chaque fois.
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
    text = text.replace('Sous le schéma.\n', 'Sous le schéma.\nFin\n2\n')
    text = await saved(doc, text, 'nouvelle ligne sous le schéma')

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

    // Clic dans un paragraphe, fin de ligne, Entrée : nouvelle ligne, frappe rapide derrière.
    // Fin va au bout de la ligne affichée : le clic tombe sur la dernière, celle du dernier mot.
    const p = await caretAt('affichage')
    xdo('mousemove', String(p.x + 1), String(p.y + Math.floor(p.h / 2)), 'click', '1')
    await sleep(300)
    await key('End')
    await type(' AAA')
    // Le curseur passe aussitôt au début d'une nouvelle ligne, sous la précédente (8.png : il
    // restait sur la même ligne). Le cadre du proxy, quand il est dessiné, élargit la mesure de
    // quelques pixels vers la gauche.
    const lineStart = (c, prev) => Math.abs(c.x - l1.x) <= 6 && c.y > prev.y + 5
    const endAAA = await waitCaret()
    // Entrée écrit tout de suite : le curseur descend au retour de l'écriture, sans autre frappe.
    await key('Return')
    await sleep(300)
    const afterEnter = await waitCaret()
    await type('BBB', 1)
    const endBBB = await waitCaret()
    await key('shift+Return')
    await sleep(300)
    const afterBreak = await waitCaret()
    await type('CCC')
    check(lineStart(afterEnter, endAAA) && lineStart(afterBreak, endBBB) && endBBB.y >= afterEnter.y - 3,
      'curseur à la ligne dès l’Entrée et la Maj+Entrée', JSON.stringify({ endAAA, afterEnter, endBBB, afterBreak }))
    text = text.replace('même en grand affichage.\n', 'même en grand affichage. AAA\nBBB\nCCC\n')
    text = await saved(doc, text, 'Entrée puis Maj+Entrée en fin de paragraphe')

    // Entrée sans rien taper puis clic ailleurs : les deux lignes vides sont écrites. La vue a pu
    // défiler en suivant le curseur : la position du paragraphe se reprend.
    await key('Return', 'Return')
    const q = await caretAt('AAA')
    xdo('mousemove', String(q.x + 1), String(q.y + Math.floor(q.h / 2)), 'click', '1')
    await sleep(300)
    await key('End')
    await type('Z')
    text = text.replace(' AAA\nBBB\nCCC\n', ' AAAZ\nBBB\nCCC\n\n\n')
    text = await saved(doc, text, 'Entrée sans frappe : les lignes vides restent')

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

    // Milieu de paragraphe : coupe en deux lignes, curseur au début de la seconde.
    await clickOn('Suite du')
    await key('Return')
    await type('Ici ')
    text = text.replace('Dernier paragraphe. Suite du dernier.', 'Dernier paragraphe.\nIci Suite du dernier.')
    text = await saved(doc, text, 'Entrée au milieu d’un paragraphe')
  } finally {
    app.kill()
  }
  await closed(app)
  await races()
  await selections()
  await jumps()
  await images()
  await longdoc()
  await navigation()
  await span()
  await offscreen()
  if (failures.length) throw new Error(`${failures.length} cas en échec : ${failures.join(' ; ')}`)
}

/**
 * Fenêtre d'une instance détruite avant d'ouvrir la suivante (sinon `search` peut tomber sur
 * une fenêtre en cours de destruction).
 */
async function closed(app) {
  await new Promise((r) => (app.exitCode !== null || app.signalCode !== null ? r() : app.once('exit', r)))
  for (let i = 0; i < 50 && spawnSync('xdotool', ['search', '--name', '^Typocraft$']).status === 0; i++) await sleep(100)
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
    // Coupure devant une espace : le curseur confirmé tombe au début du mot, sur la nouvelle
    // ligne.
    await clickOn('ici maintenant')
    await key('Right', 'Right', 'Right')
    xdo('key', '--delay', '1', 'Return', 'type', '--delay', '1', 'X')
    await sleep(1000)
    text = text.replace('Coupe ici maintenant.', 'Coupe ici\nXmaintenant.')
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
    text = text.replace('Accent sur Hello.', 'Accent sur Hel\nl\nêo.')
    text = await saved(doc, text, 'touche morte en cours de composition au retour d’une Entrée')
  } finally {
    app.kill()
  }
  await closed(app)
}

/** Surlignage d'une sélection (`.md-sel` : --accent à 32 % sur fond blanc), relevé sur capture. */
const SEL = ['-fuzz', '3%', '-fill', 'black', '+opaque', '#B0CFF3', '-fill', 'white', '-opaque', '#B0CFF3']

/**
 * Rectangle du surlignage dans la page, ou null. La zone commence à `x0`, hors du panneau
 * latéral : à 84 dpi la page commence à 409 px, et un surlignage qui part du bord gauche de la
 * ligne y est coupé à 420 par la zone par défaut (il y paraissait commencer 11 px trop à droite).
 */
function selBox(file, x0 = 420) {
  const out = execFileSync('convert', [file, '-crop', `${1590 - x0}x${990 - TOP}+${x0}+${TOP}`, '+repage', ...SEL, '-format', '%@', 'info:'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const m = /^(\d+)x(\d+)\+(\d+)\+(\d+)$/.exec(out)
  if (!m || m[1] === '0' || m[2] === '0') return null
  return { x: Number(m[3]) + x0, y: Number(m[4]) + TOP, w: Number(m[1]), h: Number(m[2]) }
}

/** Clic au début de `token` (+ `dx`), une fois la vue immobile ; rend la position du curseur. */
async function clickAt(token, dx = 1) {
  let c = await caretAt(token)
  xdo('mousemove', String(c.x + dx), String(c.y + Math.floor(c.h / 2)), 'click', '1')
  for (let i = 0; i < 10; i++) {
    await sleep(400)
    const next = await caretAt(token)
    const still = next.x === c.x && next.y === c.y
    c = next
    if (still) break
  }
  xdo('mousemove', String(c.x + dx), String(c.y + Math.floor(c.h / 2)), 'click', '1')
  await sleep(400)
  return c
}

/**
 * Position du curseur posé par la recherche sur `token`. Juste après la recherche, la vue peut
 * encore bouger : la position est reprise jusqu'à deux fois la même.
 */
async function steadyAt(token) {
  let c = await caretAt(token)
  for (let n = 0; n < 10; n++) {
    await sleep(200)
    const next = await waitCaret()
    if (next.x === c.x && next.y === c.y) break
    c = next
  }
  return c
}

/** Le surlignage : une seule ligne, celle de `c`, de `x0` à `x1` à 4 pixels près (bord non vérifié si null). */
const oneLine = (hl, c, x0, x1) =>
  !!hl && hl.h <= c.h * 1.6 && Math.abs(hl.y + hl.h / 2 - (c.y + c.h / 2)) <= c.h / 2 &&
  (x0 === null || Math.abs(hl.x - x0) <= 4) && (x1 === null || Math.abs(hl.x + hl.w - x1) <= 4)

/**
 * Sélections dans un bloc : Maj+Origine et Maj+Fin vont au bout de la ligne affichée (pas de la
 * ligne de source que tient le proxy : tout un paragraphe replié, ou le marqueur d'un point de
 * liste), double clic = le mot, triple clic = le paragraphe ou le point de liste, comme dans
 * Typora. Chaque sélection est surlignée à l'écran, puis Retour arrière ou une frappe remplace
 * exactement ce qui l'est. Avant le correctif, rien n'était surligné et les clics ne
 * sélectionnaient rien.
 */
async function selections() {
  const doc = join(work, 'doc', 'selection.md')
  const word = (i) => `mot${String(i).padStart(2, '0')}`
  const words = Array.from({ length: 60 }, (_, i) => word(i))
  /** Source de `word(a)` jusqu'au début de `word(b)`. */
  const span = (a, b) => `${words.slice(a, b).join(' ')} `
  let text = [
    'Paragraphe simple pour essai.',
    '',
    `Long paragraphe ${words.join(' ')} et sa fin.`,
    '',
    '- premier point de liste',
    '- second point de liste',
    '',
    'Texte avec **gras** puis un [lien](https://example.org) et du `code` en fin.',
    '',
  ].join('\n')
  writeFileSync(doc, text)
  const app = spawn(bin, [doc], { stdio: ['ignore', 'inherit', 'inherit'] })
  try {
    const win = xdo('search', '--sync', '--name', '^Typocraft$').trim().split('\n').pop()
    xdo('windowfocus', '--sync', win)
    await sleep(3000)
    // Lignes affichées du long paragraphe, qui changent avec le DPI : premier mot de la deuxième
    // ligne, par dichotomie sur la hauteur du curseur posé par la recherche.
    const yOf = async (i) => (await steadyAt(word(i))).y
    const y0 = await yOf(0)
    let lo = 1
    let hi = words.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if ((await yOf(mid)) > y0) hi = mid
      else lo = mid + 1
    }
    const l2 = lo
    const left = (await steadyAt(word(l2))).x
    check(l2 > 6 && l2 + 6 < words.length, 'long paragraphe replié sur plusieurs lignes', `deuxième ligne au mot ${l2}`)
    const k1 = 3
    const k2 = l2 + 3
    /** Retour arrière ou frappe, contenu attendu, puis Ctrl+Z rend le texte. */
    const replaced = async (press, want, label) => {
      if (press.length === 1) await type(press)
      else await key(press)
      await saved(doc, want, label)
      await key('ctrl+z')
      await sleep(300)
      text = await saved(doc, text, `annulé (${label})`)
    }

    let c = await clickAt(word(k1))
    await key('shift+End')
    let hl = selBox(shot())
    check(oneLine(hl, c, c.x, null) && hl.x + hl.w > c.x + 200, 'Maj+Fin surligne jusqu’au bout de la ligne affichée', JSON.stringify({ hl, c }))
    await replaced('BackSpace', text.replace(span(k1, l2), ''), 'Maj+Fin sur une ligne repliée, Retour arrière')

    c = await clickAt(word(k2))
    await key('shift+Home')
    hl = selBox(shot(), left - 20)
    check(oneLine(hl, c, left, c.x), 'Maj+Origine surligne depuis le début de la ligne affichée', JSON.stringify({ hl, c, left }))
    await replaced('X', text.replace(span(l2, k2), 'X'), 'Maj+Origine sur une ligne repliée, frappe')

    // Fin puis Fin, Origine puis Origine : on reste sur la ligne ; comme Typora, le curseur est
    // après l'espace de coupure, au début du premier mot de la ligne suivante.
    const atWrap = text.replace(`${word(l2 - 1)} ${word(l2)}`, `${word(l2 - 1)} Z${word(l2)}`)
    await clickAt(word(k1))
    await key('End', 'End')
    await replaced('Z', atWrap, 'Fin deux fois sur une ligne repliée')
    await clickAt(word(k2))
    await key('Home', 'Home')
    await replaced('Z', atWrap, 'Origine deux fois sur une ligne repliée')

    // Point de liste : le marqueur reste.
    c = await clickAt('point de liste')
    await key('shift+Home')
    hl = selBox(shot())
    check(oneLine(hl, c, null, c.x), 'Maj+Origine surligné dans une liste', JSON.stringify({ hl, c }))
    await replaced('BackSpace', text.replace('- premier point', '- point'), 'Maj+Origine dans une liste')

    // Ligne d'un seul tenant (même ligne de source) : le contenu était déjà juste, rien n'était surligné.
    c = await clickAt('puis un')
    await key('shift+End')
    hl = selBox(shot())
    check(oneLine(hl, c, c.x, null), 'Maj+Fin surligné sur une ligne mise en forme', JSON.stringify({ hl, c }))
    await replaced('BackSpace', text.replace('puis un [lien](https://example.org) et du `code` en fin.', ''), 'Maj+Fin sur une ligne mise en forme')
    c = await clickAt('essai')
    await key('shift+Left', 'shift+Left', 'shift+Left')
    hl = selBox(shot())
    check(oneLine(hl, c, null, c.x) && hl.w < c.h * 2, 'Maj+flèche gauche surlignée', JSON.stringify({ hl, c }))
    await replaced('BackSpace', text.replace('pour essai', 'poessai'), 'Maj+flèche gauche')

    // Double et triple clic au milieu d'un mot, puis une frappe.
    const clicks = async (token, n) => {
      const at = await clickAt(token)
      await sleep(800)
      xdo('mousemove', String(at.x + Math.floor(at.h / 2)), String(at.y + Math.floor(at.h / 2)), 'click', '--repeat', String(n), '--delay', '80', '1')
      await sleep(500)
      return { at, hl: selBox(shot()) }
    }
    let r = await clicks(word(5), 2)
    check(oneLine(r.hl, r.at, r.at.x, null) && r.hl.w < r.at.h * 5, 'double clic : mot surligné', JSON.stringify(r))
    await replaced('Q', text.replace(word(5), 'Q'), 'double clic sur un mot')
    r = await clicks('gras', 2)
    check(oneLine(r.hl, r.at, null, null), 'double clic dans le gras : mot surligné', JSON.stringify(r))
    await replaced('Q', text.replace('**gras**', '**Q**'), 'double clic dans le gras')
    r = await clicks(word(5), 3)
    check(!!r.hl && r.hl.h >= r.at.h * 2.5, 'triple clic : paragraphe surligné', JSON.stringify(r))
    await replaced('Q', text.replace(/Long paragraphe [^\n]*/, 'Q'), 'triple clic dans un paragraphe')
    r = await clicks('second', 3)
    check(oneLine(r.hl, r.at, r.at.x, null), 'triple clic : point de liste surligné', JSON.stringify(r))
    await replaced('Q', text.replace('- second point de liste', '- Q'), 'triple clic dans un point de liste')
  } finally {
    app.kill()
  }
  await closed(app)
}

/**
 * Origine / Fin avec Maj loin dans un long document (300 blocs, cibles à 80 %) : le surlignage
 * tient sur la ligne affichée du curseur et Retour arrière ou la frappe n'emporte qu'elle, dans
 * un paragraphe replié, un paragraphe à retours simples, un point de liste et une citation, puis
 * après un défilement qui a emmené le curseur hors de la vue (son bloc démonté, ou encore monté)
 * et après une descente aux flèches.
 */
async function longdoc() {
  const doc = join(work, 'doc', 'longdoc.md')
  const words = (stem, n) => Array.from({ length: n }, (_, i) => `${stem}${String(i).padStart(2, '0')}`)
  const a = words('alfa', 60)
  const b = words('bravo', 48)
  const parts = Array.from({ length: 300 }, (_, i) => `Remplissage ${i}, une seule ligne affichée, assez longue pour y viser le milieu.`)
  parts[0] = '# Long document'
  parts[240] = `${a.join(' ')} et sa fin.`
  parts[246] = Array.from({ length: 6 }, (_, i) => b.slice(i * 8, i * 8 + 8).join(' ')).join('\n')
  const c = words('charli', 50)
  const d = words('delta', 50)
  parts[252] = `- ${c.join(' ')} et sa fin.`
  parts[258] = `> ${d.join(' ')} et sa fin.`
  const text = `${parts.join('\n\n')}\n`
  writeFileSync(doc, text)
  const app = spawn(bin, [doc], { stdio: ['ignore', 'inherit', 'inherit'] })
  try {
    const win = xdo('search', '--sync', '--name', '^Typocraft$').trim().split('\n').pop()
    xdo('windowfocus', '--sync', win)
    await sleep(3000)
    /** Ctrl+Z jusqu'à retrouver le document de départ : chaque cas repart de lui. */
    const restore = async (label) => {
      for (let i = 0; i < 3 && readFileSync(doc, 'utf8') !== text; i++) {
        await key('ctrl+z', 'ctrl+s')
        await sleep(500)
      }
      await saved(doc, text, `annulé (${label})`)
    }
    /** Maj+Fin ou Maj+Origine depuis `at` : surlignage d'une ligne, Retour arrière, contenu `want`. */
    const select = async (press, at, left, want, label) => {
      await key(press)
      await sleep(300)
      const hl = selBox(shot(), left - 20)
      const ok = press === 'shift+End' ? oneLine(hl, at, at.x, null) : oneLine(hl, at, left, at.x)
      check(ok, `${label} : surlignage d’une ligne`, JSON.stringify({ hl, at, left }))
      await key('BackSpace')
      await saved(doc, want, label)
      await restore(label)
    }
    const span = (ws, from, to) => `${ws.slice(from, to).join(' ')} `
    /** Paragraphe, point ou citation replié : curseur au milieu de la deuxième ligne affichée. */
    const wrapped = async (name, ws) => {
      const yOf = async (i) => (await steadyAt(ws[i])).y
      /** Premier mot de la ligne affichée qui suit celle du mot `from`, par dichotomie. */
      const nextLine = async (from) => {
        const y0 = await yOf(from)
        let lo = from + 1
        let hi = ws.length - 1
        while (lo < hi) {
          const mid = (lo + hi) >> 1
          if ((await yOf(mid)) > y0) hi = mid
          else lo = mid + 1
        }
        return lo
      }
      const l2 = await nextLine(0)
      const l3 = await nextLine(l2)
      const left = (await steadyAt(ws[l2])).x
      check(l3 - l2 > 4 && l3 + 4 < ws.length, `${name} : replié sur plusieurs lignes`, JSON.stringify({ l2, l3 }))
      const k = (l2 + l3) >> 1
      await select('shift+End', await clickAt(ws[k]), left, text.replace(span(ws, k, l3), ''), `${name}, Maj+Fin`)
      await select('shift+Home', await clickAt(ws[k]), left, text.replace(span(ws, l2, k), ''), `${name}, Maj+Origine`)
      return { l3, left, k }
    }

    const first = await wrapped('A paragraphe replié', a)

    const left = (await steadyAt(b[16])).x
    const lineB = 'B retours simples'
    check((await steadyAt(b[16])).y === (await steadyAt(b[23])).y, `${lineB} : la ligne de source tient sur une ligne affichée`)
    await select('shift+End', await clickAt(b[20]), left, text.replace(b.slice(20, 24).join(' '), ''), `${lineB}, Maj+Fin`)
    await select('shift+Home', await clickAt(b[20]), left, text.replace(span(b, 16, 20), ''), `${lineB}, Maj+Origine`)

    await wrapped('C point de liste', c)
    await wrapped('D citation', d)

    // Curseur sur A, puis la molette l'emmène hors de la vue : Maj+Fin et la frappe le ramènent.
    const away = async (name, scroll) => {
      const at = await clickAt(a[first.k])
      xdo('mousemove', String(at.x), String(at.y))
      await scroll()
      await sleep(1500)
      check(!caretBox(shot()), `${name} : curseur hors de la vue`)
      await key('shift+End')
      await sleep(700)
      await type('ZZ')
      await sleep(500)
      check(!!caretBox(shot()), `${name} : la vue revient sur le curseur`)
      await saved(doc, text.replace(span(a, first.k, first.l3), 'ZZ'), `${name} : la frappe remplace la fin de la ligne affichée`)
      await restore(name)
    }
    await away('E bloc démonté', async () => xdo('click', '--repeat', '100', '--delay', '20', '4'))
    // Vers le haut, les blocs restent montés loin sous la vue (marge de rendu).
    await away('G bloc monté, ligne sous la vue', async () => {
      for (let i = 0; i < 20 && caretBox(shot()); i++) {
        xdo('click', '--repeat', '4', '--delay', '30', '4')
        await sleep(500)
      }
    })

    // Jeton sans accent : `xdotool type` les refuse ici. La première flèche Bas d'un paragraphe
    // d'une ligne mène au bout de celle-ci : 20 flèches Gauche ramènent le curseur dedans.
    await clickAt('Remplissage 150,', 300)
    xdo('key', '--repeat', '40', '--delay', '100', 'Down')
    await sleep(1500)
    xdo('key', '--repeat', '20', '--delay', '50', 'Left')
    await sleep(800)
    const at = await waitCaret()
    await key('shift+End')
    await sleep(300)
    const hl = selBox(shot())
    check(oneLine(hl, at, at.x, null), 'F après 40 flèches Bas : surlignage d’une ligne', JSON.stringify({ hl, at }))
    await key('BackSpace', 'ctrl+s')
    await sleep(1000)
    const got = readFileSync(doc, 'utf8').split('\n')
    const was = text.split('\n')
    const changed = was.flatMap((line, i) => (line === got[i] ? [] : [i]))
    const i = changed[0]
    // Partie de la ligne 300, une ligne vide sur deux : 40 flèches descendent de 20 paragraphes, la
    // colonne gardée à travers les lignes vides, et Gauche reste dans le paragraphe (ligne 340).
    check(
      got.length === was.length && changed.length === 1 && was[i].startsWith(got[i]) &&
        was[i].length - got[i].length > 10 && i === 340,
      'F après 40 flèches Bas : Maj+Fin n’emporte que la fin de la ligne',
      JSON.stringify(changed.slice(0, 3).map((n) => [n, got[n]])),
    )
  } finally {
    app.kill()
  }
  await closed(app)
}

/**
 * Navigation dans un document de 200 blocs : Ctrl+Origine et Ctrl+Fin mènent au début et à la fin,
 * Page précédente et Page suivante avancent d'une page, le curseur à la même hauteur d'écran ;
 * avec Maj la sélection s'étend jusque-là et la frappe la remplace.
 */
async function navigation() {
  const doc = join(work, 'doc', 'navigation.md')
  const parts = Array.from({ length: 200 }, (_, i) => `Jalon${String(i).padStart(3, '0')} : une seule ligne affichée, assez longue pour viser dedans.`)
  parts[0] = 'DEBUT du document'
  parts[199] = 'Dernier bloc, FIN'
  const text = `${parts.join('\n\n')}\n`
  writeFileSync(doc, text)
  const app = spawn(bin, [doc], { stdio: ['ignore', 'inherit', 'inherit'] })
  try {
    const win = xdo('search', '--sync', '--name', '^Typocraft$').trim().split('\n').pop()
    xdo('windowfocus', '--sync', win)
    await sleep(3000)
    /** Ctrl+Z jusqu'à retrouver le document de départ : chaque cas repart de lui. */
    const restore = async (label) => {
      for (let i = 0; i < 5 && readFileSync(doc, 'utf8') !== text; i++) {
        await key('ctrl+z', 'ctrl+s')
        await sleep(500)
      }
      await saved(doc, text, `annulé (${label})`)
    }
    const press = async (k) => {
      await key(k)
      await sleep(700)
    }
    /** `add` à la fin de `s`, qui finit par `\n` : sur la dernière ligne, vide. */
    const atEnd = (s, add) => `${s}${add}`

    await press('ctrl+End')
    await type('ZZ')
    await saved(doc, atEnd(text, 'ZZ'), 'document à peine ouvert : Ctrl+Fin puis frappe')
    await restore('document à peine ouvert')

    await clickAt('Jalon100')
    await press('ctrl+End')
    await type('ZZ')
    check(!!caretBox(shot()), 'Ctrl+Fin : curseur à l’écran')
    await saved(doc, atEnd(text, 'ZZ'), 'Ctrl+Fin va à la fin du document')
    await restore('Ctrl+Fin')

    await clickAt('Jalon100')
    await press('ctrl+Home')
    await type('YY')
    check(!!caretBox(shot()), 'Ctrl+Origine : curseur à l’écran')
    await saved(doc, `YY${text}`, 'Ctrl+Origine va au début du document')
    await restore('Ctrl+Origine')

    const cut = text.indexOf('Jalon100')
    await clickAt('Jalon100')
    await press('ctrl+shift+End')
    await key('BackSpace')
    await saved(doc, text.slice(0, cut), 'Ctrl+Maj+Fin sélectionne jusqu’à la fin du document')
    await restore('Ctrl+Maj+Fin')

    await clickAt('Jalon100')
    await press('ctrl+shift+Home')
    await press('ctrl+c')
    await type('X')
    await saved(doc, `X${text.slice(cut)}`, 'Ctrl+Maj+Origine sélectionne jusqu’au début du document, Ctrl+C la garde')
    await restore('Ctrl+Maj+Origine')

    /** Frappe `ZZ` au curseur, enregistre et rend sa position dans le fichier (-1 si autre chose a changé). */
    const mark = async () => {
      await type('ZZ')
      await key('ctrl+s')
      await sleep(1000)
      const got = readFileSync(doc, 'utf8')
      return got.replace('ZZ', '') === text ? got.indexOf('ZZ') : -1
    }

    await press('ctrl+Home')
    const top = await waitCaret()
    for (let i = 0; i < 3; i++) await press('Next')
    const low = caretBox(shot())
    check(!!low && Math.abs(low.y - top.y) <= top.h * 1.5, 'Page suivante : curseur à la même hauteur d’écran', JSON.stringify({ top, low }))
    let at = await mark()
    check(at > text.indexOf('Jalon040') && at < text.indexOf('Jalon090'), 'Page suivante trois fois : trois pages plus bas', `position ${at}`)
    await restore('Page suivante')

    await press('ctrl+Home')
    for (const k of ['Next', 'Next', 'Next', 'Prior', 'Prior', 'Prior']) await press(k)
    at = await mark()
    check(at >= 0 && at <= parts[0].length, 'Page précédente trois fois : retour dans le premier bloc', `position ${at}`)
    await restore('Page précédente')

    await press('ctrl+Home')
    xdo('key', '--repeat', '20', '--delay', '150', 'Next')
    await sleep(1500)
    await type('ZZ')
    await saved(doc, atEnd(text, 'ZZ'), 'Page suivante tenue jusqu’en bas : fin du dernier bloc')
    await restore('Page suivante tenue')

    // Le point d'arrivée est relevé sans Maj depuis le même clic, puis la sélection doit s'y arrêter.
    for (const [k, name] of [['Next', 'Page suivante'], ['Prior', 'Page précédente']]) {
      const from = async () => {
        await press('ctrl+Home')
        await clickAt('Jalon100')
      }
      await from()
      await press(k)
      const to = await mark()
      await restore(`${name}, point d’arrivée`)
      await from()
      await press(`shift+${k}`)
      await key('BackSpace')
      const [a, b] = [Math.min(cut, to), Math.max(cut, to)]
      check(to >= 0 && b - a > 500, `Maj+${name} : plusieurs blocs`, JSON.stringify({ cut, to }))
      await saved(doc, text.slice(0, a) + text.slice(b), `Maj+${name} sélectionne jusqu’au point d’arrivée`)
      await restore(`Maj+${name}`)
    }
  } finally {
    app.kill()
  }
  await closed(app)
}

/**
 * Presse-papiers et sélection, relu par un collage à la fin du document : Ctrl+C copie exactement
 * la sélection, entre blocs comme dans un seul bloc, et le bloc entier sans sélection ; Ctrl+X
 * la copie puis la retire.
 */
async function span() {
  const doc = join(work, 'doc', 'span.md')
  const parts = ['Alpha en tête.', 'Bravo deuxième bloc.', 'Charlie troisième bloc.', 'Delta quatrième bloc.', 'Echo cinquième bloc.', 'Foxtrot à la fin.']
  const text = `${parts.join('\n\n')}\n`
  writeFileSync(doc, text)
  const app = spawn(bin, [doc], { stdio: ['ignore', 'inherit', 'inherit'] })
  try {
    const win = xdo('search', '--sync', '--name', '^Typocraft$').trim().split('\n').pop()
    xdo('windowfocus', '--sync', win)
    await sleep(3000)
    const press = async (k) => {
      await key(k)
      await sleep(700)
    }
    const restore = async (label) => {
      for (let i = 0; i < 5 && readFileSync(doc, 'utf8') !== text; i++) {
        await key('ctrl+z', 'ctrl+s')
        await sleep(500)
      }
      await saved(doc, text, `annulé (${label})`)
    }
    /** Colle à la fin de `base`, qui doit alors finir par `add`. */
    const pasted = async (base, add, label) => {
      await press('ctrl+End')
      await press('ctrl+v')
      await saved(doc, `${base}${add}`, label)
      await restore(label)
    }

    // Document à peine ouvert, sans clic : Ctrl+A surligne tout et la frappe le remplace.
    await press('ctrl+a')
    const all = selBox(shot())
    check(!!all && all.h > 100, 'Ctrl+A surligne tout le document', JSON.stringify(all))
    await press('Z')
    await key('ctrl+s')
    await saved(doc, 'Z', 'Ctrl+A sans clic puis frappe : le document est remplacé')
    await restore('Ctrl+A puis frappe')

    await clickAt('Bravo')
    await press('ctrl+a')
    await press('Right')
    // À 144 dpi, WebKit n'a pas fini de repeindre à la première capture.
    await sleep(2000)
    const after = shot()
    check(!selBox(after), 'Flèche droite après Ctrl+A retire le surlignage', `${JSON.stringify(selBox(after))} ${after}`)
    await press('Z')
    await key('ctrl+s')
    await saved(doc, `${text}Z`, 'Flèche droite après Ctrl+A : curseur à la fin du document')
    await restore('Ctrl+A puis flèche')

    // Mode source : Ctrl+A est celui du champ.
    await press('ctrl+e')
    await press('ctrl+a')
    await press('Z')
    await key('ctrl+s')
    await saved(doc, 'Z', 'Ctrl+A en mode source sélectionne le source')
    await restore('Ctrl+A en mode source')
    await press('ctrl+e')

    await clickAt('Charlie')
    await press('ctrl+shift+End')
    await press('ctrl+c')
    await pasted(text, text.slice(text.indexOf('Charlie')), 'Ctrl+C sur une sélection entre blocs la copie à l’identique')

    await clickAt('Bravo')
    await key(...Array(5).fill('shift+Right'))
    await press('ctrl+c')
    await pasted(text, 'Bravo', 'Ctrl+C sur une sélection dans un bloc ne copie qu’elle')

    // Mise en forme au clavier : Ctrl+B et Ctrl+I entourent la sélection, une seconde frappe l'ôte.
    await clickAt('Bravo')
    await key(...Array(5).fill('shift+Right'))
    await press('ctrl+b')
    await saved(doc, text.replace('Bravo', '**Bravo**'), 'Ctrl+B met la sélection en gras')
    await press('ctrl+z')
    await saved(doc, text, 'Ctrl+Z annule le gras en une fois')
    await clickAt('Bravo')
    await key(...Array(5).fill('shift+Right'))
    await press('ctrl+i')
    await saved(doc, text.replace('Bravo', '*Bravo*'), 'Ctrl+I met la sélection en italique')
    await key('ctrl+z', 'ctrl+s')
    await sleep(500)
    await restore('Ctrl+I')
    await clickAt('Bravo')
    await press('ctrl+b')
    await type('Z')
    await saved(doc, text.replace('Bravo', '**Z**Bravo'), 'Ctrl+B sans sélection pose une paire de marques, le texte tapé s’y place')
    await restore('Ctrl+B sans sélection')

    // Espaces successifs : chaque espace tapée avance le curseur d'une case, sans les replier en une seule.
    await clickAt('Bravo')
    await press('Home')
    await key(...Array(5).fill('Right'))
    await sleep(500)
    const x0 = (await waitCaret()).x
    await type(' ')
    await sleep(500)
    const x1 = (await waitCaret()).x
    await type('  ')
    await sleep(500)
    const x3 = (await waitCaret()).x
    check(x1 > x0 && x3 - x0 > 2.5 * (x1 - x0), 'trois espaces avancent le curseur de trois cases', `${x0} ${x1} ${x3}`)
    await saved(doc, text.replace('Bravo', 'Bravo   '), 'trois espaces tapées sont dans le fichier')
    await restore('espaces successifs')

    // Espaces en fin de paragraphe : le rendu les retire, le curseur les parcourt quand même.
    await clickAt('Echo')
    await press('End')
    const b0 = await waitCaret()
    const e0 = b0.x
    await type(' ')
    await sleep(2000)
    const b1 = await waitCaret()
    const e1 = b1.x
    await type('  ')
    await sleep(500)
    const b3 = await waitCaret()
    const e3 = b3.x
    check(e1 > e0 && e3 - e0 > 2.5 * (e1 - e0), 'trois espaces en fin de paragraphe avancent le curseur de trois cases', `${e0} ${e1} ${e3}`)
    await saved(doc, text.replace('Echo cinquième bloc.', 'Echo cinquième bloc.   '), 'espaces de fin dans le fichier')
    await restore('espaces de fin')

    await clickAt('Delta')
    await press('ctrl+c')
    await pasted(text, parts[3], 'Ctrl+C sans sélection copie le bloc')

    await clickAt('Bravo')
    await press('ctrl+shift+End')
    await press('ctrl+a')
    await press('ctrl+c')
    await clickAt('Echo')
    await press('ctrl+v')
    await saved(doc, text.replace('Echo', `${text}Echo`), 'Ctrl+A après une sélection entre blocs : Ctrl+C copie tout le document')
    await restore('Ctrl+A puis Ctrl+C')

    const head = parts.slice(0, 3).join('\n\n')
    const rest = text.slice(head.length)
    await clickAt('Charlie')
    await press('End')
    await press('ctrl+shift+Home')
    await press('ctrl+x')
    await saved(doc, rest, 'Ctrl+X sur une sélection entre blocs la retire')
    await pasted(rest, head, 'Ctrl+X puis Ctrl+V : le texte coupé est à la fin, à l’identique')

    await clickAt('Bravo')
    await key(...Array(5).fill('shift+Right'))
    await press('ctrl+x')
    const without = text.replace('Bravo', '')
    await saved(doc, without, 'Ctrl+X sur une sélection dans un bloc la retire')
    await pasted(without, 'Bravo', 'Ctrl+X dans un bloc puis Ctrl+V : le texte coupé est à la fin')

    for (const [k, name] of [['ctrl+BackSpace', 'Ctrl+Retour arrière'], ['ctrl+Delete', 'Ctrl+Suppr']]) {
      await clickAt('Charlie')
      await press('End')
      await press('ctrl+shift+Home')
      await press(k)
      check(!!caretBox(shot()), `${name} : curseur à l’écran`)
      await saved(doc, rest, `${name} sur une sélection entre blocs ne retire qu’elle`)
      await restore(name)
    }

    /** Depuis le bout de la ligne de Bravo (`End`) ou le début de `token`, `keys` puis `then`. */
    const word = async (token, keys, then, want, label) => {
      await clickAt(token)
      if (token === 'Bravo') await press('End')
      for (const k of keys) await press(k)
      await then()
      await saved(doc, want, label)
      await restore(label)
    }
    const z = () => type('Z')
    const del = () => press('BackSpace')
    await word('Bravo', ['ctrl+Right'], z, text.replace('Charlie', 'CharlieZ'), 'Ctrl+Droite en fin de bloc va au bout du premier mot du suivant')
    await word('Charlie', ['ctrl+Left'], z, text.replace('deuxième bloc', 'deuxième Zbloc'), 'Ctrl+Gauche en début de bloc va au début du dernier mot du précédent')
    await word('Bravo', ['ctrl+shift+Right'], del, text.replace('\n\nCharlie', ''), 'Ctrl+Maj+Droite en fin de bloc sélectionne jusqu’au premier mot du suivant')
    await word('Delta', ['ctrl+Right'], z, text.replace('Delta', 'DeltaZ'), 'Ctrl+Droite au milieu d’un bloc inchangé')

    // La sélection part du bout de Bravo, un premier saut l'amène sur Charlie : sa largeur suit.
    const widths = []
    const measure = async () => widths.push(selBox(shot())?.w ?? 0)
    const span3 = ['ctrl+shift+Right', 'ctrl+shift+Right', 'ctrl+shift+Right']
    const grow = async () => {
      await measure()
      await press('ctrl+shift+Left')
      await measure()
      await del()
    }
    await word('Bravo', span3.slice(0, 1), measure, text, 'Ctrl+Maj+Droite : un mot surligné')
    await word('Bravo', span3, grow, text.replace('\n\nCharlie troisième ', ''), 'Ctrl+Maj+Gauche réduit la sélection entre blocs d’un mot')
    check(widths[0] > 0 && widths[1] > widths[0] && widths[2] < widths[1] && widths[2] > widths[0], 'le surlignage suit la sélection mot par mot', JSON.stringify(widths))
    await word('Bravo', span3, del, text.replace('\n\nCharlie troisième bloc', ''), 'Ctrl+Maj+Droite étend la sélection entre blocs mot par mot')
    await word('Bravo', ['ctrl+shift+Right', 'ctrl+Left'], z, text.replace('deuxième bloc.', 'deuxième bloc.Z'), 'Ctrl+Gauche replie la sélection entre blocs sur son début')

    /** `copy` copie, puis le texte est collé sur la sélection des trois premiers blocs. */
    const over = async (copy, clip, label) => {
      await copy()
      await press('ctrl+c')
      await clickAt('Charlie')
      await press('End')
      await press('ctrl+shift+Home')
      await press('ctrl+v')
      await saved(doc, clip + rest, label)
      await restore(label)
    }
    await over(async () => {
      await clickAt('Foxtrot')
      await key(...Array(7).fill('shift+Right'))
    }, 'Foxtrot', 'Ctrl+V remplace une sélection entre blocs, une seule fois')
    await over(async () => {
      await clickAt('Echo')
      await press('ctrl+shift+End')
    }, text.slice(text.indexOf('Echo')), 'Ctrl+V de plusieurs lignes sur une sélection entre blocs')

    // Sélection entre blocs ramenée à son ancre : il ne reste qu'un curseur, Ctrl+V colle là.
    await clickAt('Foxtrot')
    await key(...Array(7).fill('shift+Right'))
    await press('ctrl+c')
    await clickAt('Charlie')
    await press('End')
    await press('ctrl+shift+Home')
    await press('ctrl+shift+End')
    await clickAt('Charlie')
    await press('End')
    await press('shift+Down')
    await press('shift+Up')
    await press('ctrl+v')
    await saved(doc, text.replace(/(Charlie[^\n]*)/, '$1Foxtrot'), 'Ctrl+V après une sélection revenue à son ancre colle au curseur')
    await restore('collage au curseur')
  } finally {
    app.kill()
  }
  await closed(app)
}

/**
 * Curseur laissé hors de la vue par la molette : la frappe ou la flèche ramène la vue dessus,
 * sans rien perdre ni doubler.
 */
async function offscreen() {
  const doc = join(work, 'doc', 'horsecran.md')
  const parts = Array.from({ length: 200 }, (_, i) => `Jalon${String(i).padStart(3, '0')} : une seule ligne affichée, assez longue pour viser dedans.`)
  const text = `${parts.join('\n\n')}\n`
  writeFileSync(doc, text)
  const app = spawn(bin, [doc], { stdio: ['ignore', 'inherit', 'inherit'] })
  try {
    const win = xdo('search', '--sync', '--name', '^Typocraft$').trim().split('\n').pop()
    xdo('windowfocus', '--sync', win)
    await sleep(3000)
    const restore = async (label) => {
      for (let i = 0; i < 5 && readFileSync(doc, 'utf8') !== text; i++) {
        await key('ctrl+z', 'ctrl+s')
        await sleep(500)
      }
      await saved(doc, text, `annulé (${label})`)
    }
    /** Clic sur le jeton, puis la molette emmène la vue loin du curseur. */
    const away = async (button, label) => {
      await clickAt('Jalon100')
      xdo('click', '--repeat', '100', '--delay', '10', button)
      await sleep(1500)
      check(!caretBox(shot()), `${label} : curseur hors de la vue au départ`)
    }
    const back = async (label) => {
      await sleep(700)
      check(!!caretBox(shot()), `${label} : la vue revient sur le curseur`)
    }
    const at = text.indexOf('Jalon100')
    for (const [button, label] of [['5', 'frappe après la molette vers le bas'], ['4', 'frappe après la molette vers le haut']]) {
      await away(button, label)
      await type('ZZ')
      await back(label)
      await saved(doc, text.replace('Jalon100', 'ZZJalon100'), `${label} : écrite au curseur`)
      await restore(label)
    }

    await away('5', 'flèche Droite')
    await key('Right')
    await back('flèche Droite')
    await type('Z')
    await saved(doc, text.replace('Jalon100', 'JZalon100'), 'flèche Droite hors de la vue : un caractère plus loin')
    await restore('flèche Droite')

    // La colonne d'arrivée n'est pas vérifiée : seulement plus bas, et rien de perdu.
    await away('5', 'flèche Bas')
    await key('Down')
    await back('flèche Bas')
    await type('Z')
    await key('ctrl+s')
    await sleep(1000)
    const got = readFileSync(doc, 'utf8')
    check(got.replace('Z', '') === text && got.indexOf('Z') > at, 'flèche Bas hors de la vue : le curseur descend', `position ${got.indexOf('Z')}, départ ${at}`)
    await restore('flèche Bas')
  } finally {
    app.kill()
  }
  await closed(app)
}

/**
 * Affichage immobile pendant l'édition, dans un long document (titres, code, tableau, schéma,
 * formules au-dessus et en dessous) : frappes puis Retour arrière de mots jusqu'à ce que le
 * paragraphe gagne puis perde des lignes repliées. Chaque capture, comparée à celle d'avant la
 * première frappe, ne doit rien changer au-dessus de la ligne du curseur : un saut de la vue
 * décale tout le texte, et c'est insupportable en écrivant. À la fin, la page entière est
 * revenue exactement comme avant. Cinq cas : fin de paragraphe et début de ligne au milieu du
 * document, fin d'un paragraphe à formule en tête dont le haut est au-dessus de la vue (formule
 * redessinée à chaque touche), avant-dernier et dernier paragraphes à fond de page (là où le
 * navigateur rabote le défilement quand la hauteur totale diminue).
 */
async function jumps() {
  const doc = join(work, 'doc', 'sauts.md')
  const lorem =
    'texte de remplissage assez long pour que le paragraphe se replie sur plusieurs lignes affichées, ' +
    'avec des mots courts et d’autres un peu plus longs que les précédents, jusqu’à la fin de la phrase'
  const parts = []
  for (let s = 0; s < 36; s++) {
    parts.push(`## Section ${s}`)
    parts.push(`Paragraphe ${s} : ${lorem}, ${lorem}.`)
    if (s % 5 === 1) parts.push('```text\nligne a\nligne b\nligne c\n```')
    if (s % 7 === 2) parts.push('| Colonne | Valeur |\n| --- | --- |\n| alpha | 1 |\n| beta | 2 |')
    if (s % 9 === 3) parts.push('```mermaid\nflowchart LR\n  A[Saisie] --> B[Rendu] --> C[Fichier]\n```')
    if (s % 6 === 4) parts.push('Formule $E = mc^2$ dans la phrase, puis :\n\n$$\\int_0^1 x^2 dx = \\frac{1}{3}$$')
    if (s % 4 === 0) parts.push(`- point ${s} a\n- point ${s} b`)
    if (s === 18) {
      parts.push(`Cible au milieu : ${lorem}, ${lorem}, jusqu’à ZZMIDFIN`)
      parts.push(`Cible début de ligne ZZDEB : ${lorem}, ${lorem}, ${lorem}.`)
    }
    if (s === 27) {
      // Lignes forcées (`\` en fin de ligne), courtes : même nombre de lignes affichées à tout DPI.
      // Le mot cible reste dans le premier écran après la recherche, qui montre le haut du bloc,
      // et la formule sort de la vue quand le curseur monte en haut de page. `\Huge X` : la ligne
      // grandit une fois la formule dessinée, et le rendu de KaTeX ne contient que des caractères
      // de la source (le curseur se place encore dans le paragraphe).
      const lines = Array.from({ length: 14 }, (_, k) => `ligne ${k + 1} du paragraphe à formule, courte\\`)
      parts.push(['Formule $\\Huge X$ en tête\\', ...lines, 'jusqu’à ZZFORM'].join('\n'))
    }
  }
  parts.push(`Avant-dernier paragraphe : ${lorem}, jusqu’à ZZPEN`)
  parts.push('> Une citation courte')
  parts.push(`Dernier paragraphe : ${lorem}, jusqu’à ZZLAST`)
  const text = `${parts.join('\n\n')}\n`
  writeFileSync(doc, text)
  const app = spawn(bin, [doc], { stdio: ['ignore', 'inherit', 'inherit'] })
  try {
    const win = xdo('search', '--sync', '--name', '^Typocraft$').trim().split('\n').pop()
    // Fenêtre créée mais pas encore affichée : le focus échoue (BadMatch), on réessaie.
    for (let i = 0; ; i++) {
      try {
        xdo('windowfocus', '--sync', win)
        break
      } catch (e) {
        if (i >= 30) throw e
        await sleep(200)
      }
    }
    await sleep(3000)
    /** Le curseur, une fois la vue immobile (deux captures identiques de suite). */
    const steady = async () => {
      let c = await waitCaret()
      for (let n = 0; n < 12; n++) {
        await sleep(250)
        const next = await waitCaret()
        if (next.x === c.x && next.y === c.y) return next
        c = next
      }
      return c
    }
    const words = ' mot mot'
    const steps = 24
    /**
     * `token` : le mot où l'on clique (début de mot). `end` : Fin d'abord (le mot est alors le
     * dernier du paragraphe). `bottom` : vue poussée à fond de page avant de taper. `high` :
     * curseur en haut de page, le haut de son bloc au-dessus de la vue. `insert` : texte source
     * juste après lequel les mots arrivent.
     */
    const scenario = async (label, token, { end, bottom, high, insert }) => {
      // E2E_CAS=avant-dernier : ce seul cas (nom partiel).
      if (process.env.E2E_CAS && !label.includes(process.env.E2E_CAS)) return
      await clickOn(token)
      let c = await steady()
      if (bottom) {
        xdo('click', '--repeat', '40', '--delay', '30', '5')
        await sleep(800)
      } else {
        // Curseur dans la moitié basse de la page (en haut avec `high`) : au-dessus, de quoi voir
        // le moindre décalage.
        const [lo, hi] = high ? [TOP + 100, TOP + 200] : [TOP + 380, 760]
        for (let i = 0; i < 10 && (c.y < lo || c.y > hi); i++) {
          xdo('click', c.y < lo ? '4' : '5')
          await sleep(400)
          c = await steady()
        }
      }
      if (end) await key('End')
      c = await steady()
      const page = { x: 420, y: TOP, w: 1170, h: 990 - TOP }
      // Page immobile : les blocs voisins se montent et se dessinent (formules) peu après le défilement.
      for (let i = 0, prev = shot(); i < 20; i++) {
        await sleep(300)
        const next = shot()
        const same = sameArea(prev, next, page)
        prev = next
        if (same) break
      }
      const above = { x: 420, y: TOP, w: 1170, h: c.y - 6 - TOP }
      check(above.h >= 60, `${label} : de quoi observer au-dessus du curseur`, JSON.stringify(c))
      const base = shot()
      const moved = []
      const watch = (phase, i) => {
        const n = changedPixels(base, shot(), above)
        moved.push(n)
        if (n > 400) console.log(`  ${label} : ${phase} ${i}, ${n} pixels changés au-dessus du curseur`)
      }
      const at = text.indexOf(insert) + insert.length
      for (let i = 1; i <= steps; i++) {
        xdo('type', '--delay', '20', words)
        await sleep(150)
        watch('frappe', i)
      }
      const typed = `${text.slice(0, at)}${words.repeat(steps)}${text.slice(at)}`
      await saved(doc, typed, `${label} : les mots sont écrits`)
      for (let i = 1; i <= steps; i++) {
        xdo('key', '--repeat', String(words.length), '--delay', '20', 'BackSpace')
        await sleep(150)
        watch('Retour arrière', i)
      }
      await saved(doc, text, `${label} : les mots sont retirés`)
      await sleep(400)
      const last = shot()
      const rest = changedPixels(base, last, page)
      check(moved.every((n) => n <= 400), `${label} : rien ne bouge au-dessus du curseur`, `pixels changés ${moved.join(' ')}`)
      check(rest <= 400, `${label} : page revenue exactement comme avant`, `${rest} pixels changés (${base} ${last})`)
    }
    await scenario('fin de paragraphe au milieu du document', 'ZZMIDFIN', { end: true, insert: 'jusqu’à ZZMIDFIN' })
    await scenario('début de ligne au milieu du document', 'ZZDEB', { end: false, insert: 'Cible début de ligne ' })
    await scenario('formule en ligne, haut du bloc hors de la vue', 'ZZFORM', { end: true, high: true, insert: 'jusqu’à ZZFORM' })
    await scenario('avant-dernier paragraphe à fond de page', 'ZZPEN', { end: true, bottom: true, insert: 'jusqu’à ZZPEN' })
    await scenario('dernier paragraphe à fond de page', 'ZZLAST', { end: true, bottom: true, insert: 'jusqu’à ZZLAST' })
  } finally {
    app.kill()
  }
  await closed(app)
}

/** Aplat magenta du marqueur du haut de la fixture `images`, relevé sur capture. */
const MAGENTA = ['-fuzz', '3%', '-fill', 'black', '+opaque', '#FF00FF', '-fill', 'white', '-opaque', '#FF00FF']
/** Gris sous lequel une ligne de la colonne observée porte un motif (code-barres, marqueur). */
const INK = 190

/**
 * Colonne de 40 px de la zone observée, à l'abscisse `x` : gris moyen de chaque ligne, première
 * ligne magenta (-1 si aucune) et présence du vert. Une capture réduite à la colonne suffit, pour
 * en relever une par cran de molette.
 */
function column(x) {
  const h = 990 - TOP
  const rgb = execFileSync('import', ['-window', 'root', '-crop', `40x${h}+${x}+${TOP}`, '-depth', '8', 'rgb:-'])
  assert.equal(rgb.length, 40 * h * 3, 'colonne capturée de taille inattendue')
  const gray = new Float64Array(h)
  let magenta = -1
  let green = false
  let ink = 0
  for (let y = 0; y < h; y++) {
    let r = 0
    let g = 0
    let b = 0
    for (let i = y * 120; i < (y + 1) * 120; i += 3) {
      r += rgb[i]
      g += rgb[i + 1]
      b += rgb[i + 2]
    }
    gray[y] = (r + g + b) / 120
    if (gray[y] < INK) ink++
    if (magenta < 0 && r > 9600 && g < 1200 && b > 9600) magenta = y
    if (r < 1200 && g > 9600 && b < 1200) green = true
  }
  return { rgb, gray, magenta, green, ink }
}

/**
 * Déplacement du contenu d'une colonne à la suivante, en pixels (positif : le contenu descend à
 * l'écran, la vue remonte), ou null si elles ne se recoupent nulle part de façon sûre (image pas
 * encore dessinée).
 */
function shift(a, b) {
  const h = a.gray.length
  let best = null
  for (let d = 150 - h; d <= h - 150; d++) {
    let sum = 0
    let n = 0
    let both = 0
    for (let y = Math.max(0, -d); y < Math.min(h, h - d); y++) {
      const p = a.gray[y]
      const q = b.gray[y + d]
      if (p >= INK && q >= INK) continue
      sum += Math.abs(p - q)
      n++
      if (p < INK && q < INK) both++
    }
    if (both >= 100 && (!best || sum / n < best.err)) best = { d, err: sum / n }
  }
  return best && best.err <= 10 ? best.d : null
}

/**
 * Molette dans un document à grandes images : le haut doit rester atteignable. Les blocs sortis de
 * la vue sont démontés ; remontés au retour, leurs images se rechargent et changent leur hauteur.
 * La molette tourne cran par cran, comme à la main, et le déplacement du contenu est mesuré sur le
 * code-barres gris au bord gauche des images (unique d'une image à l'autre). Deux allers-retours,
 * images laissées charger après chaque cran puis crans à 25 ms : aucun cran vers le haut ne fait
 * reculer la vue, et le haut est atteint en à peine plus de crans que la descente n'en a pris. Les
 * images sont fabriquées ici.
 */
async function images() {
  const doc = join(work, 'doc', 'images.md')
  const assets = join(work, 'doc', 'images.assets')
  mkdirSync(assets, { recursive: true })
  run('convert', ['-size', '600x80', 'xc:#FF00FF', join(assets, 'haut.png')])
  run('convert', ['-size', '600x80', 'xc:#00FF00', join(assets, 'bas.png')])
  const sentence = 'Texte de remplissage sous le titre, sur une seule ligne de source qui se replie à l’écran. '
  const parts = ['# Images', '![Haut](images.assets/haut.png)']
  // Suite pseudo-aléatoire à graine fixe : les mêmes codes-barres à chaque exécution.
  let seed = 1
  const rand = (lo, hi) => {
    seed = (seed * 48271) % 2147483647
    return lo + (seed % (hi - lo + 1))
  }
  for (let n = 1; n <= 14; n++) {
    const bars = []
    for (let y = 0; y < 1050; ) {
      const next = Math.min(1050, y + rand(15, 60))
      const v = rand(40, 170)
      bars.push('-fill', `rgb(${v},${v},${v})`, '-draw', `rectangle 0,${y} 150,${next - 1}`)
      y = next
    }
    // Gros libellés blancs et noirs : un décalage se voit même quand une image remplit la vue.
    const label = `Image ${n}`
    run('convert', ['-size', '1500x1050', 'gradient:#505050-#B0B0B0', ...bars, '-font', 'DejaVu-Sans-Bold', '-pointsize', '220',
      '-gravity', 'north', '-fill', 'white', '-annotate', '+0+40', label,
      '-gravity', 'center', '-fill', 'black', '-annotate', '+0+0', label,
      '-gravity', 'south', '-annotate', '+0+40', label, join(assets, `img-${n}.png`)])
    parts.push(`## Section ${n}`, sentence.repeat(4).trim(), `![${label}](images.assets/img-${n}.png)`)
  }
  parts.push('Dernier paragraphe avant le marqueur du bas.', '![Bas](images.assets/bas.png)')
  writeFileSync(doc, `${parts.join('\n\n')}\n`)
  const app = spawn(bin, [doc], { stdio: ['ignore', 'inherit', 'inherit'] })
  try {
    const win = xdo('search', '--sync', '--name', '^Typocraft$').trim().split('\n').pop()
    // Fenêtre créée mais pas encore affichée : le focus échoue (BadMatch), on réessaie.
    for (let i = 0; ; i++) {
      try {
        xdo('windowfocus', '--sync', win)
        break
      } catch (e) {
        if (i >= 30) throw e
        await sleep(200)
      }
    }
    await sleep(3000)
    // Les détecteurs sont éprouvés avant que leur silence ne compte pour un échec.
    const opened = shot()
    const start = box(opened, MAGENTA)
    const x = start ? start.x + 15 : 0
    const first = start && column(x)
    if (!start || start.w < 300 || start.h < 40 || first.magenta < 0 || first.green) {
      throw new Error(`fixture images : marqueurs inattendus à l’ouverture ${JSON.stringify(start)} (${opened})`)
    }
    const page = { x: 420, y: TOP, w: 1170, h: 990 - TOP }
    xdo('mousemove', '1000', '500')
    /** La colonne après `wait` ms, une fois deux relevés identiques de suite (2 s au plus). */
    const settle = async (wait) => {
      await sleep(wait)
      let col = column(x)
      for (let i = 0; i < 12; i++) {
        await sleep(150)
        const next = column(x)
        if (next.rgb.equals(col.rgb)) return next
        col = next
      }
      return col
    }
    /** Déplacements d'un relevé au suivant (null : indéterminé). */
    const tracker = () => {
      let prev = column(x)
      const moves = []
      const read = (col) => {
        const d = shift(prev, col)
        moves.push(d)
        if (d !== null || col.ink >= 100) prev = col
        return d
      }
      return { moves, read }
    }
    /** Crans un à un (4 : vers le haut, 5 : vers le bas), images laissées charger, jusqu'à `done`. */
    const scroll = async (button, max, done, each) => {
      const { moves, read } = tracker()
      let reached = false
      while (!reached && moves.length < max) {
        xdo('click', button)
        const col = await settle(300)
        reached = done(col, read(col))
        if (each) await each(moves.length)
      }
      return { moves, reached }
    }
    /**
     * `count` crans à 25 ms envoyés d'un trait, la colonne relevée en boucle pendant que la molette
     * tourne (une capture par cran est trop lente pour cette cadence), puis la vue immobile.
     */
    const spin = async (button, count, done) => {
      const { moves, read } = tracker()
      const since = Date.now()
      let ms = 0
      const wheel = spawn('xdotool', ['click', '--repeat', String(count), '--delay', '25', button])
      wheel.on('exit', () => (ms = Math.round((Date.now() - since) / count)))
      while (!ms) {
        read(column(x))
        await sleep(5)
      }
      const last = await settle(300)
      read(last)
      return { moves, ms, reached: done(last) }
    }
    const sum = (list) => list.reduce((a, b) => a + b, 0)
    const known = (list) => list.filter((d) => d !== null)
    const atTop = (col) => col.magenta >= 0 && Math.abs(col.magenta - first.magenta) <= 2
    /** Deux captures à 1 s d'écart, molette lâchée : les pixels changés. */
    const resting = async () => {
      await sleep(500)
      const a = shot()
      await sleep(1000)
      return changedPixels(a, shot(), page)
    }
    /** Pas d'un cran en pixels (médiane de la descente cran par cran) ; un recul le dépasse de moitié. */
    let step = 0
    const verdict = (round, { crans, budget, reached, moves, still }) => {
      const back = moves.map((d, i) => ({ n: i + 1, d })).filter((m) => m.d !== null && m.d < -step / 2)
      console.log(`  ${round} : remontée ${crans} crans (budget ${budget}), haut ${reached ? 'atteint' : 'JAMAIS atteint'}, ` +
        `solde ${sum(known(moves))} px, ${moves.length} relevés dont ${moves.length - known(moves).length} indéterminés, ` +
        `${back.length} reculs (${-sum(back.map((m) => m.d))} px) ${back.slice(0, 8).map((m) => `${m.n}:${m.d}`).join(' ')} (${shot()})`)
      check(reached, `${round} : haut du document atteint à la molette`)
      check(reached && crans <= budget, `${round} : haut atteint dans un budget de crans proche de la descente`, `${crans} crans`)
      check(back.length === 0, `${round} : aucun cran vers le haut ne fait reculer la vue`, `${back.length} reculs`)
      check(still.every((n) => n === 0), `${round} : vue immobile une fois la molette lâchée`, `pixels changés ${still.join(' ')}`)
    }

    // Premier aller-retour cran par cran : il donne aussi la longueur du document en crans.
    const down = await scroll('5', 600, (col, d) => col.green && d === 0)
    if (!down.reached || known(down.moves).length < 0.8 * down.moves.length) {
      throw new Error(`fixture images : descente non mesurable, ${down.moves.length} crans, ${known(down.moves).length} mesurés (${shot()})`)
    }
    const ref = down.moves.length - 1
    const budget = Math.ceil(1.25 * ref)
    step = Math.abs(known(down.moves).sort((a, b) => a - b)[known(down.moves).length >> 1])
    if (step < 10) throw new Error(`fixture images : pas de molette non mesuré (${step} px)`)
    console.log(`  images chargées : descente ${ref} crans, pas médian ${step} px, ${-sum(known(down.moves))} px, ` +
      `${known(down.moves).filter((d) => d > 0).length} crans à contresens`)
    await sleep(1000)
    const watched = new Set([1, 2, 3, 4, 5].map((i) => Math.round((ref * i) / 6)))
    const still = []
    const up = await scroll('4', 3 * ref, atTop, async (n) => {
      if (watched.has(n)) still.push(await resting())
    })
    verdict('images chargées', { crans: up.moves.length, budget, reached: up.reached, moves: up.moves, still })

    // Second aller-retour à crans rapprochés. La descente, à la même cadence, montre qu'aucun cran
    // n'est perdu en route.
    const fall = await spin('5', ref, (col) => col.green)
    if (!fall.reached || known(fall.moves).some((d) => d > step / 2)) {
      throw new Error(`fixture images : descente rapide inattendue, bas ${fall.reached}, ${fall.moves.join(' ')} (${shot()})`)
    }
    console.log(`  crans rapprochés : descente ${ref} crans, ${fall.ms} ms par cran, ${-sum(known(fall.moves))} px, ` +
      `${fall.moves.length} relevés dont ${fall.moves.length - known(fall.moves).length} indéterminés`)
    await sleep(1000)
    // Le budget d'un trait, puis par vingtaines jusqu'au haut, trois descentes au plus.
    let run2 = await spin('4', budget, atTop)
    let crans = budget
    const moves = [...run2.moves]
    while (!run2.reached && crans < 3 * ref) {
      run2 = await spin('4', 20, atTop)
      crans += 20
      moves.push(...run2.moves)
    }
    verdict('crans rapprochés', { crans, budget, reached: run2.reached, moves, still: [await resting()] })
  } finally {
    app.kill()
  }
  await closed(app)
}

main().catch((e) => {
  console.error(e.message ?? e)
  process.exit(1)
})
