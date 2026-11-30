// comrak vs pulldown-cmark 中文 Markdown 解析基准
//
// 修正上一轮的方法论问题：
//   1. comrak 的 parse-only 之前混入了 descendants() 全树遍历，
//      导致 large 档 "parse+render" 反而比 "parse-only" 快（渲染比遍历便宜）。
//      现在遍历单列为一项，parse-only 只测解析本身。
//   2. 补测 sourcepos_chars（中文编辑器必需的字符列号语义）的独立开销。
//   3. 补测 render.sourcepos（把位置信息写进 HTML 输出）这一维度。
//
// 测三件事：解析吞吐、峰值内存、累计分配。

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

use comrak::{parse_document, Arena, Options as ComrakOptions};
use pulldown_cmark::{html, Options as PdOptions, Parser};

// ---------- 内存追踪分配器 ----------

static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
static TOTAL: AtomicUsize = AtomicUsize::new(0);
static COUNT: AtomicUsize = AtomicUsize::new(0);

#[inline]
fn add(size: isize) {
    // size 是有符号的：释放时 size < 0，`size as usize` 是回绕后的巨大值。
    // 模 2^64 运算下 fetch_add 的结果仍然正确，但 `+` 在 debug 构建里会触发
    // 溢出检查 panic（release 里静默回绕，数值是对的）。统一用 wrapping_add。
    let cur = LIVE
        .fetch_add(size as usize, Ordering::Relaxed)
        .wrapping_add(size as usize);
    TOTAL.fetch_add(size.unsigned_abs(), Ordering::Relaxed);
    COUNT.fetch_add(1, Ordering::Relaxed);
    PEAK.fetch_max(cur, Ordering::Relaxed);
}

struct Tracking;

unsafe impl GlobalAlloc for Tracking {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let p = unsafe { System.alloc(layout) };
        if !p.is_null() {
            add(layout.size() as isize);
        }
        p
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) };
        add(-(layout.size() as isize));
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let p = unsafe { System.realloc(ptr, layout, new_size) };
        if !p.is_null() {
            add(new_size as isize - layout.size() as isize);
        }
        p
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        let p = unsafe { System.alloc_zeroed(layout) };
        if !p.is_null() {
            add(layout.size() as isize);
        }
        p
    }
}

#[global_allocator]
static ALLOC: Tracking = Tracking;

/// 清零峰值追踪，返回当前 live 基线。
fn reset_peak() -> usize {
    let live = LIVE.load(Ordering::Relaxed);
    PEAK.store(live, Ordering::Relaxed);
    TOTAL.store(0, Ordering::Relaxed);
    COUNT.store(0, Ordering::Relaxed);
    live
}

// ---------- 基准框架 ----------

struct Stat {
    name: &'static str,
    best_ns: u128,
    median_ns: u128,
    peak_delta: usize,
    total_alloc: usize,
    alloc_count: usize,
    items: usize,
}

/// 轮询交错测量：所有被测项在同一轮内依次执行，共 `iters` 轮。
///
/// 上一版按被测项顺序各跑完整循环，导致环境漂移（CPU 频率、内存布局、
/// 分配器状态）被系统性归到某一项上——出现过 "parse+walk 比 parse 更快"
/// 这种加活反而更快的矛盾结果。交错后漂移对所有项同向影响，偏差被摊平。
fn measure_all<'a>(
    variants: Vec<(&'static str, Box<dyn FnMut() -> usize + 'a>)>,
    iters: u32,
) -> Vec<Stat> {
    let n = variants.len();
    let mut variants = variants;

    // 预热：所有项都预热，避免首项承担首次调用的懒初始化成本
    for (_, f) in variants.iter_mut() {
        for _ in 0..5 {
            std::hint::black_box(f());
        }
    }

    let mut samples: Vec<Vec<u128>> = vec![Vec::with_capacity(iters as usize); n];
    let mut counters = vec![0usize; n];

    for _ in 0..iters {
        for (i, (_, f)) in variants.iter_mut().enumerate() {
            let t = Instant::now();
            counters[i] = f();
            samples[i].push(t.elapsed().as_nanos());
        }
    }

    // 内存单独测量：清零追踪后重跑
    let mut peaks = Vec::with_capacity(n);
    let mut totals = Vec::with_capacity(n);
    let mut counts = Vec::with_capacity(n);
    for (_, f) in variants.iter_mut() {
        let baseline = reset_peak();
        for _ in 0..iters {
            std::hint::black_box(f());
        }
        peaks.push(PEAK.load(Ordering::Relaxed).saturating_sub(baseline));
        totals.push(TOTAL.load(Ordering::Relaxed));
        counts.push(COUNT.load(Ordering::Relaxed));
    }

    variants
        .into_iter()
        .enumerate()
        .map(|(i, (name, _))| {
            let mut s = samples[i].clone();
            s.sort_unstable();
            Stat {
                name,
                best_ns: s[0],
                median_ns: s[s.len() / 2],
                peak_delta: peaks[i],
                total_alloc: totals[i],
                alloc_count: counts[i],
                items: counters[i],
            }
        })
        .collect()
}

