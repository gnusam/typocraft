// Garde-fou : aucun littéral d'interface en français hors des catalogues. C'est
// une heuristique (accent, guillemets français ou mot sans ambiguïté) : un texte
// comme « Copier » lui échappe.
//
// Lancement : npm test, sans dépendance. `I18N_LISTE=1` affiche tous les
// constats, fichiers en attente compris.

import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

/** Fichiers pas encore migrés. Chaque étape retire les siens. */
const EN_ATTENTE = [
  'web/index.html',
  'web/src/exporter.ts',
  'web/src/library.ts',
  'web/src/main.ts',
  'web/src/paragraph.ts',
  'web/src/render-diagram.ts',
  'web/src/s3.ts',
  'web/src/ui.ts',
  'web/src/virtual.ts',
  'src-tauri/src/app/atomic.rs',
  'src-tauri/src/app/files.rs',
  'src-tauri/src/app/history.rs',
  'src-tauri/src/app/media.rs',
  'src-tauri/src/app/notes.rs',
  'src-tauri/src/app/s3_sync.rs',
  'src-tauri/src/app/secrets.rs',
  'src-tauri/src/app/settings.rs',
  'src-tauri/src/app/trash.rs',
  'src-tauri/src/doc/edit_fuzz.rs',
  'src-tauri/src/lib.rs',
]

const SIGNE = /[À-ÖØ-öø-ÿŒœŸ’«»]/
const MOTS = [
  'enregistr', 'fermer', 'annuler', 'ouvrir', 'fichier', 'dossier', 'onglet',
  'aucun', 'introuvable', 'impossible de', 'corbeille', 'historique', 'sans titre', 'réglage',
]
// `println!` couvre aussi `eprintln!`.
const IGNORE = ['expect(', 'panic!', 'assert', 'println!', '// i18n: diagnostic']
/** Ligne d'un `tr!` ou d'une table `L` côté Rust. */
const CATALOGUE_RUST = /\b(fr|en|es): "/

const suspect = (text) => SIGNE.test(text) || MOTS.some((m) => text.toLowerCase().includes(m))
const lineAt = (src, i) => src.slice(0, i).split('\n').length

