// 审计打包产物里的 invoke 调用：**文档级命令必须带 tab**（多标签后每个命令都要指明标签页）。
//
// 背景：多标签改造时漏传过一次 tab（正常打字那条路径），Rust 直接报
// "command edit missing required key tab"，而前端把异常吞掉 → 自检静默失败。
// 这个脚本在打包后扫一遍产物，把这类漏传挡在发布前。
//
// 用法：node md-bench/web/audit_invoke.mjs [dist/assets 目录]
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const DIR = process.argv[2] ?? 'E:/MarkEditor/web/dist/assets'
const file = readdirSync(DIR).find((f) => /^index-.*\.js$/.test(f))
if (!file) {
  console.error('找不到 index-*.js（先跑 npm run build）')
  process.exit(2)
}
const text = readFileSync(join(DIR, file), 'utf8')

/** 必须带 tab 的命令（带文档/标签语义）。 */
const NEED_TAB = [
  'open_document', 'new_document', 'close_document', 'get_blocks_html', 'edit',
  'undo', 'redo', 'get_block_source', 'doc_meta', 'get_document_text',
  'footnote_block', 'save_document', 'save_document_as', 'search_document',
  'outline_document', 'export_html', 'export_html_file', 'read_doc_image', 'save_image',
]

/** 不该带 tab 的命令（应用级 / 文件级）。 */
const NO_TAB = [
  'take_pending_paths', 'load_settings', 'save_settings', 'pick_open_path',
  'claim_recent', 'canonical_path', 'export_png_file', 'app_platform',
]

const findCalls = (cmd) => {
  // 命令名以字符串字面量出现，后面紧跟参数对象
  const re = new RegExp('([`\'"])' + cmd + '\\1\\s*,\\s*\\{', 'g')
  const out = []
  let m
  while ((m = re.exec(text)) !== null) {
    // 参数对象从 '{' 开始，取到配对的 '}'（源码里没有嵌套对象字面量，最多一层）
    let i = m.index + m[0].length - 1
    let depth = 0
    let end = i
    for (; end < text.length; end++) {
      const ch = text[end]
      if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) break
      }
    }
    out.push(text.slice(i + 1, end))
  }
  return out
}

let bad = 0
for (const cmd of NEED_TAB) {
  const calls = findCalls(cmd)
  if (calls.length === 0) {
    console.log(`?? ${cmd}: 产物里没找到调用`)
    continue
  }
  for (const args of calls) {
    if (!/\btab\s*:/.test(args)) {
      bad++
      console.log(`FAIL ${cmd}: 漏传 tab → {${args.slice(0, 120)}}`)
    }
  }
  console.log(`ok  ${cmd}: ${calls.length} 处调用，都带 tab`)
}
for (const cmd of NO_TAB) {
  const calls = findCalls(cmd)
  const withTab = calls.filter((a) => /\btab\s*:/.test(a)).length
  if (withTab > 0) {
    bad++
    console.log(`FAIL ${cmd}: 不该带 tab 却带了（${withTab} 处）`)
  } else {
    console.log(`ok  ${cmd}: ${calls.length} 处调用，不带 tab ✓`)
  }
}

console.log(bad === 0 ? '\n全部通过' : `\n有 ${bad} 处问题`)
process.exit(bad === 0 ? 0 : 1)