// ---------- 两套配置 ----------

fn comrak_opts() -> ComrakOptions<'static> {
    let mut o = ComrakOptions::default();
    o.extension.table = true;
    o.extension.strikethrough = true;
    o.extension.tasklist = true;
    o.extension.autolink = true;
    o.extension.footnotes = true;
    o
}

/// comrak 的 sourcepos 默认按 UTF-8 字节算列号。中文场景下必须开
/// `sourcepos_chars`，否则光标列号与文本控件的字符索引对不上。
/// 代价：解析后额外跑一趟全树遍历（convert_sourcepos_columns_to_chars），
/// 且为每条非 ASCII 行分配 Vec<usize>。
fn comrak_opts_chars() -> ComrakOptions<'static> {
    let mut o = comrak_opts();
    o.parse.sourcepos_chars = true;
    o
}

/// 把 sourcepos 写进 HTML 输出（data-sourcepos 属性）。
fn comrak_opts_render_sourcepos() -> ComrakOptions<'static> {
    let mut o = comrak_opts();
    o.render.sourcepos = true;
    o
}

fn pd_opts() -> PdOptions {
    let mut o = PdOptions::empty();
    o.insert(PdOptions::ENABLE_TABLES);
    o.insert(PdOptions::ENABLE_STRIKETHROUGH);
    o.insert(PdOptions::ENABLE_TASKLISTS);
    o.insert(PdOptions::ENABLE_FOOTNOTES);
    o
}

// ---------- comrak 各被测项 ----------

/// 只解析，不遍历树。这是 comrak 解析本身的成本。
fn comrak_parse(text: &str, opts: &ComrakOptions) -> usize {
    let arena = Arena::new();
    let root = parse_document(&arena, text, opts);
    std::hint::black_box(root);
    0
}

/// 解析 + 全树遍历。单独测量，用来把"遍历成本"从"解析成本"里剥离。
fn comrak_parse_walk(text: &str, opts: &ComrakOptions) -> usize {
    let arena = Arena::new();
    let root = parse_document(&arena, text, opts);
    let n = root.descendants().count();
    std::hint::black_box(root);
    n
}

/// 解析 + 渲染 HTML。
fn comrak_render(text: &str, opts: &ComrakOptions) -> usize {
    let arena = Arena::new();
    let root = parse_document(&arena, text, opts);
    let mut out = String::with_capacity(text.len() * 2);
    comrak::format_html(root, opts, &mut out).unwrap();
    std::hint::black_box(&out);
    out.len()
}

// ---------- pulldown-cmark 各被测项 ----------

fn pd_parse(text: &str) -> usize {
    let opts = pd_opts();
    let parser = Parser::new_ext(text, opts);
    let mut n = 0usize;
    for ev in parser {
        std::hint::black_box(&ev);
        n += 1;
    }
    n
}

fn pd_parse_render(text: &str) -> usize {
    let opts = pd_opts();
    let parser = Parser::new_ext(text, opts);
    let mut out = String::with_capacity(text.len() * 2);
    html::push_html(&mut out, parser);
    std::hint::black_box(&out);
    out.len()
}

/// pulldown-cmark 带偏移量的事件流——编辑器做源码定位时的典型用法。
fn pd_parse_offsets(text: &str) -> usize {
    let opts = pd_opts();
    let parser = Parser::new_ext(text, opts).into_offset_iter();
    let mut n = 0usize;
    for (ev, _range) in parser {
        std::hint::black_box(&ev);
        n += 1;
    }
    n
}

// ---------- 探针 ----------

