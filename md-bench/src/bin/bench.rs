// M0 性能基准：把「读文件 → 建块索引 → 逐块渲染 → 定义扫描」串成一条可复跑的流水线。
//
// 用法：
//   cargo run --release --bin bench -- [文件路径]
// 不给路径 → 用自造的合成样本（约 2.5 MB），写在 md-bench/target/bench-synthetic.md，
// 缺失（或明显偏小）时自动生成；确定性生成，两次运行可比。
//
// 口径全部对齐 src-tauri（那是应用的真实实现，md-bench 是它的测量台）：
//   - comrak 配置 → src-tauri/src/doc/mod.rs 的 options()
//   - 块划分     → src-tauri/src/doc/blocks.rs 的 parse_slice（顶层节点 + sourcepos）
//   - 定义行扫描 → src-tauri/src/doc/defs.rs 的 scan_def_lines
// md-bench 只有 bin、没有库可复用，这三段在这里各写一份最小实现（改口径时三边一起改）。
//
// 验收口径：平均单块渲染耗时 < 1 ms（M0.4）。

use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::time::Instant;

use comrak::nodes::NodeValue;
use comrak::{parse_document, Arena, Options};

// ---------- 配置 ----------

/// 与 src-tauri/src/doc/mod.rs 的 options() 一致（应用的真实 comrak 配置）。
fn opts() -> Options<'static> {
    let mut o = Options::default();
    o.extension.table = true;
    o.extension.strikethrough = true;
    o.extension.tasklist = true;
    o.extension.autolink = true;
    o.extension.math_dollars = true;
    o.extension.math_dollars_block = true;
    o.extension.math_code = true;
    o.extension.footnotes = true;
    o.render.r#unsafe = true;
    o
}

// ---------- 块索引（对照 src-tauri/src/doc/blocks.rs） ----------

/// 一个顶层块在源文档中的位置。
#[derive(Debug)]
struct Block {
    start_byte: usize,
    end_byte: usize,
    kind: &'static str,
}

/// 每行起始字节偏移（索引 0 对应第 1 行）。
fn line_starts(text: &str) -> Vec<usize> {
    let mut v = vec![0usize];
    for (i, b) in text.bytes().enumerate() {
        if b == b'\n' {
            v.push(i + 1);
        }
    }
    v
}

/// comrak 的 sourcepos → 字节区间（start 含，end 不含）。
///
/// 口径（架构文档 4.1 节 / md-bench/SRCCOL.txt 实测）：
/// - `start.column` 是首字节的 1-based 位置 → `byte = 行首 + (column - 1)`
/// - `end.column` 指向末字节的 1-based 位置 → `byte = 行首 + column`（exclusive）
fn sp_bytes(starts: &[usize], sl: usize, sc: usize, el: usize, ec: usize) -> Option<(usize, usize)> {
    if sl == 0 || el == 0 || sc == 0 || ec == 0 {
        return None;
    }
    let s = *starts.get(sl - 1)? + (sc - 1);
    let e = *starts.get(el - 1)? + ec;
    Some((s, e))
}

/// 把字节偏移收进合法字符边界（切在多字节字符中间会让切片 panic）。
fn snap(text: &str, mut i: usize) -> usize {
    if i > text.len() {
        i = text.len();
    }
    while i > 0 && !text.is_char_boundary(i) {
        i -= 1;
    }
    i
}

fn kind_of(v: &NodeValue) -> &'static str {
    match v {
        NodeValue::Paragraph => "Paragraph",
        NodeValue::Heading(_) => "Heading",
        NodeValue::CodeBlock(_) => "CodeBlock",
        NodeValue::HtmlBlock(_) => "HtmlBlock",
        NodeValue::List(_) => "List",
        NodeValue::BlockQuote => "BlockQuote",
        NodeValue::ThematicBreak(_) => "ThematicBreak",
        NodeValue::Table(_) => "Table",
        NodeValue::FrontMatter(_) => "FrontMatter",
        _ => "Other",
    }
}

