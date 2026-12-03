//! 增量定义表 vs 整篇重扫：**Rust 侧**差分 fuzz。
//!
//! 架构文档 3.11 记的那轮差分 fuzz 跑在 **JS 模型**上——模型是照 Rust 规则重写的，
//! 它验证"规则本身对不对"，验证不了"Rust 实现有没有照规则写"。这一层缺口由本文件补上：
//! 直接拿 Rust 实现跟**真相**（`DocDefs::scan` 整篇重扫）对账。
//!
//! 不变量：每次编辑之后，`Editor.defs`（增量维护的表）必须与
//! `DocDefs::scan(全文)`（真相）**逐字段相同**。
//! 不相同 = 某次编辑后该重扫却没重扫 → 定义表过期 → 引用渲染成字面文本。
//!
//! 只比**渲染真正用到的字段**：
//! - 脚注：`label` / `ix`（编号）/ `start`（脚注块自引用、跳转锚点靠它）；
//!   `end`（含续行）只参与 `refresh_defs` 的内部判重，不进渲染 → 不比。
//! - 链接定义：`label` / `start` / `end`（`suffix` 逐字取 `text[start..end]` 拼给 comrak）。
//!
//! 规模：CI 三个平台各跑一遍（`cargo test --lib`），别调太大。
//! 失败时打印种子 + 步号 + 文档全文 → 可原样复现。

use super::defs::DocDefs;
use super::edit::Editor;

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

/// 增量维护的定义表必须始终等于整篇重扫的结果。
#[test]
fn 增量定义表与整篇重扫始终一致() {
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
            let out = e.edit(s, en, tok);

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

            // 撤销 / 重做走的是同一条刷新路径，也要对得上。
            if step % 5 == 4 {
                e.undo().expect("应能撤销");
                let truth = DocDefs::scan(e.doc.text());
                assert_eq!(
                    sig(&e.defs),
                    sig(&truth),
                    "seed={seed} step={step} 撤销后对不上\n文档:\n{}",
                    e.doc.text()
                );
                e.redo().expect("应能重做");
                let truth = DocDefs::scan(e.doc.text());
                assert_eq!(
                    sig(&e.defs),
                    sig(&truth),
                    "seed={seed} step={step} 重做后对不上\n文档:\n{}",
                    e.doc.text()
                );
            }
        }
    }
    assert!(变了 > 0, "fuzz 没碰到「定义渲染结果变了」的场景");
    assert!(重扫了 > 0, "fuzz 没碰到「触发整篇重扫」的场景");
}