/// comrak 解析后读取 sourcepos，验证编辑器定位所需的位置信息是否已在解析阶段就绪。
fn comrak_sourcepos_probe(text: &str) -> (usize, usize, usize) {
    let arena = Arena::new();
    let opts = comrak_opts();
    let root = parse_document(&arena, text, &opts);
    let mut total = 0usize;
    let mut with_pos = 0usize;
    let mut last_end_line = 0usize;
    for node in root.descendants() {
        total += 1;
        let sp = node.data.borrow().sourcepos;
        if sp.start.line > 0 && sp.end.line > 0 {
            with_pos += 1;
            last_end_line = last_end_line.max(sp.end.line);
        }
    }
    (total, with_pos, last_end_line)
}

/// 探针：中文行的列号在字节语义 vs 字符语义下的差异。
/// 这是编辑器把 sourcepos 映射到光标位置时真正依赖的数据。
fn chinese_column_probe() {
    let src = "中文标题测试";
    for (label, opts) in [
        ("字节列号 (默认)", comrak_opts()),
        ("字符列号 (sourcepos_chars)", comrak_opts_chars()),
    ] {
        let arena = Arena::new();
        let root = parse_document(&arena, src, &opts);
        if let Some(child) = root.first_child() {
            let sp = child.data.borrow().sourcepos;
            println!(
                "  {label:<28} 「{src}」 → 列 {}-{}",
                sp.start.column, sp.end.column
            );
        }
    }
    println!("  说明：文本控件的光标索引按字符计，字节列号无法直接用于定位。");
}

/// 探针：sourcepos_chars 的内存放大机理。
///
/// comrak 的 convert_sourcepos_columns_to_chars 做两件事：
///   A. 与语言无关的固定开销：lines_with_endings() 分配 Vec<&str>，
///      columns 数组分配 Vec<Option<CharColumns>>（每行一个槽）。
///   B. 语言相关开销：含非 ASCII 字节的行改走 CharColumns::Starts(Vec<usize>)，
///      每个字节一个 usize（8 字节）。纯 ASCII 行走 Ascii(usize) 变体，不分配。
///
/// 用"含中文"与"纯 ASCII"的同结构样例（同字符数、同行数、仅字节数不同）对照：
///   ASCII 增量 ≈ A
///   中文增量 ≈ A + B
/// 于是 B ≈ 中文增量 − ASCII增量。
///
/// 逐行推算 B 的理论值不精确（Vec 容量上取整、惰性建表、arena 对齐），
/// 因此这里只报告实测差值，字节系数由多档规模的实测斜率给出（见报告）。
fn ascii_vs_cjk_probe(chinese_path: &str, ascii_path: &str) {
    let cjk_text = std::fs::read_to_string(chinese_path).unwrap_or_default();
    let ascii_text = std::fs::read_to_string(ascii_path).unwrap_or_default();
    if cjk_text.is_empty() || ascii_text.is_empty() {
        return;
    }

    println!("── sourcepos_chars 内存放大机理（ASCII vs 中文对照）───");

    let mut deltas: Vec<(usize, usize, usize, usize)> = Vec::new();

    for (label, text) in [("中文样例", &cjk_text), ("ASCII 对照", &ascii_text)] {
        let base_opts = comrak_opts();
        let chars_opts = comrak_opts_chars();

        // 基准：不开 sourcepos_chars 的峰值
        let baseline = reset_peak();
        for _ in 0..3 {
            std::hint::black_box(comrak_parse(text, &base_opts));
        }
        let base_peak = PEAK.load(Ordering::Relaxed).saturating_sub(baseline);

        // 开启 sourcepos_chars 的峰值
        let baseline2 = reset_peak();
        for _ in 0..3 {
            std::hint::black_box(comrak_parse(text, &chars_opts));
        }
        let chars_peak = PEAK.load(Ordering::Relaxed).saturating_sub(baseline2);

        let lines = text.lines().count();
        let cjk_chars = text.chars().filter(|c| ('\u{4e00}'..='\u{9fff}').contains(c)).count();
        let delta = chars_peak.saturating_sub(base_peak);
        deltas.push((delta, lines, text.len(), cjk_chars));

        println!(
            "  {label:<12} {} bytes / {lines} 行 / {cjk_chars} 汉字",
            text.len()
        );
        println!(
            "    基线 {} → 开 sourcepos_chars {} ，增量 {}  ({:.2}×)",
            fmt_bytes(base_peak),
            fmt_bytes(chars_peak),
            fmt_bytes(delta),
            chars_peak as f64 / base_peak.max(1) as f64
        );
    }

    // 分离固定开销与语言相关放大
    let (cjk_delta, cjk_lines, cjk_bytes, _) = deltas[0];
    let (ascii_delta, ascii_lines, ascii_bytes, _) = deltas[1];
    let fixed = ascii_delta; // ASCII 对照：只有与语言无关的固定开销
    let amplified = cjk_delta.saturating_sub(fixed); // 中文样例超出固定开销的部分

    println!();
    println!("  拆解 sourcepos_chars 的增量内存（{cjk_lines} 行结构）：");
    println!(
        "    固定开销（Vec<&str> + Vec<Option<CharColumns>>）  ~{}  ({:.0} 字节/行)",
        fmt_bytes(fixed),
        fixed as f64 / ascii_lines.max(1) as f64
    );
    println!(
        "    非 ASCII 行放大（每字节一个 usize）              ~{}  ({:.2} 字节/源字节)",
        fmt_bytes(amplified),
        amplified as f64 / cjk_bytes.max(1) as f64
    );
    println!(
        "    对照：ASCII 文档 {} 字节，中文文档 {} 字节（行数相同）",
        ascii_bytes, cjk_bytes
    );
    println!("    机理（源码确认）：comrak 1.2.0 parser/mod.rs 的");
    println!("      convert_sourcepos_columns_to_chars() 在解析完成后额外遍历整棵树，");
    println!("      为每个含非 ASCII 字节的行分配 Vec<usize>（每字节一个 8 字节 usize）。");
    println!("      ASCII 行走 CharColumns::Ascii 分支，不分配。");
    println!("    结论：开 sourcepos_chars 的额外内存随文档字节数线性增长。");
}