/// 整篇切顶层块。
///
/// 与 `blocks.rs::parse_slice` 同口径：
/// - 顶层节点 + sourcepos → 块；
/// - 脚注定义节点**剔掉**、引用式链接定义 comrak 根本**不产生节点** → 两者都用
///   定义行扫描器补成独立的块（否则脚注定义块会在窗口重索引时凭空消失）；
/// - 按源码位置排序（comrak 会把脚注定义挪到文末，块序号必须跟源码一致）。
fn build_blocks(text: &str, o: &Options) -> Vec<Block> {
    let starts = line_starts(text);
    let arena = Arena::new();
    let root = parse_document(&arena, text, o);

    let mut blocks: Vec<Block> = Vec::new();
    for c in root.children() {
        let ast = c.data.borrow();
        if matches!(ast.value, NodeValue::FootnoteDefinition(_)) {
            continue;
        }
        let sp = ast.sourcepos;
        let Some((s, e)) = sp_bytes(&starts, sp.start.line, sp.start.column, sp.end.line, sp.end.column)
        else {
            continue;
        };
        let s = snap(text, s);
        let e = snap(text, e);
        if e <= s {
            continue;
        }
        blocks.push(Block {
            start_byte: s,
            end_byte: e,
            kind: kind_of(&ast.value),
        });
    }

    for d in scan_def_lines(text) {
        blocks.push(Block {
            start_byte: d.start,
            end_byte: d.end,
            kind: if d.is_footnote { "FootnoteDef" } else { "RefDef" },
        });
    }

    blocks.sort_by_key(|b| b.start_byte);
    blocks
}

// ---------- 定义行扫描（对照 src-tauri/src/doc/defs.rs） ----------

/// 一个定义行（`[label]: url` 或 `[^label]: 内容`）。
struct DefLine {
    is_footnote: bool,
    /// 字节区间 `[start, end)`（不含行尾换行；脚注定义含它的续行）。
    start: usize,
    end: usize,
}

/// 解析一行开头的 `[^label]:` 或 `[label]:`。
fn parse_def_line(body: &str) -> Option<(&str, bool, &str)> {
    let rest = body.strip_prefix('[')?;
    let is_footnote = rest.starts_with('^');
    let rest = if is_footnote { &rest[1..] } else { rest };
    let end = rest.find(']')?;
    let label = &rest[..end];
    let after = rest[end + 1..].strip_prefix(':')?;
    Some((label, is_footnote, after))
}

/// 扫出文档里所有**定义行**。
///
/// 口径与 `defs.rs::scan_def_lines` 一致：只认块起始处（缩进 ≤ 3）的定义行
/// ——段落中间的 `[x]: url` 是段落的续行，认成定义会让块区间重叠；
/// 脚注定义的内容延续到空行为止。
fn scan_def_lines(text: &str) -> Vec<DefLine> {
    let mut out = Vec::new();
    let mut at_block_start = true;
    let mut byte = 0usize;
    let mut lines = text.split_inclusive('\n').peekable();

    while let Some(line) = lines.next() {
        let body = line.trim_start();
        let indent = line.len() - body.len();
        let content = body.trim_end_matches(|c| c == '\r' || c == '\n');
        let is_blank = content.trim().is_empty();

        if !is_blank && at_block_start && indent <= 3 {
            if let Some((_label, is_footnote, after)) = parse_def_line(content) {
                // 引用式链接定义必须**有 URL**（`[x]:` 后面空着不算定义 → 是段落）。
                let ok = is_footnote || !after.trim().is_empty();
                if ok {
                    let start = byte + indent;
                    let mut end = start + content.len();
                    byte += line.len();
                    if is_footnote {
                        // 脚注定义的内容延续到空行为止。
                        while let Some(next) = lines.peek() {
                            if next.trim().is_empty() {
                                break;
                            }
                            end += next.len();
                            byte += next.len();
                            lines.next();
                        }
                        at_block_start = false;
                    } else {
                        at_block_start = true;
                    }
                    out.push(DefLine {
                        is_footnote,
                        start,
                        end,
                    });
                    continue;
                }
            }
        }
        at_block_start = is_blank;
        byte += line.len();
    }
    out
}

// ---------- 渲染 ----------

/// 渲染一个块：单独解析 + 单独出 HTML。
///
/// 注意：孤立渲染时 comrak 看不到别的块里的定义 → 脚注引用会退化成字面文本
/// （应用侧的做法是把这块用到的定义拼在后面一起解析，见 `doc/defs.rs`）。
/// 这里是基线测量，不拼定义。
fn render_block(src: &str, o: &Options) -> String {
    let arena = Arena::new();
    let root = parse_document(&arena, src, o);
    let mut out = String::new();
    comrak::format_html(root, o, &mut out).unwrap();
    out
}

