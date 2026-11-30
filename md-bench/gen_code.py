#!/usr/bin/env python3
"""生成含大量代码块的 Markdown 样例——语法高亮是 DOM 节点数按代码量线性放大的场景。"""
import random
import sys
from pathlib import Path

n_blocks = int(sys.argv[2]) if len(sys.argv) > 2 else 60
out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("md-bench/samples/code.md")

RUST = """use std::collections::HashMap;

/// 解析器配置
pub struct ParseOptions {{
    pub max_depth: usize,
    pub extensions: HashMap<String, bool>,
}}

impl ParseOptions {{
    pub fn new() -> Self {{
        Self {{ max_depth: 256, extensions: HashMap::new() }}
    }}

    pub fn with_depth(mut self, depth: usize) -> Self {{
        self.max_depth = depth;
        self
    }}
}}

/// 从源码构造抽象语法树
pub fn parse(source: &str, options: &ParseOptions) -> Result<Node, ParseError> {{
    if source.is_empty() {{
        return Err(ParseError::EmptyInput);
    }}
    let mut node = Node::new(NodeKind::Document);
    for line in source.lines() {{
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("//") {{
            continue;
        }}
        node.children.push(parse_line(trimmed, options)?);
    }}
    Ok(node)
}}"""

PYTHON = """import asyncio
from dataclasses import dataclass, field


@dataclass
class Task:
    name: str
    priority: int = 0
    children: list = field(default_factory=list)


async def run_all(tasks: list[Task], limit: int = 4) -> dict:
    \"\"\"并发执行任务，返回每个任务的结果与耗时。\"\"\"
    semaphore = asyncio.Semaphore(limit)

    async def guarded(task: Task) -> tuple[str, str]:
        async with semaphore:
            await asyncio.sleep(0.01 * task.priority)
            return task.name, "ok"

    results = await asyncio.gather(*(guarded(t) for t in tasks))
    return {name: status for name, status in results}"""

TS = """import { useMemo, useState, useCallback } from 'react'

interface PanelProps {
  title: string
  items: readonly string[]
  onSelect: (index: number) => void
}

export function Panel({ title, items, onSelect }: PanelProps) {
  const [query, setQuery] = useState('')
  const filtered = useMemo(
    () => items.filter((it) => it.includes(query)),
    [items, query],
  )
  const handle = useCallback(
    (event: React.MouseEvent<HTMLLIElement>) => {
      onSelect(items.indexOf(event.currentTarget.dataset.id!))
    },
    [items, onSelect],
  )
  return (
    <section className="panel">
      <h2>{title}</h2>
      <ul onClick={handle}>{filtered.map((i) => <li key={i}>{i}</li>)}</ul>
    </section>
  )
}"""

SNIPPETS = {"rust": RUST, "python": PYTHON, "typescript": TS}

parts = ["---", "title: 代码块样例", "---", "", "# 含大量代码块的文档", ""]
rng = random.Random(7)
for i in range(n_blocks):
    lang = rng.choice(list(SNIPPETS))
    parts += [
        f"## {i + 1}. {lang} 实现",
        "",
        f"下面是第 {i + 1} 节的 {lang} 代码，用于观察语法高亮产生的 DOM 节点规模。",
        "",
        f"```{lang}",
        SNIPPETS[lang],
        "```",
        "",
    ]

out.parent.mkdir(parents=True, exist_ok=True)
text = "\n".join(parts)
out.write_text(text, encoding="utf-8")
code_lines = sum(
    1
    for l in text.splitlines()
    if l and not l.strip().startswith("```") and not l.startswith("#")
)
print(f"{out}: {out.stat().st_size:,} bytes, {n_blocks} code blocks, ~{code_lines} code lines")
