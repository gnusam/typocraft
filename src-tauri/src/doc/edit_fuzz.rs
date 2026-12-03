//! 增量维护 vs 整篇重算：**Rust 侧**差分 fuzz。
//!
//! 架构文档 3.11 记的那轮差分 fuzz 跑在 **JS 模型**上——模型是照 Rust 规则重写的，
//! 它验证"规则本身对不对"，验证不了"Rust 实现有没有照规则写"。这一层缺口由本文件补上：
//! 直接拿 Rust 实现跟**真相**对账。
//!
//! 对账三样，真相都是"整篇重算"：
//! 1. `Editor.defs`（增量维护的定义表） vs `DocDefs::scan(全文)`；
//! 2. `Editor.index`（增量维护的块索引） vs `BlockIndex::build(全文)`；
//! 3. 行首表（增量维护） vs 整篇重扫——但增量维护出错时会被"整表重建"自愈兜底，
//!    对账看不出来 → 额外盯 `table_rebuilt` 标志：**自愈一旦触发就是增量维护出错**。
//!
//! 只比**渲染真正用到的字段**：
//! - 脚注：`label` / `ix`（编号）/ `start`（脚注块自引用、跳转锚点靠它）；
//!   `end`（含续行）只参与 `refresh_defs` 的内部判重，不进渲染 → 不比。
//! - 链接定义：`label` / `start` / `end`（`suffix` 逐字取 `text[start..end]` 拼给 comrak）。
//!
//! 出错时把**现场**打进 panic 消息：种子 / 步号 / 编辑参数 / 文档全文 /
//! 三张表与真相的逐条差异 / `caret_u16` 那个减法的两个操作数 → 一次 CI 往返就能定位。
//!
//! 规模：CI 三个平台各跑一遍（`cargo test --lib`），别调太大。

use std::fmt::Write as _;
use std::panic::{catch_unwind, AssertUnwindSafe};

use super::blocks::{BlockIndex, BlockKind};
use super::defs::DocDefs;
use super::edit::Editor;
use super::model::Document;

/// 种子数 × 每种子步数（CI 三平台各跑一遍）。
const SEEDS: u64 = 32;
const STEPS: usize = 80;

/// 文档的"行素材"——覆盖定义、引用、空行、代码块、脚注续行。
const LINES: &[&str] = &[
    "段落文本。\n",
    "\n",
    "[a]: http://example.com/a\n",
    "[b]:\n",                          // 没有 URL → 是段落，不是定义
    "   [c]: http://example.com/c\n",  // 缩进 3 空格 → 是定义
    "    [d]: http://example.com/d\n", // 缩进 4 空格 → 代码块，不是定义
    "[^f]: 脚注内容\n",
    "脚注续行。\n",
    "# 标题\n",   // 标题能打断脚注的段落 → 脚注块不能把它吞进去
    "- 列表项\n", // 同上（列表也是能打断段落的块）
    "见[^f] 与 [a]。\n",
    "见[^g]（这个引用没有定义）。\n",
];

/// 插入用的碎片——覆盖能把定义/引用**拆开**的最小改动。
const TOKENS: &[&str] = &[
    "x",
    "中",
    "😀", // 代理对：UTF-16 偏移会落在中间
    "\n",
    "\n\n",
    " ",
    "[",
    "^",
    "]",
    ":",
    "[^g]",
    "[g]:",
    "[g]: http://x",
    "见[^f]",
    "]。",
];

/// 种子随机数（xorshift64）——为一个 PRNG 引依赖不划算。
struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
    /// `[0, n)` 里的随机数。
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

/// 定义表的"可比签名"（见文件头：只比渲染用到的字段）。
fn sig(defs: &DocDefs) -> (Vec<(String, u32, usize)>, Vec<(String, usize, usize)>) {
    (
        defs.footnotes
            .iter()
            .map(|d| (d.label.clone(), d.ix, d.start))
            .collect(),
        defs.refs
            .iter()
            .map(|d| (d.label.clone(), d.start, d.end))
            .collect(),
    )
}

/// 渲染真正依赖的部分：脚注的 (标签, 编号) + 链接的 (标签, 定义原文)。
///
/// 纯偏移平移不影响渲染 → 不算"变了"（`defs_changed` 本来就不该为它置位）。
fn render_sig(defs: &DocDefs, text: &str) -> Vec<String> {
    let mut v: Vec<String> = defs
        .footnotes
        .iter()
        .map(|d| format!("fn {}#{}", d.label, d.ix))
        .collect();
    v.extend(
        defs.refs
            .iter()
            .map(|d| format!("ref {}@{}", d.label, &text[d.start..d.end])),
    );
    v
}

/// 块索引的可比签名（`Block` 没实现 `PartialEq`，自己拼一个）。
fn index_sig(idx: &BlockIndex) -> Vec<(BlockKind, usize, usize, usize, usize)> {
    idx.blocks
        .iter()
        .map(|b| (b.kind, b.start_line, b.end_line, b.start_byte, b.end_byte))
        .collect()
}