/// 整篇一次解析 + 渲染（作为逐块渲染的参照）。
fn render_whole(text: &str, o: &Options) -> (String, f64) {
    let t = Instant::now();
    let arena = Arena::new();
    let root = parse_document(&arena, text, o);
    let mut out = String::with_capacity(text.len() * 2);
    comrak::format_html(root, o, &mut out).unwrap();
    (out, t.elapsed().as_secs_f64() * 1000.0)
}

// ---------- 合成样本 ----------

/// 线性同余发生器：合成样本必须确定性生成，否则两次运行的数字不可比。
struct Lcg(u64);

impl Lcg {
    fn next(&mut self) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        self.0 >> 33
    }
}

/// 造一份约 2.5 MB 的合成 Markdown（标题/段落/列表/代码块/表格/引用/脚注/定义行）。
///
/// 写到 `target/`（构建目录）——不污染源码树；文件缺失时 bench 会自动重新生成。
fn gen_synthetic(path: &Path) -> std::io::Result<usize> {
    const TARGET: usize = 2_500_000;
    let mut buf = String::with_capacity(TARGET + (1 << 16));
    let mut rng = Lcg(0x5eed_1234_5678_9abc);
    let mut i = 0usize;

    while buf.len() < TARGET {
        i += 1;
        let n = rng.next();
        let _ = write!(buf, "## 第 {i} 节 —— 合成样本 {n}\n\n");
        buf.push_str(
            "段落文本，包含 **粗体**、*斜体*、`行内代码`、[链接](https://example.com/x) 与中文标点。\n\n",
        );
        buf.push_str("- 列表项一\n- 列表项二 **加粗**\n- 列表项三 `code`\n\n");
        buf.push_str("1. 有序项一\n2. 有序项二\n\n");
        let _ = write!(
            buf,
            "```rust\nfn main() {{\n    println!(\"第 {i} 节\");\n}}\n```\n\n"
        );
        buf.push_str("| 列 A | 列 B | 列 C |\n| --- | --- | --- |\n");
        for r in 0..4 {
            let _ = write!(buf, "| 值{r} | {n} | 文本 |\n");
        }
        buf.push('\n');
        let _ = write!(buf, "> 引用块：第 {i} 节的内容。\n> 第二行。\n\n");
        let _ = write!(buf, "脚注引用[^fn{i}]。\n\n[^fn{i}]: 脚注内容 {n}。\n\n");
        let _ = write!(buf, "[ref{i}]: https://example.com/ref/{i}\n\n");
        let _ = write!(buf, "![图片](img/{n}.png)\n\n---\n\n");
    }

    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(path, &buf)?;
    Ok(buf.len())
}

/// 默认样本路径：`md-bench/target/bench-synthetic.md`（构建目录，不污染源码树）。
fn default_sample_path() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join("bench-synthetic.md")
}

// ---------- 输出 ----------

/// JSON 字符串转义（只转义引号/反斜杠/控制字符，够用且不引依赖）。
fn esc(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 16);
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            '\r' => o.push_str("\\r"),
            '\t' => o.push_str("\\t"),
            c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o
}

// ---------- 主流程 ----------

