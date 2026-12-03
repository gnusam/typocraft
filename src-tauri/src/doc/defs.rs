//! 文档级定义：脚注定义 + 引用式链接定义。
//!
//! 这两种定义都是**文档级**语义：引用在文档前面，定义在文档后面。
//! 按块切分渲染时 comrak 看不到别的块里的定义，引用会退化成字面文本
//! （md-bench 实测：开 footnotes 时 231/3344 块的单块解析与整篇解析不一致）。
//!
//! 做法（架构文档 3.4 节）：渲染某块时，把用到的定义**拼在块后面**一起解析。
//! 拼在**后面** → 块的行号列号不变 → `data-src`（块内 UTF-16）**一个偏移都不用改**。
//!
//! **只拼这块真的用到的定义**：整篇文档可能几百个定义，全拼上会让每一块的
//! 解析都变慢（2.6 MB 样本实测 464 个定义 → 按键→上屏 +2.9 ms）。
//!
//! 脚注编号：comrak 的编号是"引用在**整篇**里的出现顺序"，单块解析拿不到全局顺序
//! → 自己按整篇扫一遍算出全局编号，再改写渲染出来的 HTML 里的数字。

use std::collections::{HashMap, HashSet};

use super::model::Document;

/// 一个脚注定义（`[^label]: 内容`）。
#[derive(Clone, Debug)]
pub struct FootnoteDef {
    /// 标签（原文大小写）。
    pub label: String,
    /// 文档级编号（1 起，按**引用第一次出现**的顺序）。
    pub ix: u32,
    /// 定义在源文档中的字节区间 `[start, end)`。
    pub start: usize,
    pub end: usize,
}

/// 一个引用式链接定义（`[label]: url`）。
#[derive(Clone, Debug)]
pub struct RefDef {
    /// 标签（原文大小写）。
    pub label: String,
    /// 定义的字节区间 `[start, end)`（内容逐字取自原文，Model B）。
    pub start: usize,
    pub end: usize,
}

/// 文档级定义表。
#[derive(Clone, Debug, Default)]
pub struct DocDefs {
    pub footnotes: Vec<FootnoteDef>,
    pub refs: Vec<RefDef>,
    /// 小写标签 → `footnotes` 下标（同名取第一个，跟 comrak 一致）。
    fn_index: HashMap<String, usize>,
    /// 小写标签 → `refs` 下标。
    ref_index: HashMap<String, usize>,
}

/// 一块源码里用到的文档级定义标签（都转成小写）。
#[derive(Clone, Debug, Default)]
pub struct UsedDefs {
    /// 脚注标签（`[^x]` 里的 x）。
    pub footnotes: Vec<String>,
    /// 引用式链接标签（`[x]` 里的 x）。
    pub refs: Vec<String>,
}

/// 解析一行的开头：`[^label]:` 或 `[label]:`。
///
/// 返回 `(标签, 是不是脚注, 冒号后面的内容)`——都借用输入。
pub(crate) fn parse_def_line(body: &str) -> Option<(&str, bool, &str)> {
    let rest = body.strip_prefix('[')?;
    let is_footnote = rest.starts_with('^');
    let rest = if is_footnote { &rest[1..] } else { rest };
    let end = rest.find(']')?;
    let label = &rest[..end];
    let after = rest[end + 1..].strip_prefix(':')?;
    Some((label, is_footnote, after))
}

/// 一行上的定义（`[label]: url` / `[^label]: 内容`）。
#[derive(Clone, Debug)]
pub struct DefLine<'a> {
    /// 标签（原文大小写）。
    pub label: &'a str,
    /// 是不是脚注定义（`[^label]:`）。
    pub is_footnote: bool,
    /// 字节区间 `[start, end)`（不含行尾换行；脚注定义含它的续行）。
    pub start: usize,
    pub end: usize,
    /// 冒号后面的内容（同一行）。
    pub after: &'a str,
}

