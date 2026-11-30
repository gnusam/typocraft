#!/usr/bin/env python3
"""生成用于解析基准的中文 Markdown 样例。

内容按真实中文技术文档的构成比例混合：标题层级、段落、无序/有序/任务列表、
表格、围栏代码块、引用块、链接、图片、行内强调、脚注、YAML front matter。
不追求"纯文本压力测试"，而是让解析器面对真实的 Markdown 结构分布。
"""
import sys
from pathlib import Path

SUBJECTS = [
    "增量解析", "光标定位", "内存占用", "渲染管线", "输入法兼容性", "撤销栈",
    "语法高亮", "目录大纲", "滚动同步", "图片懒加载", "表格对齐", "任务列表状态",
    "脚注引用", "链接补全", "自动保存", "主题切换", "全文搜索", "多文件会话",
    "双向滚动", "字符编码", "行号折叠", "分屏布局", "插件生命周期", "崩溃恢复",
]

VERBS = ["优化", "重构", "验证", "监控", "灰度发布", "回滚", "压测", "观测"]

CLAUSES = [
    "在真实场景下，解析延迟往往集中在少数几个超长文档上，而不是均匀分布在所有文件里。",
    "需要注意的是，编辑器内核的复杂度远超解析器本身，光标与抽象语法树的双向定位才是主要成本。",
    "如果只做只读渲染，事件流模型已经足够；但一旦要支持源码跳转，就必须保留位置信息。",
    "增量解析的收益取决于文档规模与变更频率，对小文档而言全量重解析反而更快。",
    "内存占用往往比吞吐量更值得关注，因为原生应用需要同时维持编辑器、预览与历史记录三份数据。",
    "中文输入法的候选窗定位是容易被低估的问题，它要求文本控件能够准确回报光标矩形。",
    "合理的做法是让解析在后台线程执行，主线程只负责提交差异，避免界面卡顿。",
    "任何方案都必须在正确性优先的前提下讨论，否则渲染差异会带来难以排查的问题。",
]

CODE_SNIPS = [
    ("rust", """fn parse_document<'a>(arena: &'a Arena<AstNode>, text: &str) -> &'a AstNode<'a> {
    let mut options = Options::default();
    options.extension.tasklist = true;
    options.extension.strikethrough = true;
    options.extension.table = true;
    options.extension.footnotes = true;
    parse_document(arena, text, &options)
}"""),
    ("swift", """struct DocumentParser {
    private let options: Options
}

func parse(_ source: String) -> Document {
    let document = Document(parsing: source, options: options)
    return document
}"""),
    ("python", """def parse_frontmatter(text: str) -> tuple[dict, str]:
    if not text.startswith("---"):
        return {}, text
    end = text.find("\\n---", 3)
    if end == -1:
        return {}, text
    return parse_yaml(text[3:end]), text[end + 4 :].lstrip("\\n")"""),
    ("typescript", """interface ParseOptions {
  readonly extensions?: ReadonlySet<string>;
  readonly maxNestingDepth?: number;
}

export function parse(source: string, options?: ParseOptions): Document {
  return new Parser(options).parse(source);
}"""),
]

TABLE_HEADERS = ["模块", "职责", "复杂度", "状态"]
TABLE_ROWS = [
    ("解析层", "把源码转换为抽象语法树", "中", "已完成"),
    ("渲染层", "把语法树映射为视图节点", "中", "进行中"),
    ("编辑层", "维护光标、选区与撤销栈", "高", "进行中"),
    ("同步层", "在源码与预览间做位置映射", "高", "待设计"),
    ("持久层", "保存文件与恢复会话状态", "低", "已完成"),
]


def paragraph(rng) -> str:
    parts = []
    for _ in range(rng.randint(2, 4)):
        parts.append(rng.choice(CLAUSES))
    return "".join(parts)


