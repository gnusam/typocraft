// 验证 comrak 的块级 sourcepos 能否干净切分整篇文档。
//
// 这是"分块 + 视口虚拟化"方案的地基：只有当顶层块能被行区间无歧义地切出来、
// 且单独解析能复现整篇解析的同一棵树时，才谈得上按块渲染、增量重解析。
//
// 查四件事：
//   1. 顶层块的 sourcepos 行区间是否平铺整篇文档（不重叠、覆盖所有非空行）。
//   2. 按行区间切块后单独解析，结构签名是否与整篇解析一致。
//   3. 哪些块类型会切坏（脚注定义、引用式链接、列表等）。
//   4. 块的行跨度分布——决定虚拟化粒度够不够细；以及单块重解析的成本。

use comrak::{parse_document, Arena, Options};
use comrak::nodes::Node;
use std::time::Instant;

fn opts() -> Options<'static> {
    let mut o = Options::default();
    o.extension.table = true;
    o.extension.strikethrough = true;
    o.extension.tasklist = true;
    o.extension.autolink = true;
    o.extension.footnotes = true;
    // 数学公式：$...$ / $$...$$ / ```math
    o.extension.math_dollars = true;
    o.extension.math_dollars_block = true;
    o.extension.math_code = true;
    o
}

/// 节点类型名，取 Debug 输出的第一个词（"Heading(NodeHeading {...}" -> "Heading"）。
fn kind_of(node: Node<'_>) -> String {
    format!("{:?}", node.data.borrow().value)
        .split('(')
        .next()
        .unwrap_or("?")
        .to_string()
}

/// 结构签名：节点类型的 Debug 串按文档顺序拼接。比较的是"同一棵树"，
/// 而不是 HTML 字节（HTML 包装层差异会伪装成内容差异）。
fn walk(node: Node<'_>, out: &mut String) {
    for c in node.children() {
        out.push_str(&format!("{:?}\u{1}", c.data.borrow().value));
        walk(c, out);
    }
}

fn sig(node: Node<'_>) -> String {
    let mut s = String::new();
    walk(node, &mut s);
    s
}

fn sig_of_root_children(root: Node<'_>) -> String {
    let mut s = String::new();
    for c in root.children() {
        walk(c, &mut s);
    }
    s
}

/// 首次分歧位置 + 两侧上下文，用来定位失配到底差在哪。
fn first_diff(a: &str, b: &str) -> Option<(usize, String, String)> {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let n = ab.len().min(bb.len());
    let mut i = 0;
    while i < n && ab[i] == bb[i] {
        i += 1;
    }
    if i == n && ab.len() == bb.len() {
        return None;
    }
    let lo = i.saturating_sub(40);
    Some((
        i,
        String::from_utf8_lossy(&ab[lo..(i + 80).min(ab.len())]).to_string(),
        String::from_utf8_lossy(&bb[lo..(i + 80).min(bb.len())]).to_string(),
    ))
}

/// 统计 HTML 里的元素个数——约等于一次性建 DOM 时的节点数。
fn count_elements(html: &str) -> usize {
    let b = html.as_bytes();
    let mut n = 0usize;
    let mut i = 0usize;
    while i < b.len() {
        if b[i] != b'<' {
            i += 1;
            continue;
        }
        match b.get(i + 1) {
            Some(b'!') | Some(b'?') => {
                i += 1; // 注释 / 声明
                continue;
            }
            Some(b'/') => {
                while i < b.len() && b[i] != b'>' {
                    i += 1;
                }
                i += 1;
                continue;
            }
            Some(c) if c.is_ascii_alphabetic() => {
                n += 1;
                while i < b.len() && b[i] != b'>' {
                    i += 1;
                }
                i += 1;
                continue;
            }
            _ => {
                i += 1;
            }
        }
    }
    n
}

/// 把 sourcepos 字段从签名里抹掉。
/// 分块解析的行号从 1 重新计数，而整篇解析用全局行号——这是"假失配"。
/// 只要 sourcepos 数值一致，行号偏移可以由调用方补偿（block_start - 1），
/// 所以比较结构时必须先排除它。
fn normalize_sig(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find("sourcepos") {
        out.push_str(&rest[..i]);
        let after = &rest[i + "sourcepos".len()..];
        // 形如 "sourcepos: 60:4-60:4" 或 "sourcepos: LineColumn { line: 60, column: 4 }"
        let end = after
            .find(|c: char| !c.is_ascii_digit() && c != ':' && c != '-' && c != ' ')
            .unwrap_or(after.len());
        let mut skipped = end;
        // 跳过 "LineColumn { line: 60, column: 4 }" 这种带字段名的形态
        if after[skipped..].starts_with("LineColumn") {
            if let Some(p) = after[skipped..].find('}') {
                skipped += p + 1;
            }
        }
        out.push_str("<POS>");
        rest = &after[skipped..];
    }
    out.push_str(rest);
    out
}