/** Chaînes et morceaux de gabarits d'un source TypeScript, commentaires et regex écartés. */
function scanTs(src) {
  const out = []
  const braces = []
  let i = 0
  // Dernier lexème : décide si un `/` ouvre une regex ou divise.
  let prev = ''
  const push = (from, to) => out.push({ text: src.slice(from, to), from, to })
  const regexAllowed = () =>
    /^$|^[(,=:[!&|?{};+\-*%<>^~}]$|^(return|typeof|case|in|of|throw|await|yield|else)$/.test(prev)

  /** Depuis `i`, jusqu'au délimiteur fermant ; une fin de ligne avant lui trahit une erreur de lecture. */
  function quoted(close) {
    let inClass = false
    for (; src[i] !== close || inClass; i++) {
      if (i >= src.length || src[i] === '\n') throw new Error(`littéral non fermé, ligne ${lineAt(src, i)}`)
      if (src[i] === '\\') i++
      else if (close === '/' && src[i] === '[') inClass = true
      else if (inClass && src[i] === ']') inClass = false
    }
  }

  function template() {
    const from = i
    while (i < src.length && src[i] !== '`' && !src.startsWith('${', i)) i += src[i] === '\\' ? 2 : 1
    push(from, i)
    if (src[i] === '`') {
      i++
      prev = 'x'
    } else {
      i += 2
      braces.push('gabarit')
      prev = '('
    }
  }

  const word = /[\p{L}\p{N}_$]+/uy
  while (i < src.length) {
    const c = src[i]
    word.lastIndex = i
    const w = word.exec(src)
    if (w) {
      prev = w[0]
      i += w[0].length
    } else if (src.startsWith('//', i)) {
      while (i < src.length && src[i] !== '\n') i++
    } else if (src.startsWith('/*', i)) {
      i = src.indexOf('*/', i + 2) + 2
    } else if (c === "'" || c === '"') {
      const from = ++i
      quoted(c)
      push(from, i++)
      prev = 'x'
    } else if (c === '`') {
      i++
      template()
    } else if (c === '/' && regexAllowed()) {
      i++
      quoted('/')
      i++
      prev = 'x'
    } else if (c === '}' && braces.pop() === 'gabarit') {
      i++
      template()
    } else {
      if (c === '{') braces.push('bloc')
      if (!/\s/.test(c)) prev = c
      i++
    }
  }
  return out
}

/** Chaînes d'un source Rust jusqu'à son premier `#[cfg(test)]`, sans les `{captures}`. */
function scanRust(src) {
  const out = []
  let i = 0
  const push = (from, to) =>
    out.push({ text: src.slice(from, to).replace(/\{[A-Za-z_]\w*(:[^{}]*)?\}/g, ''), from, to })
  const word = /[\p{L}\p{N}_]+/uy
  while (i < src.length && !src.startsWith('#[cfg(test)]', i)) {
    word.lastIndex = i
    const w = word.exec(src)
    const raw = /(#*)"/y
    if (w) {
      i += w[0].length
      raw.lastIndex = i
      const open = /^b?r$/.test(w[0]) && raw.exec(src)
      if (open) {
        const from = raw.lastIndex
        const to = src.indexOf(`"${open[1]}`, from)
        push(from, to)
        i = to + 1 + open[1].length
      }
    } else if (src.startsWith('//', i)) {
      while (i < src.length && src[i] !== '\n') i++
    } else if (src.startsWith('/*', i)) {
      let depth = 0
      do {
        if (src.startsWith('/*', i)) depth++, (i += 2)
        else if (src.startsWith('*/', i)) depth--, (i += 2)
        else i++
      } while (depth > 0 && i < src.length)
    } else if (src[i] === '"') {
      const from = ++i
      while (i < src.length && src[i] !== '"') i += src[i] === '\\' ? 2 : 1
      push(from, i++)
    } else if (src[i] === "'") {
      // Caractère (`'"'`, `'\n'`) ou durée de vie (`'a`).
      if (src[i + 1] === '\\') i = src.indexOf("'", i + 3) + 1
      else {
        const end = i + 1 + String.fromCodePoint(src.codePointAt(i + 1)).length
        i = src[end] === "'" ? end + 1 : i + 1
      }
    } else i++
  }
  return out
}

/** Textes de `index.html`, et attributs affichés qui n'ont pas leur `data-i18n-*`. */
function scanHtml(src) {
  const blank = (s) => s.replace(/[^\n]/g, ' ')
  const html = src.replace(/<!--[\s\S]*?-->|(?<=<(script|style)\b[^>]*>)[\s\S]*?(?=<\/\1>)/g, blank)
  const out = []
  const push = (from, text) => out.push({ text, from, to: from + text.length })
  let end = 0
  for (const tag of html.matchAll(/<(?:[^<>"']|"[^"]*"|'[^']*')*>/g)) {
    const between = html.slice(end, tag.index)
    push(end + between.search(/\S|$/), between.trim())
    for (const a of tag[0].matchAll(/(?<![-\w])(title|aria-label|placeholder)="([^"]*)"/g)) {
      if (!tag[0].includes(`data-i18n-${a[1]}=`)) push(tag.index + a.index, a[2])
    }
    end = tag.index + tag[0].length
  }
  return out
}

/** Constats d'un fichier, en `{ line, text }`. */
function findings(file, src) {
  const rust = file.endsWith('.rs')
  const scan = rust ? scanRust : file.endsWith('.html') ? scanHtml : scanTs
  const lines = src.split('\n')
  return scan(src)
    .filter(({ text }) => suspect(text))
    .map(({ text, from, to }) => ({ line: lineAt(src, from), last: lineAt(src, to), text }))
    .filter(({ line, last }) =>
      [lines[line - 1], lines[last - 1]].every(
        (l) => !IGNORE.some((m) => l.includes(m)) && !(rust && CATALOGUE_RUST.test(l)),
      ),
    )
}

// Les lecteurs eux-mêmes : une erreur de découpage rendrait le garde-fou aveugle.
const textes = (file, src) => findings(file, src).map((f) => f.text)
assert.deepEqual(
  textes('a.ts', "// été\n/* été */\nx.replace(/['\"]/g, `é ${a ? 'à' : `${b}ù`} è`) / 2"),
  ['é ', 'à', 'ù', ' è'],
)
assert.deepEqual(
  textes('a.rs', "/* /* é */ é */ f::<'a>('\"', r#\"é \"x\"\"#, \"{dossier}\", \"à\") // é\n#[cfg(test)]\n\"é\""),
  ['é "x"', 'à'],
)
assert.deepEqual(textes('a.rs', 'tr!(fr: "é", en: "e",\nes: "é")\neprintln!("é");'), [])
assert.deepEqual(
  textes('a.html', '<!-- é --><p title="é" aria-label="à" data-i18n-title="k">ù</p>'),
  ['à', 'ù'],
)

const root = new URL('../../', import.meta.url)
const sources = (dir, ext) =>
  readdirSync(new URL(dir, root), { recursive: true })
    .filter((f) => f.endsWith(ext) && !f.startsWith('i18n/'))
    .map((f) => `${dir}${f}`)
    .sort()

const constats = ['web/index.html', ...sources('web/src/', '.ts'), ...sources('src-tauri/src/', '.rs')].flatMap(
  (file) => findings(file, readFileSync(new URL(file, root), 'utf8')).map((f) => ({ file, ...f })),
)
const format = ({ file, line, text }) => `${file}:${line}: ${text.trim().replace(/\s+/g, ' ')}`

if (process.env.I18N_LISTE === '1') for (const c of constats) console.log(format(c))
assert.deepEqual(
  constats.filter((c) => !EN_ATTENTE.includes(c.file)).map(format),
  [],
  'littéraux d’interface hors catalogue',
)

console.log('i18n-literals: ok')