def section(rng, depth: int, index: int) -> str:
    out = []
    subject = rng.choice(SUBJECTS)
    verb = rng.choice(VERBS)
    out.append("#" * depth + f" {index}. {subject}{verb}方案与实现")
    out.append("")
    out.append(paragraph(rng))
    out.append("")

    if rng.random() < 0.55:
        out.append(f"该方案的核心在于**{subject}**的边界划分，而不是具体实现细节。")
        out.append("")
        out.append(f"配套的说明见 [官方文档](https://example.com/docs/{subject})，")
        out.append(f"相关讨论在 [内部 wiki](https://example.com/wiki/{verb}) 中持续进行。")
        out.append("")

    if rng.random() < 0.45:
        out.append("### 关键要点")
        out.append("")
        for _ in range(rng.randint(3, 5)):
            out.append(f"- **{rng.choice(SUBJECTS)}**：{rng.choice(CLAUSES)}")
            out.append(f"  - 补充说明：{rng.choice(CLAUSES)}")
        out.append("")

    if rng.random() < 0.35:
        out.append("### 任务清单")
        out.append("")
        for i in range(rng.randint(3, 5)):
            mark = "x" if i % 2 == 0 else " "
            out.append(f"- [{mark}] {rng.choice(VERBS)}{rng.choice(SUBJECTS)}")
        out.append("")

    if rng.random() < 0.40:
        out.append("### 性能对照")
        out.append("")
        out.append("| " + " | ".join(TABLE_HEADERS) + " |")
        out.append("| " + " | ".join(["---"] * len(TABLE_HEADERS)) + " |")
        for row in TABLE_ROWS:
            if rng.random() < 0.7:
                out.append("| " + " | ".join(row) + " |")
        out.append("")

    if rng.random() < 0.50:
        lang, code = rng.choice(CODE_SNIPS)
        out.append("### 核心实现")
        out.append("")
        out.append(f"```{lang}")
        out.append(code)
        out.append("```")
        out.append("")

    if rng.random() < 0.35:
        out.append("> " + rng.choice(CLAUSES))
        out.append(">")
        out.append("> " + rng.choice(CLAUSES))
        out.append("")

    if rng.random() < 0.30:
        out.append(f"![架构示意](https://example.com/img/{rng.choice(SUBJECTS)}.png)")
        out.append("")

    if rng.random() < 0.25:
        out.append(f"这部分的详细推导见脚注[^note-{index}]。")
        out.append("")
        out.append(f"[^note-{index}]: {rng.choice(CLAUSES)}")
        out.append("")

    if depth < 3 and rng.random() < 0.35:
        out.append(section(rng, depth + 1, index * 10 + rng.randint(1, 9)))
        out.append("")

    return "\n".join(out)


def build(target_bytes: int, seed: int) -> str:
    import random
    rng = random.Random(seed)

    parts = [
        "---",
        "title: 中文 Markdown 解析基准样例",
        "author: 基准测试",
        "date: 2026-11-27",
        "tags: [markdown, benchmark, 中文]",
        "---",
        "",
        "# 中文 Markdown 解析基准样例",
        "",
        paragraph(rng),
        "",
    ]

    index = 1
    while sum(len(p) for p in parts) < target_bytes:
        parts.append(section(rng, 2, index))
        parts.append("")
        index += 1

    return "\n".join(parts)


def main() -> None:
    if len(sys.argv) < 2:
        print("usage: gen_sample.py <out-dir> [seed]", file=sys.stderr)
        print("   writes small.md medium.md large.md", file=sys.stderr)
        sys.exit(1)

    out_dir = Path(sys.argv[1])
    seed = int(sys.argv[2]) if len(sys.argv) > 2 else 20261127
    out_dir.mkdir(parents=True, exist_ok=True)

    # 目标是字符数；UTF-8 下中文占 3 字节，所以字节数约为字符数的 2.2 倍左右。
    for name, chars in (("small", 3_000), ("medium", 30_000), ("large", 300_000)):
        text = build(chars, seed)
        path = out_dir / f"{name}.md"
        path.write_text(text, encoding="utf-8")
        b = path.stat().st_size
        print(f"{path.name}: {b:,} bytes, {len(text):,} chars")


if __name__ == "__main__":
    main()
