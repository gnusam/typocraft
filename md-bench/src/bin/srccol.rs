// 验证 comrak 的 sourcepos 列号语义：默认列号能否直接换算成源码字节偏移。
//
// 这决定了"所见即所得"的行内光标映射要不要开 sourcepos_chars：
//   - 若列号是 UTF-8 字节列 → 字节偏移 = 行首字节 + (column - 1)，不需要额外开销；
//   - 若列号是字符列 → 需要额外维护"行内字符→字节"的映射表。

use comrak::{parse_document, Arena, Options};

fn main() {
    let text = "中文标题 **粗体** 测试\n第二行 `代码` 尾部\n\n- 列表项 **加粗**\n";
    let mut o = Options::default();
    o.extension.strikethrough = true;

    // 每行起始字节偏移
    let mut line_start = Vec::new();
    let mut off = 0usize;
    for l in text.split_inclusive('\n') {
        line_start.push(off);
        off += l.len();
    }
    if line_start.last() != Some(&text.len()) {
        line_start.push(text.len());
    }

    for (label, opts) in [("默认（字节列）", {
        let mut x = o.clone();
        x
    }), ("sourcepos_chars（字符列）", {
        let mut x = o.clone();
        x.parse.sourcepos_chars = true;
        x
    })] {
        println!("===== {} =====", label);
        let arena = Arena::new();
        let root = parse_document(&arena, text, &opts);
        for node in root.descendants() {
            let d = node.data.borrow();
            let sp = d.sourcepos;
            if sp.start.line == 0 || sp.end.line == 0 {
                continue;
            }
            let kind = format!("{:?}", d.value)
                .split('(')
                .next()
                .unwrap_or("?")
                .to_string();
            // 直接把列号当字节偏移用
            let s = line_start[sp.start.line - 1] + sp.start.column - 1;
            // end.column 是"最后一个字符最后一个字节"的 1-based 位置，
            // 所以切片终点要 +1 才是 exclusive 边界
            let e = line_start[sp.end.line - 1] + sp.end.column;
            let (s, e) = (s.min(text.len()), e.min(text.len()));
            let slice = match text.get(s..e) {
                Some(x) => x,
                None => "<切在多字节字符内部>",
            };
            println!(
                "  {:<16} L{}:{}–L{}:{} → 字节 {}..{} → {:?}",
                kind,
                sp.start.line,
                sp.start.column,
                sp.end.line,
                sp.end.column,
                s,
                e,
                slice
            );
        }
        println!();
    }

    println!("原文：");
    for (i, l) in text.split('\n').enumerate() {
        println!("  L{}: {:?}", i + 1, l);
    }
}