fn main() {
    let arg = std::env::args().nth(1);
    let path = match arg {
        Some(p) => PathBuf::from(p),
        None => {
            let p = default_sample_path();
            // 样本缺失（或明显偏小）时自动生成。
            let need = std::fs::metadata(&p)
                .map(|m| m.len() < 1_000_000)
                .unwrap_or(true);
            if need {
                match gen_synthetic(&p) {
                    Ok(n) => println!("（已生成合成样本：{} 字节）", n),
                    Err(e) => {
                        eprintln!("生成合成样本失败：{}：{}", p.display(), e);
                        std::process::exit(1);
                    }
                }
            }
            p
        }
    };

    // ---- 1. 读文件 ----
    let t = Instant::now();
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("读取 {:?} 失败：{}", path, e));
    let read_ms = t.elapsed().as_secs_f64() * 1000.0;

    let o = opts();

    // ---- 2. 建块索引 ----
    let t = Instant::now();
    let blocks = build_blocks(&text, &o);
    let index_ms = t.elapsed().as_secs_f64() * 1000.0;

    // ---- 4. 定义行扫描 ----
    let t = Instant::now();
    let defs = scan_def_lines(&text);
    let defs_ms = t.elapsed().as_secs_f64() * 1000.0;
    let n_footnotes = defs.iter().filter(|d| d.is_footnote).count();
    let n_refdefs = defs.len() - n_footnotes;

    // ---- 3. 逐块渲染 ----
    let mut per_block_us: Vec<f64> = Vec::with_capacity(blocks.len());
    let mut html_bytes = 0usize;
    let t = Instant::now();
    for b in &blocks {
        let src = &text[b.start_byte..b.end_byte];
        let t2 = Instant::now();
        let html = render_block(src, &o);
        per_block_us.push(t2.elapsed().as_secs_f64() * 1e6);
        html_bytes += html.len();
        std::hint::black_box(&html);
    }
    let render_ms = t.elapsed().as_secs_f64() * 1000.0;

    let (_whole_html, whole_ms) = render_whole(&text, &o);

    // ---- 5. 规模统计 ----
    let bytes = text.len();
    let chars = text.chars().count();
    let lines = text.lines().count();

    let mut sorted = per_block_us.clone();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let avg_us = if blocks.is_empty() {
        0.0
    } else {
        render_ms * 1000.0 / blocks.len() as f64
    };
    let med_us = sorted.get(sorted.len() / 2).copied().unwrap_or(0.0);
    let p95_us = sorted.get(sorted.len() * 95 / 100).copied().unwrap_or(0.0);
    let max_us = sorted.last().copied().unwrap_or(0.0);

    // 块类型分布（顺带验证块索引没坏）
    let mut dist: Vec<(&'static str, usize)> = Vec::new();
    for b in &blocks {
        match dist.iter_mut().find(|(k, _)| *k == b.kind) {
            Some(e) => e.1 += 1,
            None => dist.push((b.kind, 1)),
        }
    }
    dist.sort_by(|a, b| b.1.cmp(&a.1));

    // ---- 输出 ----
    println!("# M0 性能基准 — {}", path.display());
    println!();
    println!("## 规模");
    println!(
        "  字节：{}  字符：{}  行：{}",
        bytes, chars, lines
    );
    println!("  顶层块：{}", blocks.len());
    println!("  块类型分布：");
    for (k, n) in &dist {
        println!("    {:<14} {}", k, n);
    }
    println!();
    println!("## 读文件");
    println!("  耗时：{read_ms:.2} ms（{} 字节）", bytes);
    println!();
    println!("## 建块索引");
    println!("  耗时：{index_ms:.2} ms（{} 块）", blocks.len());
    println!();
    println!("## 整篇渲染（逐块）");
    println!("  总耗时：{render_ms:.2} ms");
    println!(
        "  平均单块：{avg_us:.2} µs  中位 {med_us:.2} µs  P95 {p95_us:.2} µs  最大 {max_us:.2} µs"
    );
    println!(
        "  M0.4 验收（单块 < 1 ms）：{}",
        if avg_us < 1000.0 { "通过 ✓" } else { "未通过 ✗" }
    );
    println!("  HTML 合计：{} 字节", html_bytes);
    println!("  整篇一次解析+渲染（参照）：{whole_ms:.2} ms");
    println!(
        "  注：定义行块（RefDef/FootnoteDef）孤立渲染成空——comrak 消费掉引用定义，\
         没被引用的脚注定义也会被丢掉（应用侧靠拼定义/self_ref 补，见 doc/defs.rs）。"
    );
    println!();
    println!("## 定义行扫描");
    println!(
        "  耗时：{defs_ms:.2} ms（脚注定义 {} 个 / 引用式链接定义 {} 个）",
        n_footnotes, n_refdefs
    );

    // 汇总行（人类可读）+ JSON 行（机器可读，脚本抓最后一行即可）
    println!();
    println!(
        "汇总：{} 字节 / {} 字符 / {} 行 / {} 块；读文件 {:.2} ms；建块索引 {:.2} ms；逐块渲染 {:.2} ms（平均 {:.2} µs/块，中位 {:.2} µs，P95 {:.2} µs，最大 {:.2} µs）；定义扫描 {:.2} ms（脚注 {} 个 / 引用定义 {} 个）",
        bytes,
        chars,
        lines,
        blocks.len(),
        read_ms,
        index_ms,
        render_ms,
        avg_us,
        med_us,
        p95_us,
        max_us,
        defs_ms,
        n_footnotes,
        n_refdefs
    );
    println!(
        "{{\"path\":\"{}\",\"bytes\":{},\"chars\":{},\"lines\":{},\"blocks\":{},\"read_ms\":{:.3},\"index_ms\":{:.3},\"render_ms\":{:.3},\"render_avg_us\":{:.3},\"render_median_us\":{:.3},\"render_p95_us\":{:.3},\"render_max_us\":{:.3},\"whole_doc_ms\":{:.3},\"defs_ms\":{:.3},\"footnotes\":{},\"refdefs\":{},\"html_bytes\":{}}}",
        esc(&path.display().to_string()),
        bytes,
        chars,
        lines,
        blocks.len(),
        read_ms,
        index_ms,
        render_ms,
        avg_us,
        med_us,
        p95_us,
        max_us,
        whole_ms,
        defs_ms,
        n_footnotes,
        n_refdefs,
        html_bytes
    );
}