/// 标签合不合法（对齐 comrak 的 `link_label` / 脚注标签规则）。
///
/// 非空、不含未转义的方括号、不含空白、长度不超过 999。
fn label_ok(label: &str) -> bool {
    let l = label.trim();
    !l.is_empty()
        && !l.contains('[')
        && !l.contains(['\t', '\r', '\n'])
        && l.len() <= 999
}

/// 这一行是不是 comrak 意义上的「链接引用定义」？
///
/// 口径对齐 comrak 1.1.0（CommonMark 0.30）：
/// `[标签]: 目标` —— 目标是一串**不含空白**的字符（或 `<…>`），
/// 目标之后只能跟空白 + 可选的标题（`"…"` / `'…'` / `(…)`），然后行结束。
///
/// **判错的后果很重**：认成定义 → 它既在段落里、又单独成块 → **块区间重叠**
/// → `blocks_around` 挑错块 → 窗口重索引把索引写坏 → 编辑直接崩
/// （CI 上真炸过：`attempt to subtract with overflow`）。
fn is_link_ref_def(label: &str, after: &str) -> bool {
    if !label_ok(label) {
        return false;
    }
    let rest = after.trim_start_matches([' ', '\t']);
    // 目标：`<…>` 或一串不含空白的字符（括号要配平，反斜杠转义下一个字符）
    let (dest, tail) = if let Some(r) = rest.strip_prefix('<') {
        match r.find('>') {
            Some(i) if !r[..i].contains('<') => (&r[..i], &r[i + 1..]),
            _ => return false,
        }
    } else {
        let b = rest.as_bytes();
        let mut i = 0usize;
        let mut depth = 0i32;
        while i < b.len() {
            match b[i] {
                b' ' | b'\t' => break,
                b'\\' if i + 1 < b.len() => i += 1,
                b'(' => depth += 1,
                b')' => {
                    if depth == 0 {
                        break;
                    }
                    depth -= 1;
                }
                _ => {}
            }
            i += 1;
        }
        (&rest[..i], &rest[i..])
    };
    if dest.is_empty() {
        return false;
    }
    // 目标之后：空白 + 可选标题，然后行结束
    let tail = tail.trim_start_matches([' ', '\t']);
    if tail.is_empty() {
        return true;
    }
    let close = match tail.as_bytes()[0] {
        b'"' => b'"',
        b'\'' => b'\'',
        b'(' => b')',
        _ => return false,
    };
    match tail[1..].find(close as char) {
        Some(i) => tail[i + 2..].trim().is_empty(),
        None => false,
    }
}

