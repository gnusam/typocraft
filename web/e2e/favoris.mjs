// Dossiers favoris : épingler, fermer l'app, relancer, ouvrir le favori, revenir (captures dans .explore/).
// Les clics visent la sidebar par défaut (232 px) sur un écran 1600x1000 à 96 dpi ; l'arbre se
// vérifie en comparant ses pixels, la liste enregistrée en lisant favorites.json.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const bin = process.env.E2E_BIN
const work = process.env.E2E_WORK
const out = process.env.E2E_OUT
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const xdo = (...a) => execFileSync('xdotool', a, { encoding: 'utf8' })
const file = (n) => join(out, `favoris-${n}.png`)
/** Capture, souris écartée de la sidebar sauf si `hover` : le survol change ses pixels. */
async function shot(name, hover = false) {
  if (!hover) xdo('mousemove', '900', '600')
  await sleep(600)
  execFileSync('import', ['-window', 'root', file(name)])
}
async function click(x, y, wait = 2500) {
  xdo('mousemove', String(x), String(y))
  await sleep(300)
  xdo('click', '1')
  await sleep(wait)
}
let failed = 0
function check(label, ok) {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}`)
  if (!ok) failed++
}
/** La sidebar des deux captures est-elle identique au pixel près ? */
function sameSidebar(a, b) {
  const crop = (n) => {
    const to = join(work, `${n}-sidebar.png`)
    execFileSync('convert', [file(n), '-crop', '232x850+0+95', '+repage', to])
    return to
  }
  return spawnSync('compare', ['-metric', 'AE', crop(a), crop(b), 'null:']).status === 0
}
function saved() {
  const config = join(work, 'home', '.config')
  const dir = readdirSync(config).find((d) => d.startsWith('markeditor') && existsSync(join(config, d, 'favorites.json')))
  return dir ? JSON.parse(readFileSync(join(config, dir, 'favorites.json'), 'utf8')) : []
}

let app
const launch = async (...args) => {
  app = spawn(bin, args, { stdio: ['ignore', 'inherit', 'inherit'] })
  const w = xdo('search', '--sync', '--name', 'Typocraft').trim().split('\n').pop()
  xdo('windowfocus', '--sync', w)
  await sleep(3000)
  return w
}

mkdirSync(join(work, 'doc', 'projet'), { recursive: true })
mkdirSync(out, { recursive: true })
const alpha = join(work, 'doc', 'alpha.md')
writeFileSync(alpha, '# Alpha\n\ntexte alpha\n')
writeFileSync(join(work, 'doc', 'projet', 'cahier.md'), '# Cahier\n\ntexte du cahier\n')
const root = realpathSync(join(work, 'doc'))
const projet = join(root, 'projet')

try {
  let w = await launch(alpha)
  await shot('1-depart')
  // La ligne « projet » est la première de l'arbre : sa punaise apparaît au survol.
  xdo('mousemove', '100', '215')
  await shot('2-survol-dossier', true)
  await click(209, 215)
  await shot('3-epingle')
  check('dossier épinglé dans favorites.json', JSON.stringify(saved()) === JSON.stringify([projet]))

  // Fermeture propre de la fenêtre, comme un clic sur la croix.
  xdo('windowclose', w)
  await sleep(3000)
  check('premier process sorti', app.exitCode !== null)
  w = await launch(alpha)
  await shot('4-relance')
  check('favori présent après relance', JSON.stringify(saved()) === JSON.stringify([projet]))

  await click(90, 197)
  await shot('5-favori-ouvert')
  check('arbre re-raciné sur le favori', !sameSidebar('4-relance', '5-favori-ouvert'))
  // Ligne « Revenir au dossier du document », sous le favori.
  await click(100, 225)
  await shot('6-retour')
  check('retour au dossier du document', sameSidebar('4-relance', '6-retour'))

  await click(90, 197)
  await click(90, 197)
  await shot('7-second-clic')
  check('second clic sur le favori actif : retour', sameSidebar('4-relance', '7-second-clic'))

  // Punaise de l'en-tête : la racine affichée. Puis la croix de ce second favori.
  await click(190, 171)
  await shot('8-racine-epinglee')
  check('racine affichée épinglée', JSON.stringify(saved()) === JSON.stringify([projet, root]))
  xdo('mousemove', '90', '223')
  await shot('9-survol-favori', true)
  await click(209, 223)
  await shot('10-retire')
  check('favori retiré', JSON.stringify(saved()) === JSON.stringify([projet]))

  // Dossier disparu : erreur au clic, le favori reste.
  renameSync(projet, `${projet}-parti`)
  await click(90, 197, 1000)
  await shot('11-injoignable')
  check('favori injoignable conservé', JSON.stringify(saved()) === JSON.stringify([projet]))
  renameSync(`${projet}-parti`, projet)

  // Favori ouvert puis retiré : retour au dossier du document.
  await click(90, 197)
  await click(209, 197)
  await shot('12-actif-retire')
  check('favori actif retiré', JSON.stringify(saved()) === '[]')
  check('arbre revenu au dossier du document', sameSidebar('1-depart', '12-actif-retire'))

  // Note ouverte depuis le favori : le retour suit son dossier, puis celui de chaque onglet.
  xdo('mousemove', '100', '215')
  await click(209, 215)
  await click(90, 197)
  await click(100, 285)
  await shot('13-note-du-favori')
  await click(100, 225)
  await shot('14-retour-note')
  check('retour : dossier de la note ouverte', !sameSidebar('4-relance', '14-retour-note'))
  await click(40, 65)
  await shot('15-onglet-alpha')
  check('onglet alpha : son dossier', sameSidebar('4-relance', '15-onglet-alpha'))
  await click(150, 65)
  await shot('16-onglet-cahier')
  check('onglet cahier : son dossier', sameSidebar('14-retour-note', '16-onglet-cahier'))

  // Double-clic sur la croix : le second clic ne retire pas le favori remonté sous le curseur.
  await click(40, 65)
  await click(190, 171)
  xdo('mousemove', '209', '197')
  await sleep(300)
  xdo('click', '--repeat', '2', '--delay', '150', '1')
  await sleep(2500)
  await shot('17-double-clic')
  check('double-clic sur retirer : un seul favori parti', JSON.stringify(saved()) === JSON.stringify([root]))
} finally {
  app?.kill()
}
process.exit(failed ? 1 : 0)