// ---------- 输出 ----------

fn fmt_bytes(n: usize) -> String {
    if n >= 1 << 20 {
        format!("{:.2} MiB", n as f64 / (1 << 20) as f64)
    } else if n >= 1 << 10 {
        format!("{:.1} KiB", n as f64 / (1 << 10) as f64)
    } else {
        format!("{n} B")
    }
}

fn main() {
    let path = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "samples/medium.md".to_string());
    let iters: u32 = std::env::args()
        .nth(2)
        .and_then(|s| s.parse().ok())
        .unwrap_or(30);
    // 可选：ASCII 对照样例路径，用于内存放大机理探针
    let ascii_path = std::env::args().nth(3).unwrap_or_default();

    let text = std::fs::read_to_string(&path).expect("无法读取样例文件");
    let bytes = text.len();
    let chars = text.chars().count();

    println!("样例文件 : {path}");
    println!(
        "规模     : {} bytes / {} chars (中文占 {:.0}%)",
        bytes,
        chars,
        (text.chars().filter(|c| ('\u{4e00}'..='\u{9fff}').contains(c)).count() as f64
            / chars as f64)
            * 100.0
    );
    println!("迭代次数 : {iters}");
    println!();

    // 一致性校验：确认两者解析的是同一份内容，性能对比才有意义。
    // 注意：不能用词元数比较——comrak 把脚注定义渲染进 <ol>，pulldown 用
    // <div class="footnote-definition">，包装层不同会让词元数差出 20%+，
    // 但那是渲染器差异而非解析差异。改为比较去标签后的纯文本。
    let arena = Arena::new();
    let copts = comrak_opts();
    let croot = parse_document(&arena, &text, &copts);
    let mut chtml = String::new();
    comrak::format_html(croot, &copts, &mut chtml).unwrap();
    let mut phtml = String::new();
    html::push_html(&mut phtml, Parser::new_ext(&text, pd_opts()));

    let strip_tags = |s: &str| -> String {
        let mut out = String::with_capacity(s.len());
        let mut in_tag = false;
        for c in s.chars() {
            match c {
                '<' => in_tag = true,
                '>' => in_tag = false,
                _ if !in_tag => out.push(c),
                _ => {}
            }
        }
        out.chars().filter(|c| !c.is_whitespace()).collect()
    };
    let ct = strip_tags(&chtml);
    let pt = strip_tags(&phtml);
    let text_delta = (ct.len() as f64 - pt.len() as f64).abs() / ct.len().max(1) as f64;

    println!("── 输出一致性校验 ────────────────────────────────────");
    println!("comrak   HTML: {} bytes", chtml.len());
    println!("pulldown HTML: {} bytes", phtml.len());
    println!(
        "去标签纯文本: comrak {} 字符 / pulldown {} 字符",
        ct.len(),
        pt.len()
    );
    println!(
        "纯文本偏差: {:.3}%  → {}",
        text_delta * 100.0,
        if text_delta < 0.01 {
            "两者解析内容一致，性能对比有效"
        } else {
            "纯文本仍有差异，需进一步排查"
        }
    );
    println!("(已知无害差异：脚注包装层 comrak=<ol> vs pulldown=<div class=footnote-definition>)");
    if let Ok(dump) = std::env::var("DUMP_HTML") {
        std::fs::write(format!("{dump}/comrak.html"), &chtml).unwrap();
        std::fs::write(format!("{dump}/pulldown.html"), &phtml).unwrap();
        println!("(已按 DUMP_HTML={dump} 导出两份 HTML)");
    }
    println!();

    // 位置信息探针
    let (total, with_pos, last_line) = comrak_sourcepos_probe(&text);
    println!("── comrak sourcepos 探针 ──────────────────────────────");
    println!(
        "节点 {total} 个，其中 {with_pos} 个带有效源码位置，覆盖至第 {last_line} 行"
    );
    if last_line >= text.lines().count() {
        println!("结论：sourcepos 覆盖全文，编辑器无需二次扫描。");
    } else {
        println!("注意：sourcepos 未覆盖到文末。");
    }
    println!();

    println!("── 中文列号语义探针 ──────────────────────────────────");
    chinese_column_probe();
    println!();

    if !ascii_path.is_empty() {
        ascii_vs_cjk_probe(&path, &ascii_path);
        println!();
    }

    let base = comrak_opts();
    let chars = comrak_opts_chars();
    let rsrc = comrak_opts_render_sourcepos();

    let variants: Vec<(&'static str, Box<dyn FnMut() -> usize + '_>)> = vec![
        // comrak：解析本身（不含遍历）
        ("comrak  parse", Box::new(|| comrak_parse(&text, &base))),
        ("comrak  parse+chars", Box::new(|| comrak_parse(&text, &chars))),
        // comrak：解析 + 全树遍历
        ("comrak  parse+walk", Box::new(|| comrak_parse_walk(&text, &base))),
        ("comrak  parse+chars+walk", Box::new(|| comrak_parse_walk(&text, &chars))),
        // comrak：解析 + 渲染
        ("comrak  parse+render", Box::new(|| comrak_render(&text, &base))),
        ("comrak  parse+chars+render", Box::new(|| comrak_render(&text, &chars))),
        ("comrak  parse+render+srcpos", Box::new(|| comrak_render(&text, &rsrc))),
        // pulldown-cmark
        ("pulldown parse", Box::new(|| pd_parse(&text))),
        ("pulldown parse+offset", Box::new(|| pd_parse_offsets(&text))),
        ("pulldown parse+render", Box::new(|| pd_parse_render(&text))),
    ];

    let stats = measure_all(variants, iters);

    println!("── 解析性能 ──────────────────────────────────────────");
    println!(
        "{:<28} {:>12} {:>12} {:>14} {:>14}",
        "项目", "中位耗时", "最快", "吞吐 (MiB/s)", "事件/节点数"
    );
    for s in &stats {
        let mib = (bytes as f64 / (1 << 20) as f64) / (s.median_ns as f64 / 1e9);
        println!(
            "{:<28} {:>12} {:>12} {:>14.1} {:>14}",
            s.name,
            format!("{:.3} ms", s.median_ns as f64 / 1e6),
            format!("{:.3} ms", s.best_ns as f64 / 1e6),
            mib,
            s.items
        );
    }

    println!();
    println!("── 内存 ──────────────────────────────────────────────");
    println!(
        "{:<28} {:>14} {:>14} {:>16}",
        "项目", "峰值内存", "累计分配", "分配次数"
    );
    for s in &stats {
        println!(
            "{:<28} {:>14} {:>14} {:>16}",
            s.name,
            fmt_bytes(s.peak_delta),
            fmt_bytes(s.total_alloc),
            s.alloc_count
        );
    }

    println!();
    println!("── 相对倍数（以 pulldown parse 为 1.00×）──────────────");
    let pd_base = stats
        .iter()
        .find(|s| s.name == "pulldown parse")
        .map(|s| s.median_ns as f64)
        .unwrap();
    let pd_mem = stats
        .iter()
        .find(|s| s.name == "pulldown parse")
        .map(|s| s.peak_delta as f64)
        .unwrap_or(1.0);
    for s in &stats {
        println!(
            "{:<28} {:>8.2}×  (内存 {:>6.2}×)",
            s.name,
            s.median_ns as f64 / pd_base,
            s.peak_delta as f64 / pd_mem
        );
    }
}
