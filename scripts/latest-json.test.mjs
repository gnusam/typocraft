// latest-json.mjs : sortie exacte sur des .sig témoins, et les refus.
//
// Lancement : npm test (Node >= 22.6), sans dépendance.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildManifest } from './latest-json.mjs'

/** .sig témoin : base64 d'un texte de la forme d'une signature minisign (ce que produit Tauri). */
function sig(file, version) {
  const text =
    'untrusted comment: signature from tauri secret key\n' +
    'RUQtemoinSignatureDuFichier==\n' +
    `trusted comment: timestamp:1796886000\tfile:${file}\tversion:${version}\n` +
    'temoinSignatureGlobale==\n'
  return Buffer.from(text).toString('base64')
}

const linux = sig('typocraft-linux-x86_64', '0.3.0')
const windows = sig('typocraft-windows-x86_64-setup.exe', '0.3.0')
const opts = {
  version: '0.3.0',
  repo: 'gnusam/typocraft',
  linuxSig: `${linux}\n`,
  windowsSig: windows,
  pubDate: '2026-12-10T07:00:00Z',
}

// Sortie exacte, clé pour clé et dans l'ordre : l'exemple du format de latest.json.
{
  const expected = {
    version: '0.3.0',
    notes: 'Typocraft 0.3.0',
    pub_date: '2026-12-10T07:00:00Z',
    platforms: {
      'linux-x86_64-bin': {
        signature: linux,
        url: 'https://github.com/gnusam/typocraft/releases/download/v0.3.0/typocraft-linux-x86_64',
      },
      'windows-x86_64': {
        signature: windows,
        url: 'https://github.com/gnusam/typocraft/releases/download/v0.3.0/typocraft-windows-x86_64-setup.exe',
      },
    },
  }
  const got = buildManifest(opts)
  assert.deepEqual(got, expected)
  assert.equal(JSON.stringify(got), JSON.stringify(expected))
}

// Les quatre refus : version hors semver, .sig vide ou multiligne, décodage sans « untrusted comment: »,
// commentaire de confiance sans la version annoncée.
{
  assert.throws(() => buildManifest({ ...opts, version: 'v0.3.0' }), /hors du format/)
  assert.throws(() => buildManifest({ ...opts, version: '0.3' }), /hors du format/)
  assert.throws(() => buildManifest({ ...opts, linuxSig: '\n' }), /vide/)
  assert.throws(() => buildManifest({ ...opts, windowsSig: '' }), /vide/)
  assert.throws(() => buildManifest({ ...opts, linuxSig: `${linux}\n${linux}\n` }), /plusieurs lignes/)
  const sansEntete = Buffer.from('comment: autre chose\nRUQ==\ntrusted comment: version:0.3.0\nx\n').toString('base64')
  assert.throws(() => buildManifest({ ...opts, windowsSig: sansEntete }), /untrusted comment/)
  assert.throws(() => buildManifest({ ...opts, linuxSig: sig('typocraft-linux-x86_64', '0.2.9') }), /version:0\.3\.0/)
  assert.throws(() => buildManifest({ ...opts, windowsSig: sig('x', '0.3.01') }), /version:0\.3\.0/)
}

// Ligne de commande : sortie JSON sur la sortie standard, refus par un code de sortie non nul.
{
  const dir = mkdtempSync(join(tmpdir(), 'latest-json-'))
  try {
    writeFileSync(join(dir, 'linux.sig'), `${linux}\n`)
    writeFileSync(join(dir, 'windows.sig'), `${windows}\n`)
    const script = fileURLToPath(new URL('./latest-json.mjs', import.meta.url))
    const run = (version) =>
      spawnSync(process.execPath, [
        script, '--version', version, '--repo', 'gnusam/typocraft',
        '--linux-sig', join(dir, 'linux.sig'), '--windows-sig', join(dir, 'windows.sig'),
        '--pub-date', '2026-12-10T07:00:00Z',
      ], { encoding: 'utf8' })
    const ok = run('0.3.0')
    assert.equal(ok.status, 0, ok.stderr)
    assert.equal(ok.stdout, `${JSON.stringify(buildManifest(opts), null, 2)}\n`)
    const refuse = run('0.3.1')
    assert.equal(refuse.status, 1)
    assert.equal(refuse.stdout, '')
    assert.match(refuse.stderr, /^latest-json : linux : /)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log('latest-json.test.mjs : ok')
