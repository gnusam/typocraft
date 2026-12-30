// Lignes vides de bout en bout : clics et frappes X réels dans l'application compilée, puis
// vérification des octets enregistrés. Lancé par run.sh après edition.mjs (écran, HOME jetable,
// session D-Bus privée). E2E_CAS=<texte> : les seuls cas dont le nom le contient.
//
// Règle vérifiée : « une ligne c'est une ligne ». Entrée ajoute un `\n`, Retour arrière et Suppr
// en retirent exactement un, et chaque ligne vide de la source a sa ligne à l'écran.

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const bin = process.env.E2E_BIN
const work = process.env.E2E_WORK
const dir = join(work, 'lignes-vides')
mkdirSync(dir, { recursive: true })
const dpi = Number(process.env.E2E_DPI || 96)
/** Positions relevées à 96 dpi, à l'échelle de la passe. */
const px = (n) => String(Math.round((n * dpi) / 96))
const TOP = Math.max(100, Math.round((110 * dpi) / 96))
const AREA = `1590x${990 - TOP}+0+${TOP}`
/** Le curseur : pixels nettement bleus (voir edition.mjs). */
const CARET = [
  '(', '+clone', '-color-matrix', '-1 0 1 -1 0 1 -1 0 1', '-threshold', '35%', ')',
  '(', '-clone', '0', '-color-matrix', '-1 1 0 -1 1 0 -1 1 0', '-threshold', '8%', ')',
  '-delete', '0', '-compose', 'Multiply', '-composite', '-colorspace', 'sRGB',
]

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const xdo = (...args) => execFileSync('xdotool', args, { encoding: 'utf8' })
const key = async (...keys) => {
  for (const k of keys) {
    xdo('key', k)
    await sleep(350)
  }
}
/** Touches en rafale : elles se mettent en file derrière les éditions en cours. */
const burst = (ms, ...keys) =>
  xdo(...keys.flatMap((k) => (k[0] === '@' ? ['mousemove', ...k.slice(1).split(',').map(px), 'click', '1'] : ['key', '--delay', '0', k]).concat(['sleep', String(ms / 1000)])))
const type = async (text) => {
  xdo('type', '--delay', '40', text)
  await sleep(500)
}

let shots = 0
function shot() {
  const file = join(dir, `ecran-${String(++shots).padStart(3, '0')}.png`)
  execFileSync('import', ['-window', 'root', file])
  return file
}

/** La plus grande tache bleue en forme de curseur, ou null. */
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
    const c = caretBox(shot())
    if (c) return c
    await sleep(100)
  }
  throw new Error('curseur introuvable à l’écran')
}

/** Pixels changés d'une capture à l'autre dans la page, au-dessus de l'ordonnée `bottom`. */
function changedAbove(a, b, bottom) {
  const geo = `${Math.round((1170 * 96) / dpi)}x${Math.max(10, bottom - TOP - 10)}+${px(420)}+${TOP + 10}`
  try {
    execFileSync('compare', ['-metric', 'AE', '-fuzz', '10%', '-extract', geo, a, b, 'null:'], { stdio: 'pipe' })
    return 0
  } catch (e) {
    const n = Number.parseFloat(String(e.stderr))
    return e.status === 1 && Number.isFinite(n) ? n : Infinity
  }
}

const failures = []
function check(ok, label, detail = '') {
  if (ok) console.log(`ok - ${label}`)
  else {
    console.log(`ÉCHEC - ${label} ${detail}`)
    failures.push(label)
  }
}
const same = (got, want, label) => check(got === want, label, `${JSON.stringify(got.slice(0, 300))} attendu ${JSON.stringify(want.slice(0, 300))}`)

let doc = ''
/** Ouvre `text` (et `avant`, dans un onglet à gauche), pose le curseur dans la page. */
async function open(name, text, avant) {
  doc = join(dir, `${name}.md`)
  writeFileSync(doc, text)
  const app = spawn(bin, avant ? [avant, doc] : [doc], { stdio: ['ignore', 'inherit', 'inherit'] })
  const win = xdo('search', '--sync', '--name', '^Typocraft$').trim().split('\n').pop()
  xdo('windowfocus', '--sync', win)
  await sleep(2500)
  xdo('mousemove', px(600), px(184), 'click', '1')
  await sleep(600)
  return app
}

