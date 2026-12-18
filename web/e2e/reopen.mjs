// Fermer l'app puis la relancer : Ctrl+Maj+T rouvre les onglets de la session précédente (captures dans .explore/).
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const bin = process.env.E2E_BIN
const work = process.env.E2E_WORK
const out = process.env.E2E_OUT
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const xdo = (...a) => execFileSync('xdotool', a, { encoding: 'utf8' })
const shot = (n) => execFileSync('import', ['-window', 'root', join(out, `${n}.png`)])
const launch = (...args) => spawn(bin, args, { stdio: ['ignore', 'inherit', 'inherit'] })
async function win() {
  const w = xdo('search', '--sync', '--name', 'Typocraft').trim().split('\n').pop()
  xdo('windowfocus', '--sync', w)
  await sleep(3000)
  return w
}
mkdirSync(join(work, 'doc'), { recursive: true })
mkdirSync(out, { recursive: true })
const a = join(work, 'doc', 'alpha.md'), b = join(work, 'doc', 'beta.md')
writeFileSync(a, '# Alpha\n\ntexte alpha\n')
writeFileSync(b, '# Beta\n\ntexte beta\n')
let app = launch(a)
let w = await win()
shot('1-alpha')
// Deuxième instance sur beta : l'app existante l'ouvre-t-elle en onglet ?
launch(b)
await sleep(3000)
shot('2-apres-beta')
xdo('key', 'ctrl+shift+t'); await sleep(1500); shot('2b-ctrl-shift-t-meme-session')
// Fermeture propre de la fenêtre, comme un clic sur la croix.
xdo('windowclose', w)
await sleep(3000)
console.log('premier process sorti :', app.exitCode !== null)
app = launch()
w = await win()
shot('3-relance')
xdo('mousemove','21','30','click','1'); await sleep(800); shot('3b-menu-fichier')
xdo('key','Down','Down','Down'); await sleep(500); shot('3c-menu-recents')
xdo('key','Escape'); await sleep(300)
xdo('key', 'ctrl+shift+t'); await sleep(2000); shot('4-ctrl-shift-t')
xdo('key', 'ctrl+shift+t'); await sleep(2000); shot('5-ctrl-shift-t-bis')
app.kill()
