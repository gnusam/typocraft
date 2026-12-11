// Aucun confirm / alert / prompt natif dans web/src : le plugin dialog de Tauri les remplace par
// des fonctions asynchrones, la promesse de confirm étant toujours vraie. Passer par askConfirm.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../src', import.meta.url))
const NATIF = /(?<![\w$.])(confirm|alert|prompt)\s*\(|\b(window|globalThis|self)\s*(\??\.\s*|\[\s*['"])(confirm|alert|prompt)\b/
// Lignes de commentaire entières seulement : retirer les autres demanderait de lire les chaînes.
const COMMENTAIRE = /^\s*(\/\/|\/\*|\*)/

const found = []
for (const name of readdirSync(SRC, { recursive: true })) {
  if (!/\.[cm]?[jt]sx?$/.test(name)) continue
  const lines = readFileSync(join(SRC, name), 'utf8').split('\n')
  lines.forEach((line, i) => {
    if (!COMMENTAIRE.test(line) && NATIF.test(line)) found.push(`web/src/${name}:${i + 1}: ${line.trim()}`)
  })
}

if (found.length) {
  console.error(`dialogue natif dans web/src :\n${found.join('\n')}`)
  process.exit(1)
}
console.log('no-native-dialog : ok')