/** Enregistre, attend les octets `want` (ou rend ce qui est lu). */
async function saved(want) {
  let got = ''
  for (let round = 0; round < 2; round++) {
    await sleep(500)
    xdo('key', 'ctrl+s')
    for (let i = 0; i < 20; i++) {
      await sleep(100)
      got = readFileSync(doc, 'utf8')
      if (got === want) return got
    }
  }
  return got
}
const expect = async (want, label) => same(await saved(want), want, label)

async function scene(name, text, run, avant, fichier) {
  if (process.env.E2E_CAS && !name.includes(process.env.E2E_CAS)) return
  const app = await open(fichier ?? name.replace(/[^\p{L}\d]+/gu, '-'), text, avant)
  try {
    await run()
  } catch (e) {
    check(false, name, e.message)
  }
  app.kill()
  await new Promise((r) => (app.exitCode !== null || app.signalCode !== null ? r() : app.once('exit', r)))
}

/** Pose le curseur au début de `token` par la recherche, puis clique dessus. */
async function clickOn(token) {
  xdo('key', 'ctrl+f')
  await sleep(400)
  xdo('type', '--delay', '20', token)
  await sleep(800)
  xdo('key', 'Escape')
  await sleep(400)
  const c = await waitCaret()
  xdo('mousemove', String(c.x + 1), String(c.y + Math.floor(c.h / 2)), 'click', '1')
  await sleep(600)
}

/** La source après un Retour arrière à l'offset `c` : un caractère de moins, rien d'autre. */
const recule = (s) => ({ text: s.text.slice(0, s.c - 1) + s.text.slice(s.c), c: s.c - 1 })

// (a) Ouvrir puis enregistrer : à l'octet, LF et CRLF, espaces en fin de ligne, sans `\n` final.
for (const [nom, text] of [
  ['lf', 'a\n\n\n\nb  \n   \n\n- c\n\n\n\nfin\n\n\n'],
  ['crlf', 'a\r\n\r\n\r\n\r\nb  \r\n   \r\n\r\n- c\r\n\r\n\r\n\r\nfin\r\n\r\n\r\n'],
  ['sans-fin', '# t\n\n\n\nsuite'],
]) {
  await scene(`octets ${nom}`, text, async () => {
    await expect(text, `(a) ${nom} : enregistré sans édition, à l’octet`)
    await key('ctrl+Home', 'End')
    await type('z')
    await key('ctrl+z')
    await expect(text, `(a) ${nom} : frappe annulée, à l’octet`)
  })
}

// (b) La section 4 vidée caractère par caractère, puis l'espace sous la liste ramené à zéro.
const HAUT = '### Trois\n\n- point un\n- point deux\n\n\n\n'
const SECTION = '#### Quatre\n\nPara un.\n\n\nPara deux.'
const CINQ = '\n\n\n##### Cinq\n'
await scene('section vidée', HAUT + SECTION + CINQ, async () => {
  // Depuis la dernière ligne : le titre 5, ses deux lignes vides, puis la fin de la section.
  await key('ctrl+End', 'Up', 'Up', 'Up', 'Up', 'End')
  let s = { text: HAUT + SECTION + CINQ, c: (HAUT + SECTION).length }
  let ecart = null
  // Source lue à chaque pas : le premier écart est rapporté, avec son rang.
  for (let i = 1; i <= SECTION.length && !ecart; i++) {
    s = recule(s)
    xdo('key', 'BackSpace')
    const got = await saved(s.text)
    if (got !== s.text) ecart = { pas: i, got, want: s.text }
  }
  check(!ecart, '(b) section vidée : un caractère par Retour arrière', JSON.stringify(ecart))
  // Six lignes vides restent sous la liste, le curseur sur la quatrième : de la sixième, Retour
  // arrière les retire une à une, la dernière rendant le curseur à la liste.
  await key('Down', 'Down')
  s.c = s.text.indexOf('#####') - 1
  for (let lignes = 5; lignes >= 0; lignes--) {
    s = recule(s)
    await key('BackSpace')
    await expect(s.text, `(b) entre la liste et le titre 5, lignes vides restantes : ${lignes}`)
  }
})

