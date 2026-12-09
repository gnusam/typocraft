// Produit latest.json, le manifeste de mise à jour lu par les deux plateformes, à partir des .sig.
//
//   node scripts/latest-json.mjs --version X.Y.Z --repo gnusam/typocraft \
//     --linux-sig <fichier> --windows-sig <fichier> [--pub-date <iso>]  > latest.json
//
// Node sans dépendance. Un .sig est une ligne base64 qui encode une signature minisign ; son
// commentaire de confiance porte `version:X.Y.Z`, couvert par la signature (le vérificateur
// l'exige). Le générateur refuse un .sig qui ne porte pas la version annoncée : un manifeste ne
// peut pas désigner un binaire signé pour une autre version.

import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const SEMVER = /^\d+\.\d+\.\d+$/
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/
const RFC3339_UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/

/** Contrôle un .sig (contenu du fichier) et rend sa ligne base64 ; lève une Error sinon. */
export function checkSig(content, version, label) {
  const line = content.replace(/\r?\n$/, '')
  if (line.trim() === '') throw new Error(`${label} : signature vide`)
  if (/[\r\n]/.test(line)) throw new Error(`${label} : la signature tient sur plusieurs lignes`)
  if (!BASE64.test(line)) throw new Error(`${label} : la signature n'est pas du base64`)
  const text = Buffer.from(line, 'base64').toString('utf8')
  if (!text.startsWith('untrusted comment:')) {
    throw new Error(`${label} : la signature décodée ne commence pas par « untrusted comment: »`)
  }
  const trusted = text.split('\n').find((l) => l.startsWith('trusted comment:'))
  const fields = trusted === undefined ? [] : trusted.slice('trusted comment:'.length).trim().split('\t')
  if (!fields.includes(`version:${version}`)) {
    throw new Error(`${label} : le commentaire de confiance ne porte pas version:${version}`)
  }
  return line
}

/** Le manifeste, dans l'ordre de clés du format Tauri. */
export function buildManifest({ version, repo, linuxSig, windowsSig, pubDate }) {
  if (!SEMVER.test(version ?? '')) throw new Error(`version « ${version} » hors du format MAJ.MIN.PATCH`)
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) throw new Error(`dépôt « ${repo} » hors du format propriétaire/nom`)
  if (!RFC3339_UTC.test(pubDate) || Number.isNaN(Date.parse(pubDate))) {
    throw new Error(`pub-date « ${pubDate} » hors du format RFC 3339 UTC`)
  }
  const base = `https://github.com/${repo}/releases/download/v${version}`
  return {
    version,
    notes: `Typocraft ${version}`,
    pub_date: pubDate,
    platforms: {
      'linux-x86_64-bin': {
        signature: checkSig(linuxSig, version, 'linux'),
        url: `${base}/typocraft-linux-x86_64`,
      },
      'windows-x86_64': {
        signature: checkSig(windowsSig, version, 'windows'),
        url: `${base}/typocraft-windows-x86_64-setup.exe`,
      },
    },
  }
}

/** Arguments `--nom valeur` ; lève une Error sur un argument inconnu ou sans valeur. */
export function parseArgs(argv) {
  const known = new Set(['version', 'repo', 'linux-sig', 'windows-sig', 'pub-date'])
  const args = {}
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i].replace(/^--/, '')
    if (!argv[i].startsWith('--') || !known.has(name) || i + 1 >= argv.length) {
      throw new Error(`argument « ${argv[i]} » inconnu ou sans valeur`)
    }
    args[name] = argv[i + 1]
  }
  for (const name of ['version', 'repo', 'linux-sig', 'windows-sig']) {
    if (args[name] === undefined) throw new Error(`--${name} manquant`)
  }
  return args
}

function main() {
  try {
    const args = parseArgs(process.argv.slice(2))
    const manifest = buildManifest({
      version: args.version,
      repo: args.repo,
      linuxSig: readFileSync(args['linux-sig'], 'utf8'),
      windowsSig: readFileSync(args['windows-sig'], 'utf8'),
      pubDate: args['pub-date'] ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    })
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`)
  } catch (e) {
    process.stderr.write(`latest-json : ${e.message}\n`)
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