/// 上一次 panic 的原始信息（消息 + 位置）。
/// 全局一份就够：hook 只在闭包跑的那一小会儿里换上，平时不碰它。
static LAST_PANIC: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());

/// 跑一个可能 panic 的闭包，把 panic 的**原始信息**（消息 + 位置）留下来。
///
/// 自定义 hook 是全局的 → 只在闭包跑的那一小会儿里换上，其余时间用回默认的。
fn catch_msg<T, F: FnOnce() -> T>(f: F) -> Result<T, String> {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(|info| {
        let payload = info.payload();
        let msg = if let Some(s) = payload.downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = payload.downcast_ref::<String>() {
            s.clone()
        } else {
            "（非字符串 panic）".to_string()
        };
        let loc = info
            .location()
            .map(|l| format!(" at {}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_default();
        *LAST_PANIC.lock().unwrap() = format!("{msg}{loc}");
    }));
    let r = catch_unwind(AssertUnwindSafe(f));
    std::panic::set_hook(prev);
    r.map_err(|_| LAST_PANIC.lock().unwrap().clone())
}

/// 出问题时把现场拼成一段文本。
///
/// 重点是 `caret_u16` 那个减法：`byte_to_utf16(caret_byte) - byte_to_utf16(块起点)`。
/// 下溢 = 前者 < 后者 = 光标落在了**块起点之前** = 块索引跟文档对不上。
fn diagnose(
    e: &Editor,
    before: &str,
    s: u32,
    en: u32,
    tok: &str,
    seed: u64,
    step: usize,
) -> String {
    let mut o = String::new();
    let text = e.doc.text();
    let _ = writeln!(
        o,
        "seed={seed} step={step} 编辑: utf16[{s}..{en}) 插入 {tok:?}"
    );
    let _ = writeln!(o, "编辑前文档: {before:?}");
    let _ = writeln!(o, "编辑后文档: {text:?}");

    // ---- caret 那个减法的两个操作数 ----
    let old = Document::new(before);
    let caret_byte = old.utf16_to_byte(s as usize) + tok.len();
    let caret_u16 = e.doc.byte_to_utf16(caret_byte);
    let bi = e
        .index
        .blocks
        .partition_point(|b| b.start_byte <= caret_byte)
        .saturating_sub(1);
    let blk = e.index.blocks.get(bi);
    let _ = writeln!(o, "caret_byte={caret_byte} 落在块 #{bi}: {blk:?}");
    if let Some(b) = blk {
        let bu = e.doc.byte_to_utf16(b.start_byte);
        let _ = writeln!(
            o,
            "caret_u16 减法: byte_to_utf16({caret_byte})={caret_u16} - byte_to_utf16({})={bu} → {}",
            b.start_byte,
            if caret_u16 < bu { "下溢！" } else { "ok" }
        );
    }

    // ---- 块索引 vs 整篇重建 ----
    let fresh = BlockIndex::build(&e.doc);
    let _ = writeln!(
        o,
        "块数: 增量 {} / 重建 {}",
        e.index.blocks.len(),
        fresh.blocks.len()
    );
    for (i, (a, b)) in index_sig(&e.index)
        .iter()
        .zip(index_sig(&fresh).iter())
        .enumerate()
    {
        if a != b {
            let _ = writeln!(o, "块 #{i} 不一致: 增量 {a:?} / 重建 {b:?}");
        }
    }

    // ---- 行首表 vs 整篇重建 ----
    let d = Document::new(text);
    let _ = writeln!(
        o,
        "行数: 增量 {} / 重建 {}（自愈触发: {}）",
        e.doc.line_count(),
        d.line_count(),
        e.doc.table_rebuilt
    );
    for i in 1..=e.doc.line_count().max(d.line_count()) {
        let a = if i <= e.doc.line_count() {
            Some((e.doc.line_start_byte(i), e.doc.line_start_utf16(i)))
        } else {
            None
        };
        let b = if i <= d.line_count() {
            Some((d.line_start_byte(i), d.line_start_utf16(i)))
        } else {
            None
        };
        if a != b {
            let _ = writeln!(o, "行 {i} 不一致: 增量 {a:?} / 重建 {b:?}");
        }
    }

    // ---- 定义表 vs 整篇重扫 ----
    let _ = writeln!(
        o,
        "定义: 增量 {:?} / 重建 {:?}",
        sig(&e.defs),
        sig(&DocDefs::scan(text))
    );
    o
}

fn gen_doc(rng: &mut Rng) -> String {
    let n = 4 + rng.below(24);
    let mut s = String::new();
    for _ in 0..n {
        s.push_str(LINES[rng.below(LINES.len())]);
    }
    s
}

/// 随机编辑：起点 / 终点（UTF-16）/ 插入内容。
fn gen_edit(rng: &mut Rng, len16: usize) -> (u32, u32, &'static str) {
    let s = rng.below(len16 + 1) as u32;
    let e = (s + rng.below(5) as u32).min(len16 as u32);
    let tok = TOKENS[rng.below(TOKENS.len())];
    (s, e, tok)
}

/// 增量维护的三张表必须始终等于整篇重算的结果。
#[test]
fn 增量维护与整篇重算始终一致() {
    let mut 变了 = 0usize;
    let mut 重扫了 = 0usize;
    for seed in 1..=SEEDS {
        let mut rng = Rng::new(seed);
        let doc = gen_doc(&mut rng);
        let mut e = Editor::new(&doc);
        for step in 0..STEPS {
            let old_text = e.doc.text().to_string();
            let old_truth = DocDefs::scan(&old_text);
            let len16 = old_text.chars().map(char::len_utf16).sum::<usize>();
            let (s, en, tok) = gen_edit(&mut rng, len16);

            let out = match catch_msg(|| e.edit(s, en, tok)) {
                Ok(o) => o,
                Err(msg) => panic!(
                    "编辑里 panic: {msg}\n{}",
                    diagnose(&e, &old_text, s, en, tok, seed, step)
                ),
            };

            // 0. 块索引必须是一个**划分**：按 start_byte 升序、互不重叠。
            //    `blocks_around` 靠这个前提挑块；一旦重叠 → 挑错块 →
            //    窗口重索引把索引写坏 → `caret_u16` 减法下溢 → 编辑崩。
            for w in e.index.blocks.windows(2) {
                assert!(
                    w[0].end_byte <= w[1].start_byte,
                    "seed={seed} step={step} 块区间重叠: {:?} 与 {:?}\n{}",
                    w[0],
                    w[1],
                    diagnose(&e, &old_text, s, en, tok, seed, step)
                );
            }

            // 1. 块索引 = 整篇重建
            let fresh = BlockIndex::build(&e.doc);
            assert_eq!(
                index_sig(&e.index),
                index_sig(&fresh),
                "seed={seed} step={step} 块索引跟整篇重建对不上\n{}",
                diagnose(&e, &old_text, s, en, tok, seed, step)
            );

            // 2. 定义表 = 整篇重扫
            let new_truth = DocDefs::scan(e.doc.text());
            let got = sig(&e.defs);
            let want = sig(&new_truth);
            assert_eq!(
                got, want,
                "seed={seed} step={step}\n编辑: {s}..{en} 插入 {tok:?}\n文档:\n{}\n增量: {got:?}\n真相: {want:?}",
                e.doc.text()
            );
            if render_sig(&old_truth, &old_text) != render_sig(&new_truth, e.doc.text()) {
                变了 += 1;
                assert!(
                    out.defs_changed,
                    "seed={seed} step={step}: 定义渲染结果变了却没报 defs_changed\n文档:\n{}",
                    e.doc.text()
                );
            }
            if out.defs_changed {
                重扫了 += 1;
            }

            // 3. 行首表：增量维护出错时会被"整表重建"自愈兜底，对账看不出来
            //    → 直接盯自愈标志：它一触发就说明增量维护有 bug（release 里就中招了）。
            assert!(
                !e.doc.table_rebuilt,
                "seed={seed} step={step} 行首表增量维护出错，靠整表重建兜底\n{}",
                diagnose(&e, &old_text, s, en, tok, seed, step)
            );

            // 撤销 / 重做走的是同一条刷新路径，也要对得上。
            if step % 5 == 4 {
                if let Err(msg) = catch_msg(|| e.undo().expect("应能撤销")) {
                    panic!(
                        "撤销里 panic: {msg}\n{}",
                        diagnose(&e, &old_text, s, en, tok, seed, step)
                    );
                }
                let truth = DocDefs::scan(e.doc.text());
                assert_eq!(
                    sig(&e.defs),
                    sig(&truth),
                    "seed={seed} step={step} 撤销后对不上\n文档:\n{}",
                    e.doc.text()
                );
                assert_eq!(
                    index_sig(&e.index),
                    index_sig(&BlockIndex::build(&e.doc)),
                    "seed={seed} step={step} 撤销后块索引跟整篇重建对不上\n{}",
                    diagnose(&e, &old_text, s, en, tok, seed, step)
                );
                if let Err(msg) = catch_msg(|| e.redo().expect("应能重做")) {
                    panic!(
                        "重做里 panic: {msg}\n{}",
                        diagnose(&e, &old_text, s, en, tok, seed, step)
                    );
                }
                let truth = DocDefs::scan(e.doc.text());
                assert_eq!(
                    sig(&e.defs),
                    sig(&truth),
                    "seed={seed} step={step} 重做后对不上\n文档:\n{}",
                    e.doc.text()
                );
                assert_eq!(
                    index_sig(&e.index),
                    index_sig(&BlockIndex::build(&e.doc)),
                    "seed={seed} step={step} 重做后块索引跟整篇重建对不上\n{}",
                    diagnose(&e, &old_text, s, en, tok, seed, step)
                );
            }
        }
    }
    assert!(变了 > 0, "fuzz 没碰到「定义渲染结果变了」的场景");
    assert!(重扫了 > 0, "fuzz 没碰到「触发整篇重扫」的场景");
}