// (c) Aucun saut : la ligne du curseur et ce qui est au-dessus restent en place (1 px).
const LONG = `${Array.from({ length: 60 }, (_, i) => `Rang${String(i).padStart(2, '0')} une ligne.`).join('\n\n')}\n`
await scene('sans saut', LONG, async () => {
  await clickOn('Rang30')
  await key('End', 'Down')
  const c0 = await waitCaret()
  const a = shot()
  await type('q')
  const c1 = await waitCaret()
  check(Math.abs(c1.y - c0.y) <= 1, '(c) première lettre dans une ligne vide : la ligne ne bouge pas', JSON.stringify({ c0, c1 }))
  check(changedAbove(a, shot(), c0.y) <= 400, '(c) première lettre : rien ne bouge au-dessus')
  await key('ctrl+z')
  await sleep(600)
  const c2 = await waitCaret()
  const b = shot()
  await key('Return')
  await sleep(600)
  const c3 = await waitCaret()
  check(changedAbove(b, shot(), c2.y) <= 400, '(c) Entrée : les lignes au-dessus restent immobiles', JSON.stringify({ c2, c3 }))
  check(c3.y > c2.y, '(c) Entrée : le curseur descend d’une ligne', JSON.stringify({ c2, c3 }))
})

// (d) Sélection de `a` à `b` à travers trois lignes vides : copiée telle quelle, puis remplacée.
await scene('sélection', 'a\n\n\n\nb\n\nfin', async () => {
  const choisir = () => key('ctrl+Home', 'shift+Down', 'shift+Down', 'shift+Down', 'shift+Down', 'shift+End')
  await choisir()
  await key('ctrl+c', 'ctrl+End', 'ctrl+v')
  await expect('a\n\n\n\nb\n\nfina\n\n\n\nb', '(d) copier rend le texte avec ses retours')
  await key('ctrl+z')
  await choisir()
  await type('x')
  await expect('x\n\nfin', '(d) une frappe remplace toute la sélection')
})

// (e) Undo et redo sur Entrée x3 puis Retour arrière x2.
await scene('annuler', 'a\n\nb', async () => {
  await key('ctrl+Home', 'End', 'Return', 'Return', 'Return')
  await expect('a\n\n\n\n\nb', '(e) trois Entrée : trois `\\n`')
  await key('BackSpace', 'BackSpace')
  await expect('a\n\n\nb', '(e) deux Retour arrière : deux `\\n` de moins')
  await key('ctrl+z', 'ctrl+z', 'ctrl+z', 'ctrl+z', 'ctrl+z')
  await expect('a\n\nb', '(e) annulé : source d’origine')
  await key('ctrl+y', 'ctrl+y', 'ctrl+y', 'ctrl+y', 'ctrl+y')
  await expect('a\n\n\nb', '(e) rétabli')
})

// (f) Document vide : une ligne, la frappe y arrive.
await scene('document vide', '', async () => {
  await type('abc')
  await expect('abc', '(f) document vide : la frappe arrive')
})

// (g) Clic sous le dernier bloc d'un fichier terminé par `\n` : la dernière ligne.
await scene('clic dessous', 'a\n\nb\n', async () => {
  // Assez bas pour être sous `b`, assez haut pour rester dans l'écran à 144 dpi.
  xdo('mousemove', px(600), px(600), 'click', '1')
  await sleep(600)
  await type('z')
  await expect('a\n\nb\nz', '(g) clic sous le dernier bloc : dernière ligne')
})

// (h) 3000 blocs : frappe dans une ligne vide au milieu, sans saut ni lettre perdue.
const GROS = Array.from({ length: 3000 }, (_, i) => `Jalon${String(i).padStart(4, '0')} : une seule ligne, **du gras** et du \`code\`.`)
await scene('gros document', `${GROS.join('\n\n')}\n`, async () => {
  await clickOn('Jalon1500')
  await key('End', 'Down')
  const c0 = await waitCaret()
  const a = shot()
  await type('abcdefghij')
  const c1 = await waitCaret()
  check(Math.abs(c1.y - c0.y) <= 1, '(h) 3000 blocs : la ligne ne bouge pas', JSON.stringify({ c0, c1 }))
  check(changedAbove(a, shot(), c0.y) <= 400, '(h) 3000 blocs : rien ne bouge au-dessus')
  const want = `${GROS.slice(0, 1501).join('\n\n')}\nabcdefghij\n${GROS.slice(1501).join('\n\n')}\n`
  const got = await saved(want)
  check(got === want, '(h) 3000 blocs : les lettres sont dans la ligne vide', JSON.stringify(got.slice(got.indexOf('Jalon1500'), got.indexOf('Jalon1501') + 9)))
})