/// 扫出文档里所有**定义行**。
///
/// **只认块起始处的定义行**：段落中间的 `[x]: url` 是段落的**续行**
/// （CommonMark：链接引用定义不能打断段落）——认成定义会让它既在段落里、
/// 又单独成块 → **块区间重叠** → 编辑偏移就废了。
///
/// 脚注定义的内容延续到空行为止 → 那些续行不是块起始，也不算定义。
pub fn scan_def_lines(text: &str) -> Vec<DefLine<'_>> {
    let mut out = Vec::new();
    let mut at_block_start = true;
    let mut byte = 0usize;
    let mut lines = text.split_inclusive('\n').peekable();

    while let Some(line) = lines.next() {
        let body = line.trim_start();
        let indent = line.len() - body.len();
        let content = body.trim_end_matches(['\r', '\n']);
        let is_blank = content.trim().is_empty();

        if !is_blank && at_block_start && indent <= 3 {
            if let Some((label, is_footnote, after)) = parse_def_line(content) {
                // 脚注定义：标签合法就行。
                // 引用式链接定义：**必须和 comrak 口径一致**——
                // `[x]:` 后面空着、目标里有空白、目标后还有别的东西 → 都不是定义，
                // 是段落。认错了 → 它既在段落里、又单独成块 → 块区间重叠 → 编辑崩。
                let ok = if is_footnote {
                    label_ok(label)
                } else {
                    is_link_ref_def(label, after)
                };
                if ok {
                    let start = byte + indent;
                    let mut end = start + content.len();
                    byte += line.len();
                    if is_footnote {
                        // 脚注定义的内容延续到空行为止，但**下一个脚注定义会结束它**
                        // （comrak 的实测行为：相邻两行写两个脚注定义，comrak 认成
                        //  两个独立定义——写成续行的话第二个脚注就没了定义，
                        //  它的引用会退化成字面文本）。
                        //
                        // **只有脚注定义能打断段落**（CommonMark：脚注定义可以打断
                        // 段落，但链接引用定义不行）→ 所以链接定义行是脚注内容的
                        // **懒续行**，属于脚注，不单独成块。
                        //
                        // 判错的后果：脚注块只覆盖首行 → 脚注内容成了「空洞」→
                        // 窗口左端落进空洞 → 单独解析那段会多出一个段落
                        // → 块索引跟整篇重建对不上（CI 上真炸过）。
                        let mut stopped_at_def = false;
                        while let Some(next) = lines.peek() {
                            let nb = next.trim_start();
                            if nb.trim().is_empty() {
                                break;
                            }
                            let nindent = next.len() - nb.len();
                            if nindent <= 3 {
                                let line_body = nb.trim_end_matches(['\r', '\n']);
                                if let Some((label, true, _)) = parse_def_line(line_body) {
                                    if !label.is_empty() {
                                        stopped_at_def = true;
                                        break;
                                    }
                                }
                            }
                            end += next.len();
                            byte += next.len();
                            lines.next();
                        }
                        // 续行不是块起始（下一个空行之后才是）；但新脚注定义**是**块起始。
                        at_block_start = stopped_at_def;
                    } else {
                        // 链接引用定义结束了一个块 → 下一行是新的块。
                        at_block_start = true;
                    }
                    out.push(DefLine {
                        label: &label,
                        is_footnote,
                        start,
                        end,
                        after,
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

/// 扫出一段源码里用到的定义标签。
///
/// **保守取全**：所有 `[...]` 的内容都算上（多算几个无害——多拼一个定义只是慢一点），
/// 少算一个 → 那个链接就解析不出来（引用会退化成字面文本）。
///
/// 折叠式 `[文字][]` 的标签就是"文字" → 靠"所有 `[...]` 都算"这条规则天然覆盖。
pub fn used_labels(src: &str) -> UsedDefs {
    let mut out = UsedDefs::default();
    let b = src.as_bytes();
    let mut i = 0usize;
    while i < b.len() {
        if b[i] != b'[' {
            i += 1;
            continue;
        }
        let Some(close) = b[i + 1..].iter().position(|&c| c == b']') else {
            break;
        };
        let inner = &src[i + 1..i + 1 + close];
        if let Some(name) = inner.strip_prefix('^') {
            if !name.is_empty() {
                out.footnotes.push(name.to_lowercase());
            }
        } else if !inner.is_empty() {
            out.refs.push(inner.to_lowercase());
        }
        i = i + 1 + close + 1;
    }
    out
}

impl DocDefs {
    /// 扫一遍文档，收集两种定义，并算出脚注的**全局编号**。
    ///
    /// 编号规则跟 comrak 对齐：按**引用第一次出现**的顺序，只算有定义的标签
    /// （没有定义的引用会退化成字面文本，不参与编号）。
    pub fn scan(text: &str) -> DocDefs {
        let mut defs = DocDefs::default();
        // 定义行用**同一个扫描器**（块索引也用它 → 两边永远一致）。
        let found = scan_def_lines(text);

        // 脚注引用顺序：整篇扫一遍，跳过定义行自己的 `[^label]:`
        // （comrak 也是这么算的：定义行不算引用）。
        let def_starts: HashSet<usize> = found
            .iter()
            .filter(|d| d.is_footnote)
            .map(|d| d.start)
            .collect();
        let mut order: Vec<String> = Vec::new();
        let mut i = 0usize;
        while let Some(p) = text[i..].find("[^") {
            let at = i + p;
            let rest = &text[at + 2..];
            let Some(end) = rest.find(']') else { break };
            if !def_starts.contains(&at) {
                order.push(rest[..end].to_string());
            }
            i = at + 2 + end + 1;
        }

        for d in &found {
            let key = d.label.to_lowercase();
            if d.is_footnote {
                if !defs.fn_index.contains_key(&key) {
                    defs.fn_index.insert(key, defs.footnotes.len());
                    defs.footnotes.push(FootnoteDef {
                        label: d.label.to_string(),
                        ix: 0,
                        start: d.start,
                        end: d.end,
                    });
                }
            } else if !defs.ref_index.contains_key(&key) {
                defs.ref_index.insert(key, defs.refs.len());
                defs.refs.push(RefDef {
                    label: d.label.to_string(),
                    start: d.start,
                    end: d.end,
                });
            }
        }

        defs.assign_ix(&order);
        defs
    }

    /// 按引用出现顺序给脚注定义编号。
    fn assign_ix(&mut self, order: &[String]) {
        let defined: HashSet<String> = self
            .footnotes
            .iter()
            .map(|f| f.label.to_lowercase())
            .collect();
        let mut ix: HashMap<String, u32> = HashMap::new();
        let mut next = 0u32;
        for label in order {
            let key = label.to_lowercase();
            if !defined.contains(&key) || ix.contains_key(&key) {
                continue;
            }
            next += 1;
            ix.insert(key, next);
        }
        for f in &mut self.footnotes {
            f.ix = ix.get(&f.label.to_lowercase()).copied().unwrap_or(0);
        }
    }

    /// 按标签（小写）找脚注定义。
    pub fn footnote(&self, label: &str) -> Option<&FootnoteDef> {
        let i = *self.fn_index.get(&label.to_lowercase())?;
        self.footnotes.get(i)
    }

    /// 起点在某个字节偏移处的脚注定义（= 某块自己的定义）。
    pub fn footnote_at(&self, start: usize) -> Option<&FootnoteDef> {
        self.footnotes.iter().find(|d| d.start == start)
    }

    /// 渲染某块时拼在**后面**的定义原文。
    ///
    /// - 引用式链接定义：逐字取自原文（Model B）。
    /// - 脚注定义：只需要**标签**（内容用不着——`<li>` 的内容由定义块自己渲染）。
    /// - 脚注定义块自己：补一个**自引用**，否则 comrak 会把"没被引用的定义"丢掉
    ///   （自引用由 `self_ref` 单独拼，因为它不属于"这块引用到的标签"）。
    pub fn suffix(&self, doc: &Document, block_start: usize, used: &UsedDefs) -> String {
        let text = doc.text();
        let mut out = String::new();
        for label in &used.refs {
            let Some(&i) = self.ref_index.get(label) else {
                continue;
            };
            let d = &self.refs[i];
            out.push_str(&text[d.start..d.end]);
            out.push('\n');
        }
        for label in &used.footnotes {
            let Some(&i) = self.fn_index.get(label) else {
                continue;
            };
            let d = &self.footnotes[i];
            // 自己那一行不用重复拼（拼了 comrak 也会去重，但没必要）。
            if d.start == block_start {
                continue;
            }
            out.push_str(&format!("[^{}]: x\n", d.label));
        }
        out
    }

    /// 脚注定义块的自引用（让 comrak 别把这个定义丢掉）。
    pub fn self_ref(&self, block_start: usize) -> Option<String> {
        self.footnotes
            .iter()
            .find(|d| d.start == block_start)
            .map(|d| format!("[^{}]", d.label))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 整篇重扫一次要多久——这个数字决定"增量定义索引"值不值得做。
    ///
    /// release 实测跑在 CI 的 build job 里（`cargo test --release`，Linux）：
    /// 数字打在 CI 日志里；这里的断言只防"慢得离谱"。
    #[test]
    fn 整篇重扫耗时() {
        // 两个形状：真实样本的密度（2.4 MB / 约 900 个定义）和密 100 倍的极端情况。
        // filler 是一行行正常长度的正文（真实样本平均 55 字节/行），不是一整条长行。
        let line = "段落内容，测试用。\n";
        for (name, gap) in [("真实密度", 5_000usize), ("密 100 倍", 50)] {
            let filler = line.repeat(gap / line.len() + 1);
            let mut text = String::new();
            let mut i = 0usize;
            while text.len() < 2_400_000 {
                text.push_str(line);
                text.push_str(&format!(
                    "[a{i}]: http://example.com/x\n\n[^b{i}]: 脚注\n\n"
                ));
                text.push_str(&filler);
                i += 1;
            }
            let t = std::time::Instant::now();
            let defs = DocDefs::scan(&text);
            let ms = t.elapsed().as_secs_f64() * 1000.0;
            eprintln!(
                "整篇重扫（{name}）：{} 字节 {ms:.2} ms（{} 个定义）",
                text.len(),
                defs.refs.len() + defs.footnotes.len()
            );
            assert!(ms < 2000.0, "重扫慢得离谱：{ms:.2} ms");
        }
    }

    #[test]
    fn 扫出两种定义() {
        let text = "正文见 [文档][doc] 与脚注[^n]。\n\n[doc]: https://example.com\n\n[^n]: 脚注内容\n";
        let defs = DocDefs::scan(text);
        assert_eq!(defs.refs.len(), 1, "应扫出一个引用式链接定义");
        assert_eq!(defs.footnotes.len(), 1, "应扫出一个脚注定义");
        assert_eq!(defs.footnotes[0].label, "n");
        assert_eq!(defs.refs[0].label, "doc");
        // 定义的内容逐字取自原文
        let doc = Document::new(text);
        assert_eq!(
            &doc.text()[defs.refs[0].start..defs.refs[0].end],
            "[doc]: https://example.com"
        );
    }

    #[test]
    fn 脚注编号按引用第一次出现的顺序() {
        // [^b] 先出现 → b 是 1 号，哪怕 [^b] 的定义写在后面
        let text = "甲[^b] 乙[^a]\n\n[^a]: A\n\n[^b]: B\n";
        let defs = DocDefs::scan(text);
        assert_eq!(defs.footnote("b").unwrap().ix, 1);
        assert_eq!(defs.footnote("a").unwrap().ix, 2);
    }

    #[test]
    fn 没有定义的引用不参与编号() {
        let text = "甲[^x] 乙[^n]\n\n[^n]: N\n";
        let defs = DocDefs::scan(text);
        // [^x] 没有定义 → comrak 当字面文本 → 不占编号
        assert_eq!(defs.footnote("n").unwrap().ix, 1);
    }

    #[test]
    fn URL不在同一行的定义不收() {
        // 保守：残缺的定义拼进块里会被 comrak 当段落渲染出来 → 宁可解析不出来
        let text = "正文 [文档][doc]\n\n[doc]:\n  https://example.com\n";
        let defs = DocDefs::scan(text);
        assert_eq!(defs.refs.len(), 0, "URL 换行的定义不该收");
    }

    /// comrak 不认的定义行，我们也不能认。
    ///
    /// 认成定义 → 它既在段落里、又单独成块 → **块区间重叠**
    /// → `blocks_around` 挑错块 → 窗口重索引把索引写坏 → 编辑崩。
    #[test]
    fn 目标里有空白的行不是定义() {
        // comrak：链接目标不能含空白 → 这一行是段落，不是定义。
        let text = "   [c]: http://example.[g]: http://xom/c\n";
        let defs = DocDefs::scan(text);
        assert_eq!(defs.refs.len(), 0, "目标里有空白 → 不是定义");
    }

    #[test]
    fn 目标后有别的东西不是定义() {
        let text = "[a]: http://example.com junk\n";
        let defs = DocDefs::scan(text);
        assert_eq!(defs.refs.len(), 0, "目标后有杂物 → 不是定义");
    }

    #[test]
    fn 带标题的定义仍然算定义() {
        let text = "[a]: http://example.com \"标题\"\n";
        let defs = DocDefs::scan(text);
        assert_eq!(defs.refs.len(), 1, "带标题的定义要认");
    }

    #[test]
    fn 缩进四格以上的行不是定义() {
        let text = "正文\n\n    [doc]: https://example.com\n";
        let defs = DocDefs::scan(text);
        assert_eq!(defs.refs.len(), 0, "缩进代码块里的行不算定义");
    }

    /// 脚注定义后面的**链接定义**是脚注内容的懒续行，不单独成定义。
    ///
    /// CommonMark：链接引用定义**不能打断段落** → 它是脚注段落的续行；
    /// 只有脚注定义能打断段落。
    ///
    /// 判错的后果：脚注块只覆盖首行 → 脚注内容成了「空洞」→ 窗口左端落进空洞
    /// → 单独解析那一段会多出一个段落 → 块索引跟整篇重建对不上（CI 上真炸过）。
    #[test]
    fn 脚注后面的链接定义是脚注的续行() {
        let text = "[^f]: 脚注内容\n[a]: http://x\n续行\n\n正文\n";
        let defs = DocDefs::scan(text);
        assert_eq!(defs.footnotes.len(), 1, "脚注定义要认");
        assert_eq!(defs.refs.len(), 0, "链接定义在脚注段落里 → 不是定义");
        // 脚注定义的范围要盖住它的续行（否则内容成空洞）
        let f = &defs.footnotes[0];
        assert_eq!(
            f.end - f.start,
            "[^f]: 脚注内容\n[a]: http://x\n续行".len(),
            "脚注块没盖住续行"
        );
    }

    /// **相邻的两个脚注定义**是两个独立定义（脚注定义能打断段落）。
    #[test]
    fn 相邻两个脚注定义是两个定义() {
        let text = "[^a]: 甲\n[^b]: 乙\n";
        let defs = DocDefs::scan(text);
        assert_eq!(defs.footnotes.len(), 2);
        assert_eq!(defs.footnotes[0].label, "a");
        assert_eq!(defs.footnotes[1].label, "b");
    }

    /// **性能关键**：后缀里只拼这块真的用到的定义。
    #[test]
    fn 后缀只拼用到的定义() {
        let text = "见[^a]\n\n[^a]: A\n\n[^b]: B\n";
        let doc = Document::new(text);
        let defs = DocDefs::scan(text);
        // 只引用了 [^a]
        let used = used_labels("见[^a]");
        let suffix = defs.suffix(&doc, 0, &used);
        assert!(suffix.contains("[^a]"), "该拼的没拼：{}", suffix);
        assert!(!suffix.contains("[^b]"), "不该拼的拼了：{}", suffix);
        // 引用式链接同理
        let used2 = used_labels("看 [文档][doc]");
        let suffix2 = defs.suffix(&doc, 0, &used2);
        assert!(suffix2.is_empty(), "没引用就不该拼：{}", suffix2);
    }

    #[test]
    fn 用到的标签识别() {
        let used = used_labels("甲[^Note-1] 乙[文字][Doc] 丙[折叠][]");
        assert_eq!(used.footnotes, vec!["note-1".to_string()]);
        // "[文字][Doc]" → 文字与 Doc 都算；"[折叠][]" → 折叠
        assert!(used.refs.contains(&"doc".to_string()));
        assert!(used.refs.contains(&"折叠".to_string()));
    }
}