// ---------- 自检 ----------

#[cfg(test)]
mod tests {
    use super::*;

    /// 内联小样本，不读 samples/、不联网、不写仓库源码树。
    const SAMPLE: &str = "\
# 一级标题

正文段落，包含 **粗体**、*斜体*、`行内代码` 与 [链接](https://example.com)。

## 二级标题

> 引用块

- 列表项一
- 列表项二

```rust
fn main() {
    println!(\"hi\");
}
```

| 列 A | 列 B |
| --- | --- |
| 1 | 2 |

---

正文见 [文档][doc] 与脚注[^n]。

[doc]: https://example.com

[^n]: 脚注内容
";

    #[test]
    fn 建块与渲染可用() {
        let o = opts();
        let blocks = build_blocks(SAMPLE, &o);
        assert!(!blocks.is_empty(), "块数应为 0，实际 {:?}", blocks.len());

        // 块区间必须单调不重叠（重叠 → 编辑偏移会落到别的块里）
        for w in blocks.windows(2) {
            assert!(
                w[0].end_byte <= w[1].start_byte,
                "块区间重叠：{:?} 与 {:?}",
                w[0],
                w[1]
            );
        }
        // 每个块都要能切出非空源码
        for b in &blocks {
            assert!(b.end_byte <= SAMPLE.len());
            assert!(SAMPLE.is_char_boundary(b.start_byte));
            assert!(SAMPLE.is_char_boundary(b.end_byte));
            assert!(b.end_byte > b.start_byte, "空块：{:?}", b);
        }
    }

    #[test]
    fn 渲染结果非空() {
        let o = opts();
        let blocks = build_blocks(SAMPLE, &o);
        let mut total = 0usize;
        for b in &blocks {
            let html = render_block(&SAMPLE[b.start_byte..b.end_byte], &o);
            // 定义行块渲染成空是**正常的**：引用式链接定义被 comrak 消费掉；
            // 脚注定义在孤立渲染时没有引用者 → comrak 把它丢掉
            // （应用侧靠 self_ref 补一个自引用，见 doc/defs.rs）。
            if b.kind != "RefDef" && b.kind != "FootnoteDef" {
                assert!(!html.is_empty(), "块渲染结果为空：{:?}", b);
            }
            total += html.len();
        }
        assert!(total > 0, "渲染结果总长应为 0");
    }

    #[test]
    fn 定义行扫描对() {
        let defs = scan_def_lines(SAMPLE);
        assert_eq!(defs.iter().filter(|d| d.is_footnote).count(), 1);
        assert_eq!(defs.iter().filter(|d| !d.is_footnote).count(), 1);
        // 定义行的字节区间要落在原文里
        for d in &defs {
            assert!(d.end <= SAMPLE.len());
            assert!(d.end > d.start);
            assert!(SAMPLE.is_char_boundary(d.start));
            assert!(SAMPLE.is_char_boundary(d.end));
        }
    }
}