// Export : le HTML et le PNG gardent les trois lignes vides de l'écran. Pas de portail XDG sous
// Xvfb : le dialogue d'enregistrement retombe sur zenity, remplacé ici par un script qui rend le
// chemin voulu. Le PDF direct n'existe que sous Windows.
const cible = join(dir, 'cible')
writeFileSync(join(dir, 'zenity'), `#!/bin/sh\ncat '${cible}'\n`, { mode: 0o755 })

/** Haut de chaque ligne d'encre d'une image. */
function inkTops(file) {
  const out = execFileSync('convert', [file, '-colorspace', 'gray', '-threshold', '60%', '-negate', '-scale', '1x!', '-depth', '16', 'txt:-'], { encoding: 'utf8' })
  const ink = [...out.matchAll(/^0,(\d+): \((\d+)/gm)].filter((m) => Number(m[2]) > 0).map((m) => Number(m[1]))
  return ink.filter((y, i) => ink[i - 1] !== y - 1)
}

const PATH = process.env.PATH
process.env.PATH = `${dir}:${PATH}`
await scene('export', 'Nid\nNid\n\n\n\nNid', async () => {
  await key('ctrl+Home')
  const y1 = (await waitCaret()).y
  await key('Down')
  const y2 = (await waitCaret()).y
  await key('Down', 'Down', 'Down', 'Down')
  const y6 = (await waitCaret()).y
  check(Math.abs(y6 - y2 - 4 * (y2 - y1)) <= 2, 'export : à l’écran, trois lignes vides entre les deux textes', JSON.stringify({ y1, y2, y6 }))
  // Fichier > Exporter..., puis le bouton du panneau, placé autour du centre de la fenêtre.
  for (const [kind, dx] of [['html', -17], ['png', 111]]) {
    const out = join(dir, `export.${kind}`)
    writeFileSync(cible, `${out}\n`)
    xdo('mousemove', px(21), px(30), 'click', '1')
    await sleep(800)
    xdo('key', 'Up', 'Return')
    await sleep(1200)
    xdo('mousemove', String(Math.round(800 + (dx * dpi) / 96)), String(500 + Number(px(71))), 'click', '1')
    for (let i = 0; i < 100 && !existsSync(out); i++) await sleep(100)
    await sleep(500)
  }
  const html = readFileSync(join(dir, 'export.html'), 'utf8')
  check(html.split('<p class="md-blank"><br></p>').length === 4, 'export HTML : trois lignes vides')
  const tops = inkTops(join(dir, 'export.png'))
  // La feuille exportée fait 760 px CSS de large, l'écran est à `dpi` / 96.
  const echelle = Number(execFileSync('identify', ['-format', '%w', join(dir, 'export.png')], { encoding: 'utf8' })) / 760
  const ecarts = tops.slice(1).map((y, i) => (y - tops[i]) / echelle)
  check(tops.length === 3 && [y2 - y1, y6 - y2].every((e, i) => Math.abs((e * 96) / dpi - ecarts[i]) <= 2), 'export PNG : même espace qu’à l’écran', JSON.stringify({ tops, echelle, y1, y2, y6 }))
})
process.env.PATH = PATH

// Entrée en fin d'une ligne non finale d'un paragraphe : le curseur va sur la ligne créée.
const PARA = 'a\nb'
for (const [nom, text, keys, want] of [
  ['entrée', PARA, ['ctrl+Home', 'End', 'Return'], 'a\nx\nb'],
  ['deux entrées', PARA, ['ctrl+Home', 'End', 'Return', 'Return'], 'a\n\nx\nb'],
  ['retour arrière', PARA, ['ctrl+Home', 'End', 'Return', 'BackSpace'], 'ax\nb'],
  ['milieu', 'un\ndeux\ntrois', ['ctrl+End', 'Up', 'End', 'Return'], 'un\ndeux\nx\ntrois'],
]) {
  await scene(`paragraphe ${nom}`, text, async () => {
    await key(...keys)
    await type('x')
    await expect(want, `paragraphe, ${nom} : la lettre suit le curseur`)
  })
}

// Colonne visée : Origine, un déplacement horizontal ou une édition l'oublient.
const COL = 'longue ligne\n\nab'
for (const [nom, keys, want] of [
  ['origine', ['ctrl+Home', 'End', 'Down', 'Home', 'Down'], 'longue ligne\n\nxab'],
  ['droite puis gauche', ['ctrl+Home', 'End', 'Down', 'Right', 'Left', 'Down'], 'longue ligne\n\nxab'],
  ['édition', ['ctrl+Home', 'End', 'Down', 'z', 'BackSpace', 'Down'], 'longue ligne\n\nxab'],
]) {
  await scene(`paragraphe colonne ${nom}`, COL, async () => {
    await key(...keys)
    await type('x')
    await expect(want, `colonne visée après ${nom} : la lettre suit le curseur`)
  })
}

// Sortie d'un bloc de code clôturé : une seule ligne.
await scene('sortie de code', '```\ncode\n```', async () => {
  await key('ctrl+End', 'Return')
  await type('x')
  await expect('```\ncode\n```\nx', 'Entrée après la clôture d’un bloc de code : une seule ligne')
})

// Bords de bloc : chaque appui retire un saut, dans les deux sens, annulable pas à pas.
const Q = 'a\n\n\n\nb'
const ETATS = ['a\n\n\nb', 'a\n\nb', 'a\nb', 'ab']
const enFin = () => key('ctrl+End', 'Home')
const enTete = () => key('ctrl+Home', 'End')
for (const [nom, aller, touche] of [['Retour arrière', enFin, 'BackSpace'], ['Suppr', enTete, 'Delete']]) {
  await scene(`bord ${nom}`, Q, async () => {
    await aller()
    for (const e of ETATS) {
      await key(touche)
      await expect(e, `${nom} : ${JSON.stringify(e)}`)
    }
    for (const e of [...ETATS.slice(0, -1).reverse(), Q]) {
      await key('ctrl+z')
      await expect(e, `${nom} annulé : ${JSON.stringify(e)}`)
    }
  })
}
await scene('bord crlf', 'a\r\n\r\n\r\nb', async () => {
  await enFin()
  for (const e of ['a\r\n\r\nb', 'a\r\nb', 'ab']) {
    await key('BackSpace')
    await expect(e, `CRLF, Retour arrière : ${JSON.stringify(e)}`)
  }
  await key('ctrl+z', 'ctrl+z', 'ctrl+z')
  await expect('a\r\n\r\n\r\nb', 'CRLF : trois Ctrl+Z')
})

// Touche tenue (répétition du serveur X) : aucun saut perdu ni doublé, texte voisin intact.
for (const [nom, aller, touche, reste] of [['Retour arrière', enFin, 'BackSpace', 'fin'], ['Suppr', enTete, 'Delete', 'mot']]) {
  await scene(`tenu ${nom}`, `mot${'\n'.repeat(21)}fin`, async () => {
    await aller()
    xdo('keydown', touche)
    await sleep(7000)
    xdo('keyup', touche)
    await sleep(2000)
    await expect(reste, `${nom} tenu jusqu’au bout`)
  })
}

// Rafales : les touches suivantes partent avant le retour de l'édition précédente.
const D = 'un\n\ndeux\n\ntrois'
const HAUT_D = ['ctrl+Home', 'End']
const BAS_D = ['ctrl+End', 'Home']
const rafales = [
  // [nom, texte, départ, touches, source attendue (null : la même que touche après touche)]
  ['lettre après Retour arrière', Q, BAS_D, ['BackSpace', 'x'], 'a\n\n\nxb'],
  ['lettre après une fusion', 'a\n\nb', BAS_D, ['BackSpace', 'x'], 'a\nxb'],
  ['deux Retour arrière puis deux lettres', 'a\n\nb', BAS_D, ['BackSpace', 'BackSpace', 'x', 'y'], 'axyb'],
  ['Suppr, lettre, Suppr', 'a\n\n\nb', HAUT_D, ['Delete', 'x', 'Delete'], 'ax\nb'],
  ['Entrée puis Retour arrière', 'a\n\nb', HAUT_D, ['Return', 'BackSpace', 'x'], 'ax\n\nb'],
  ['mots effacés', 'un deux\n\ntrois quatre', BAS_D, ['ctrl+BackSpace', 'ctrl+BackSpace'], null],
  ['flèche après une fusion', D, BAS_D, ['BackSpace', 'Up', 'z'], 'un\n\nzdeux\ntrois'],
  ['deux flèches', D, HAUT_D, ['z', 'Down', 'k', 'Down', 'm'], 'unz\nk\ndmeux\n\ntrois'],
  ['flèche droite', D, HAUT_D, ['z', 'Right', 'k', 'Right', 'm'], 'unz\nk\nmdeux\n\ntrois'],
  ['clics', D, HAUT_D, ['z', '@600,236', 'k', '@600,288', 'm'], 'unz\n\ndeuxk\n\ntroism'],
  ['Ctrl+Fin', D, HAUT_D, ['z', 'ctrl+End', 'k'], 'unz\n\ndeux\n\ntroisk'],
  ['Ctrl+Origine', D, BAS_D, ['z', 'ctrl+Home', 'k'], 'kun\n\ndeux\n\nztrois'],
  ['Fin puis Origine', D, BAS_D, ['z', 'End', 'x', 'Home', 'y'], 'un\n\ndeux\n\nyztroisx'],
  ['Maj+Droite', D, BAS_D, ['z', 'shift+Right', 'shift+Right', 'k'], 'un\n\ndeux\n\nzkois'],
  ['document vidé', D, HAUT_D, ['ctrl+a', 'BackSpace', 'a', 'b', 'BackSpace', 'c'], 'ac'],
  ['couper puis coller tout', D, HAUT_D, ['ctrl+a', 'ctrl+x', 'ctrl+v', 'x', 'y', 'z'], `${D}xyz`],
]
for (const [nom, text, aller, keys, want] of rafales) {
  let ref = want
  if (ref === null) {
    await scene(`rafale ${nom} (référence)`, text, async () => {
      burst(400, ...aller)
      burst(500, ...keys)
      await sleep(700)
      xdo('key', 'ctrl+s')
      await sleep(700)
      ref = readFileSync(doc, 'utf8')
    })
  }
  for (const ms of [0, 30]) {
    await scene(`rafale ${nom} ${ms} ms`, text, async () => {
      burst(400, ...aller)
      burst(ms, ...keys)
      await sleep(700 + keys.length * 170)
      await expect(ref, `rafale ${nom}, ${ms} ms entre les touches`)
    })
  }
}

// Bascule d'onglet en pleine frappe : chaque lettre reste dans le document où elle a été tapée.
// Noms courts : les onglets sont visés à la position, `b` à gauche, `a` à droite.
const voisin = join(dir, 'b.md')
for (const ms of [0, 30]) {
  if (process.env.E2E_CAS && !'onglets'.includes(process.env.E2E_CAS)) break
  writeFileSync(voisin, 'autre')
  await scene(`onglets ${ms} ms`, D, async () => {
    burst(1500, '@35,66')
    burst(400, '@600,184', 'End')
    burst(1500, '@95,66')
    burst(400, '@600,184', 'End')
    burst(ms, 'z', 'z', '@35,66', 'k', 'k', '@95,66', 'm', 'm')
    await sleep(2000)
    xdo('key', 'ctrl+s')
    await sleep(700)
    same(readFileSync(doc, 'utf8'), 'unzzmm\n\ndeux\n\ntrois', `onglets, ${ms} ms : lettres du document`)
    burst(800, '@35,66', 'ctrl+s')
    same(readFileSync(voisin, 'utf8'), 'autrekk', `onglets, ${ms} ms : lettres du voisin`)
  }, voisin, 'a')
}

if (failures.length) assert.fail(`${failures.length} cas en échec : ${failures.join(' ; ')}`)
