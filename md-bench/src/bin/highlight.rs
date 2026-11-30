// 实测语法高亮对 DOM 数量与渲染成本的影响。
//
// 语法高亮的输出是"每个 token 一个 span"，DOM 节点数会随代码量线性放大——
// 这是大文件里除 mermaid 之外的第二个 DOM 爆炸源。这个 bin 用 comrak 的
// syntect 适配器，对同一文档渲染三遍：
//
//   A) 不高亮                —— 基线
//   B) 高亮（CSS class 模式）—— 输出 <span class="...">，主题靠 CSS
//   C) 高亮（内联 style 模式）—— 输出 <span style="...">，主题色写死进 HTML
//
// 报出：HTML 体积、span 数、总元素数、高亮本身占用的 CPU 时间（差值法）。
// 同时 dump 三份 HTML 供浏览器侧测首次布局。

use comrak::adapters::SyntaxHighlighterAdapter;
use comrak::plugins::syntect::SyntectAdapter;
use comrak::{parse_document, Arena, Options};
use std::time::Instant;

fn opts() -> Options<'static> {
    let mut o = Options::default();
    o.extension.table = true;
    o.extension.strikethrough = true;
    o.extension.tasklist = true;
    o.extension.autolink = true;
    o.extension.footnotes = true;
    o.extension.math_dollars = true;
    o.extension.math_dollars_block = true;
    o.extension.math_code = true;
    o
}

/// 统计 HTML 里的元素个数——约等于建 DOM 时的节点数。
fn count_elements(html: &str) -> usize {
    let b = html.as_bytes();
    let (mut n, mut i) = (0usize, 0usize);
    while i < b.len() {
        if b[i] != b'<' {
            i += 1;
            continue;
        }
        match b.get(i + 1) {
            Some(b'!') | Some(b'?') => {
                i += 1;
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

fn render(text: &str, hl: Option<&dyn SyntaxHighlighterAdapter>) -> String {
    let arena = Arena::new();
    let o = opts();
    let mut plugins = comrak::options::Plugins::default();
    if let Some(h) = hl {
        plugins.render.codefence_syntax_highlighter = Some(h);
    }
    let root = parse_document(&arena, text, &o);
    let mut out = String::with_capacity(text.len() * 3);
    comrak::format_html_with_plugins(root, &o, &mut out, &plugins).unwrap();
    out
}

fn main() {
    let path = std::env::args().nth(1).expect("usage: highlight <file.md> [out.json]");
    let dump = std::env::args().nth(2);
    let text = std::fs::read_to_string(&path).expect("read file");

    let code_lines = text
        .lines()
        .filter(|l| {
            let t = l.trim_start();
            !t.starts_with("```") && !t.is_empty() && t != "---"
        })
        .count();
    let fences = text.matches("```").count() / 2;

    // 语法集/主题集的加载很慢（几百 ms 到数秒），不计入渲染耗时
    let t = Instant::now();
    let adapter_class = SyntectAdapter::new(None); // CSS class 模式
    let adapter_theme = SyntectAdapter::new(Some("base16-ocean.dark")); // 内联 style 模式
    let load_ms = t.elapsed().as_secs_f64() * 1000.0;

    // A) 不高亮
    let t = Instant::now();
    let plain = render(&text, None);
    let ms_plain = t.elapsed().as_secs_f64() * 1000.0;

    // B) class 模式高亮
    let t = Instant::now();
    let hl_class = render(&text, Some(&adapter_class));
    let ms_class = t.elapsed().as_secs_f64() * 1000.0;

    // C) 内联 style 模式高亮
    let t = Instant::now();
    let hl_theme = render(&text, Some(&adapter_theme));
    let ms_theme = t.elapsed().as_secs_f64() * 1000.0;

    let sp = |h: &str| h.matches("<span").count();
    let el = count_elements;

    println!("# 语法高亮实测 — {}", path);
    println!(
        "\n文档：{} 字节 / {} 行 / {} 个代码块 / ~{} 行代码",
        text.len(),
        text.lines().count(),
        fences,
        code_lines
    );
    println!("语法集+主题集加载（一次性，不计入渲染）：{:.0} ms", load_ms);

    println!("\n## 渲染耗时");
    println!("  A 不高亮           : {:>8.1} ms", ms_plain);
    println!("  B 高亮(class)     : {:>8.1} ms   (高亮净增 {:.1} ms)", ms_class, ms_class - ms_plain);
    println!("  C 高亮(内联 style): {:>8.1} ms   (高亮净增 {:.1} ms)", ms_theme, ms_theme - ms_plain);

    println!("\n## HTML 体积");
    println!("  A 不高亮           : {:>9} 字节", plain.len());
    println!("  B 高亮(class)     : {:>9} 字节  ({:.1}×)", hl_class.len(), hl_class.len() as f64 / plain.len() as f64);
    println!("  C 高亮(内联 style): {:>9} 字节  ({:.1}×)", hl_theme.len(), hl_theme.len() as f64 / plain.len() as f64);

    println!("\n## DOM 元素数（建树后的节点数）");
    println!("  A 不高亮           : {:>9}", el(&plain));
    println!("  B 高亮(class)     : {:>9}  ({:.1}×)", el(&hl_class), el(&hl_class) as f64 / el(&plain) as f64);
    println!("  C 高亮(内联 style): {:>9}  ({:.1}×)", el(&hl_theme), el(&hl_theme) as f64 / el(&plain) as f64);

    println!("\n## <span> 数（高亮 token 的直接体现）");
    println!("  A 不高亮           : {:>9}", sp(&plain));
    println!("  B 高亮(class)     : {:>9}", sp(&hl_class));
    println!("  C 高亮(内联 style): {:>9}", sp(&hl_theme));
    let code_bytes: usize = text
        .split("```")
        .skip(1)
        .step_by(2)
        .map(|c| c.len())
        .sum();
    println!(
        "  每行代码平均产生 span：{:.2}",
        sp(&hl_class) as f64 / code_lines.max(1) as f64
    );
    let _ = code_bytes;

    if let Some(out) = dump {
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
        let j = format!(
            "{{\"plain\":\"{}\",\"hl_class\":\"{}\",\"hl_theme\":\"{}\"}}",
            esc(&plain),
            esc(&hl_class),
            esc(&hl_theme)
        );
        std::fs::write(&out, &j).expect("write dump");
        println!("\n已写出 dump: {} ({} 字节)", out, j.len());
    }
}