fn main() {
    let path = std::env::args().nth(1).expect("usage: blocksplit <file.md>");
    let text = std::fs::read_to_string(&path).expect("read file");
    let lines: Vec<&str> = text.split('\n').collect();
    let o = opts();

    // --dump <out.json>：输出整篇 HTML + 分块 HTML，供浏览器侧做虚拟化对比
    let dump = std::env::args().nth(2).and_then(|a| {
        if a == "--dump" {
            Some(std::env::args().nth(3).expect("--dump needs out path"))
        } else {
            None
        }
    });

    // ---- 整篇解析 ----
    let t = Instant::now();
    let arena = Arena::new();
    let root = parse_document(&arena, &text, &o);
    let full_ms = t.elapsed().as_secs_f64() * 1000.0;

    let mut blocks: Vec<(usize, usize, String, String)> = Vec::new();
    for c in root.children() {
        let sp = c.data.borrow().sourcepos;
        blocks.push((sp.start.line, sp.end.line, kind_of(c), sig(c)));
    }

    println!("# 块级切分验证 — {}", path);
    println!(
        "\n文档：{} 字节 / {} 行 / {} 个顶层块",
        text.len(),
        lines.len(),
        blocks.len()
    );
    println!("整篇解析：{:.2} ms", full_ms);

    // ---- 1. 行区间是否平铺 ----
    let mut covered = vec![false; lines.len() + 2];
    let mut overlaps = 0usize;
    let mut prev_end = 0usize;
    let mut overlap_blocks: Vec<usize> = Vec::new();
    for (i, (s, e, _, _)) in blocks.iter().enumerate() {
        if *s <= prev_end {
            overlaps += 1;
            overlap_blocks.push(i);
        }
        prev_end = *e;
        for i in *s..=*e {
            covered[i] = true;
        }
    }
    let uncovered: Vec<usize> = (1..=lines.len())
        .filter(|i| !covered[*i] && !lines[*i - 1].trim().is_empty())
        .collect();

    println!("\n## 1. 行区间平铺性");
    println!("  重叠的块：{}", overlaps);
    for i in overlap_blocks.iter().take(5) {
        let (s, e, k, _) = &blocks[*i];
        println!(
            "    块#{} L{}-L{} [{}]  源码: {:?}",
            i,
            s,
            e,
            k,
            lines[(*s - 1).min(lines.len() - 1)].chars().take(50).collect::<String>()
        );
    }
    println!(
        "  未被任何块覆盖的非空行：{}",
        if uncovered.is_empty() {
            "0 ✓".to_string()
        } else {
            format!("{} ✗", uncovered.len())
        }
    );
    if !uncovered.is_empty() {
        for i in uncovered.iter().take(5) {
            println!("    L{}: {:?}", i, lines[i - 1]);
        }
    }

    // ---- 2 & 3. 单独解析能否复现 ----
    let mut mismatch_by_kind: Vec<(String, usize)> = Vec::new();
    let mut mismatch_examples: Vec<(usize, usize, usize, String, String, String, String)> =
        Vec::new();
    let mut split_into_multi = 0usize;
    let mut cr_only = 0usize;
    let split_total = Instant::now();
    let mut per_block_us: Vec<f64> = Vec::with_capacity(blocks.len());

    for (i, (s, e, kind, full_sig)) in blocks.iter().enumerate() {
        let block_text = lines[*s - 1..*e].join("\n");
        let t2 = Instant::now();
        let a2 = Arena::new();
        let r2 = parse_document(&a2, &block_text, &o);
        per_block_us.push(t2.elapsed().as_secs_f64() * 1e6);
        let kids = r2.children().count();
        if kids != 1 {
            split_into_multi += 1;
        }
        let sig2 = normalize_sig(&sig_of_root_children(&r2));
        if sig2 != normalize_sig(full_sig) {
            // 再试一次归一化 CR 的版本：区分"只是换行符差异"和"真的语义不同"
            let norm = block_text.replace('\r', "");
            let a3 = Arena::new();
            let r3 = parse_document(&a3, &norm, &o);
            let sig3 = normalize_sig(&sig_of_root_children(&r3));
            if sig3 == normalize_sig(full_sig) {
                cr_only += 1;
                continue;
            }
            match mismatch_by_kind.iter_mut().find(|(k, _)| k == kind) {
                Some(entry) => entry.1 += 1,
                None => mismatch_by_kind.push((kind.clone(), 1)),
            }
            let fulln = normalize_sig(full_sig);
            let d = first_diff(&fulln, &sig3);
            let (ctx_a, ctx_b) = match d {
                Some((_, a, b)) => (a, b),
                None => (String::new(), String::new()),
            };
            mismatch_examples.push((
                i,
                *s,
                *e,
                kind.clone(),
                block_text.clone(),
                ctx_a,
                ctx_b,
            ));
        }
    }
    let split_total = split_total.elapsed();

    let mismatch_total: usize = mismatch_by_kind.iter().map(|(_, n)| n).sum();
    println!("\n## 2. 分块单独解析 vs 整篇解析（已排除 sourcepos 行号基准差异）");
    println!(
        "  结构签名一致：{} / {} 块",
        blocks.len() - mismatch_total - cr_only,
        blocks.len()
    );
    println!(
        "  仅换行符（CRLF vs LF）差异：{} 块  → 切块时统一换行即可消除",
        cr_only
    );
    println!("  切块后顶层节点数 ≠ 1 的块：{}", split_into_multi);
    if !mismatch_by_kind.is_empty() {
        println!("  语义不一致按类型分布：");
        for (k, n) in &mismatch_by_kind {
            println!("    {:<22} {}", k, n);
        }
    }

    // ---- 4. 跨度分布与重解析成本 ----
    let mut spans: Vec<(usize, usize, String)> = blocks
        .iter()
        .map(|(s, e, k, _)| (e - s + 1, *s, k.clone()))
        .collect();
    spans.sort_by(|a, b| b.0.cmp(&a.0));
    let over50 = spans.iter().filter(|(n, _, _)| *n > 50).count();
    let over200 = spans.iter().filter(|(n, _, _)| *n > 200).count();

    println!("\n## 3. 块跨度分布（虚拟化粒度）");
    println!("  最大跨度：{} 行", spans[0].0);
    println!("  > 50 行的块：{}", over50);
    println!("  > 200 行的块：{}", over200);
    println!("  最大的 5 个块：");
    for (n, s, k) in spans.iter().take(5) {
        let preview: String = lines[*s - 1].chars().take(40).collect();
        println!("    {:>5} 行  L{:<6} {:<18} {}", n, s, k, preview);
    }

    println!("\n## 4. 重解析成本");
    println!(
        "  全部块逐个解析合计：{:.2} ms（整篇一次 {:.2} ms）",
        split_total.as_secs_f64() * 1000.0,
        full_ms
    );
    per_block_us.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let med = per_block_us[per_block_us.len() / 2];
    let p95 = per_block_us[per_block_us.len() * 95 / 100];
    let max = per_block_us[per_block_us.len() - 1];
    println!("  单块解析耗时：中位 {med:.1} µs / P95 {p95:.1} µs / 最大 {max:.1} µs");
    println!("  → 编辑时重解析受影响的一个块，成本在几十微秒量级");

    // ---- 5. 渲染层规模：全量 DOM vs 视口虚拟化 ----
    let mut full_html = String::new();
    comrak::format_html(root, &o, &mut full_html).unwrap();
    let full_elems = count_elements(&full_html);

    let mut per_block_elems: Vec<usize> = Vec::with_capacity(blocks.len());
    let mut per_block_html: Vec<String> = Vec::with_capacity(blocks.len());
    for (s, e, _, _) in blocks.iter() {
        let bt = lines[*s - 1..*e].join("\n");
        let ab = Arena::new();
        let rb = parse_document(&ab, &bt, &o);
        let mut h = String::new();
        comrak::format_html(rb, &o, &mut h).unwrap();
        per_block_elems.push(count_elements(&h));
        per_block_html.push(h);
    }
    let sum_elems: usize = per_block_elems.iter().sum();
    let avg = sum_elems as f64 / per_block_elems.len() as f64;
    let max_block_elems = *per_block_elems.iter().max().unwrap();

    if let Some(out) = &dump {
        // 手工拼 JSON：只转义引号/反斜杠/控制字符，够用且不引依赖
        let esc = |s: &str| -> String {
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
        };
        let mut j = String::new();
        j.push_str(&format!(
            "{{\"full_html\":\"{}\",\"blocks\":[",
            esc(&full_html)
        ));
        for (i, h) in per_block_html.iter().enumerate() {
            if i > 0 {
                j.push(',');
            }
            let (s, e, _, _) = blocks[i];
            j.push_str(&format!(
                "{{\"s\":{},\"e\":{},\"html\":\"{}\"}}",
                s,
                e,
                esc(h)
            ));
        }
        j.push_str("]}");
        let jlen = j.len();
        std::fs::write(out, &j).expect("write dump");
        println!("\n已写出 dump: {} ({} 字节)", out, jlen);
    }

    println!("\n## 5. 渲染层规模");
    println!("  整篇 HTML：{} 字节", full_html.len());
    println!("  整篇 DOM 元素数（一次性建树）：{}", full_elems);
    println!("  分块渲染元素数合计：{}", sum_elems);
    println!("  平均每块元素数：{avg:.1}  最大块元素数：{max_block_elems}");
    println!(
        "  视口只渲染 20 块 → 约 {} 个元素（全量的 {:.2}%）",
        (avg * 20.0) as usize,
        avg * 20.0 / full_elems as f64 * 100.0
    );

    if !mismatch_examples.is_empty() {
        println!("\n## 6. 切坏样例（按类型各取第一个）");
        let mut seen: Vec<String> = Vec::new();
        for (i, s, e, k, txt, ctx_a, ctx_b) in mismatch_examples.iter() {
            if seen.iter().any(|x| x == k) {
                continue;
            }
            seen.push(k.clone());
            println!("  块#{} L{}-L{} [{}]", i, s, e, k);
            println!("    源码: {:?}", txt.chars().take(90).collect::<String>());
            println!("    整篇: …{}…", ctx_a.chars().take(130).collect::<String>());
            println!("    分块: …{}…", ctx_b.chars().take(130).collect::<String>());
        }
    }
}
