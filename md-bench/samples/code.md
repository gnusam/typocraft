---
title: 代码块样例
---

# 含大量代码块的文档

## 1. python 实现

下面是第 1 节的 python 代码，用于观察语法高亮产生的 DOM 节点规模。

```python
import asyncio
from dataclasses import dataclass, field


@dataclass
class Task:
    name: str
    priority: int = 0
    children: list = field(default_factory=list)


async def run_all(tasks: list[Task], limit: int = 4) -> dict:
    """并发执行任务，返回每个任务的结果与耗时。"""
    semaphore = asyncio.Semaphore(limit)

    async def guarded(task: Task) -> tuple[str, str]:
        async with semaphore:
            await asyncio.sleep(0.01 * task.priority)
            return task.name, "ok"

    results = await asyncio.gather(*(guarded(t) for t in tasks))
    return {name: status for name, status in results}
```

## 2. rust 实现

下面是第 2 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 3. python 实现

下面是第 3 节的 python 代码，用于观察语法高亮产生的 DOM 节点规模。

```python
import asyncio
from dataclasses import dataclass, field


@dataclass
class Task:
    name: str
    priority: int = 0
    children: list = field(default_factory=list)


async def run_all(tasks: list[Task], limit: int = 4) -> dict:
    """并发执行任务，返回每个任务的结果与耗时。"""
    semaphore = asyncio.Semaphore(limit)

    async def guarded(task: Task) -> tuple[str, str]:
        async with semaphore:
            await asyncio.sleep(0.01 * task.priority)
            return task.name, "ok"

    results = await asyncio.gather(*(guarded(t) for t in tasks))
    return {name: status for name, status in results}
```

## 4. typescript 实现

下面是第 4 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 5. rust 实现

下面是第 5 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 6. rust 实现

下面是第 6 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 7. typescript 实现

下面是第 7 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 8. rust 实现

下面是第 8 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 9. python 实现

下面是第 9 节的 python 代码，用于观察语法高亮产生的 DOM 节点规模。

```python
import asyncio
from dataclasses import dataclass, field


@dataclass
class Task:
    name: str
    priority: int = 0
    children: list = field(default_factory=list)


async def run_all(tasks: list[Task], limit: int = 4) -> dict:
    """并发执行任务，返回每个任务的结果与耗时。"""
    semaphore = asyncio.Semaphore(limit)

    async def guarded(task: Task) -> tuple[str, str]:
        async with semaphore:
            await asyncio.sleep(0.01 * task.priority)
            return task.name, "ok"

    results = await asyncio.gather(*(guarded(t) for t in tasks))
    return {name: status for name, status in results}
```

## 10. typescript 实现

下面是第 10 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 11. rust 实现

下面是第 11 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 12. typescript 实现

下面是第 12 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 13. rust 实现

下面是第 13 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 14. rust 实现

下面是第 14 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 15. rust 实现

下面是第 15 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 16. python 实现

下面是第 16 节的 python 代码，用于观察语法高亮产生的 DOM 节点规模。

```python
import asyncio
from dataclasses import dataclass, field


@dataclass
class Task:
    name: str
    priority: int = 0
    children: list = field(default_factory=list)


async def run_all(tasks: list[Task], limit: int = 4) -> dict:
    """并发执行任务，返回每个任务的结果与耗时。"""
    semaphore = asyncio.Semaphore(limit)

    async def guarded(task: Task) -> tuple[str, str]:
        async with semaphore:
            await asyncio.sleep(0.01 * task.priority)
            return task.name, "ok"

    results = await asyncio.gather(*(guarded(t) for t in tasks))
    return {name: status for name, status in results}
```

## 17. python 实现

下面是第 17 节的 python 代码，用于观察语法高亮产生的 DOM 节点规模。

```python
import asyncio
from dataclasses import dataclass, field


@dataclass
class Task:
    name: str
    priority: int = 0
    children: list = field(default_factory=list)


async def run_all(tasks: list[Task], limit: int = 4) -> dict:
    """并发执行任务，返回每个任务的结果与耗时。"""
    semaphore = asyncio.Semaphore(limit)

    async def guarded(task: Task) -> tuple[str, str]:
        async with semaphore:
            await asyncio.sleep(0.01 * task.priority)
            return task.name, "ok"

    results = await asyncio.gather(*(guarded(t) for t in tasks))
    return {name: status for name, status in results}
```

## 18. rust 实现

下面是第 18 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 19. rust 实现

下面是第 19 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 20. rust 实现

下面是第 20 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 21. typescript 实现

下面是第 21 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 22. python 实现

下面是第 22 节的 python 代码，用于观察语法高亮产生的 DOM 节点规模。

```python
import asyncio
from dataclasses import dataclass, field


@dataclass
class Task:
    name: str
    priority: int = 0
    children: list = field(default_factory=list)


async def run_all(tasks: list[Task], limit: int = 4) -> dict:
    """并发执行任务，返回每个任务的结果与耗时。"""
    semaphore = asyncio.Semaphore(limit)

    async def guarded(task: Task) -> tuple[str, str]:
        async with semaphore:
            await asyncio.sleep(0.01 * task.priority)
            return task.name, "ok"

    results = await asyncio.gather(*(guarded(t) for t in tasks))
    return {name: status for name, status in results}
```

## 23. rust 实现

下面是第 23 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 24. typescript 实现

下面是第 24 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 25. rust 实现

下面是第 25 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 26. rust 实现

下面是第 26 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 27. typescript 实现

下面是第 27 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 28. typescript 实现

下面是第 28 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 29. typescript 实现

下面是第 29 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 30. rust 实现

下面是第 30 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 31. typescript 实现

下面是第 31 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 32. typescript 实现

下面是第 32 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 33. python 实现

下面是第 33 节的 python 代码，用于观察语法高亮产生的 DOM 节点规模。

```python
import asyncio
from dataclasses import dataclass, field


@dataclass
class Task:
    name: str
    priority: int = 0
    children: list = field(default_factory=list)


async def run_all(tasks: list[Task], limit: int = 4) -> dict:
    """并发执行任务，返回每个任务的结果与耗时。"""
    semaphore = asyncio.Semaphore(limit)

    async def guarded(task: Task) -> tuple[str, str]:
        async with semaphore:
            await asyncio.sleep(0.01 * task.priority)
            return task.name, "ok"

    results = await asyncio.gather(*(guarded(t) for t in tasks))
    return {name: status for name, status in results}
```

## 34. rust 实现

下面是第 34 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 35. rust 实现

下面是第 35 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 36. rust 实现

下面是第 36 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 37. typescript 实现

下面是第 37 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 38. rust 实现

下面是第 38 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 39. python 实现

下面是第 39 节的 python 代码，用于观察语法高亮产生的 DOM 节点规模。

```python
import asyncio
from dataclasses import dataclass, field


@dataclass
class Task:
    name: str
    priority: int = 0
    children: list = field(default_factory=list)


async def run_all(tasks: list[Task], limit: int = 4) -> dict:
    """并发执行任务，返回每个任务的结果与耗时。"""
    semaphore = asyncio.Semaphore(limit)

    async def guarded(task: Task) -> tuple[str, str]:
        async with semaphore:
            await asyncio.sleep(0.01 * task.priority)
            return task.name, "ok"

    results = await asyncio.gather(*(guarded(t) for t in tasks))
    return {name: status for name, status in results}
```

## 40. python 实现

下面是第 40 节的 python 代码，用于观察语法高亮产生的 DOM 节点规模。

```python
import asyncio
from dataclasses import dataclass, field


@dataclass
class Task:
    name: str
    priority: int = 0
    children: list = field(default_factory=list)


async def run_all(tasks: list[Task], limit: int = 4) -> dict:
    """并发执行任务，返回每个任务的结果与耗时。"""
    semaphore = asyncio.Semaphore(limit)

    async def guarded(task: Task) -> tuple[str, str]:
        async with semaphore:
            await asyncio.sleep(0.01 * task.priority)
            return task.name, "ok"

    results = await asyncio.gather(*(guarded(t) for t in tasks))
    return {name: status for name, status in results}
```

## 41. rust 实现

下面是第 41 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 42. typescript 实现

下面是第 42 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 43. rust 实现

下面是第 43 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 44. typescript 实现

下面是第 44 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 45. python 实现

下面是第 45 节的 python 代码，用于观察语法高亮产生的 DOM 节点规模。

```python
import asyncio
from dataclasses import dataclass, field


@dataclass
class Task:
    name: str
    priority: int = 0
    children: list = field(default_factory=list)


async def run_all(tasks: list[Task], limit: int = 4) -> dict:
    """并发执行任务，返回每个任务的结果与耗时。"""
    semaphore = asyncio.Semaphore(limit)

    async def guarded(task: Task) -> tuple[str, str]:
        async with semaphore:
            await asyncio.sleep(0.01 * task.priority)
            return task.name, "ok"

    results = await asyncio.gather(*(guarded(t) for t in tasks))
    return {name: status for name, status in results}
```

## 46. typescript 实现

下面是第 46 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 47. typescript 实现

下面是第 47 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 48. rust 实现

下面是第 48 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 49. rust 实现

下面是第 49 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 50. typescript 实现

下面是第 50 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 51. typescript 实现

下面是第 51 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 52. typescript 实现

下面是第 52 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 53. rust 实现

下面是第 53 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 54. python 实现

下面是第 54 节的 python 代码，用于观察语法高亮产生的 DOM 节点规模。

```python
import asyncio
from dataclasses import dataclass, field


@dataclass
class Task:
    name: str
    priority: int = 0
    children: list = field(default_factory=list)


async def run_all(tasks: list[Task], limit: int = 4) -> dict:
    """并发执行任务，返回每个任务的结果与耗时。"""
    semaphore = asyncio.Semaphore(limit)

    async def guarded(task: Task) -> tuple[str, str]:
        async with semaphore:
            await asyncio.sleep(0.01 * task.priority)
            return task.name, "ok"

    results = await asyncio.gather(*(guarded(t) for t in tasks))
    return {name: status for name, status in results}
```

## 55. rust 实现

下面是第 55 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 56. typescript 实现

下面是第 56 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 57. typescript 实现

下面是第 57 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 58. rust 实现

下面是第 58 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```

## 59. typescript 实现

下面是第 59 节的 typescript 代码，用于观察语法高亮产生的 DOM 节点规模。

```typescript
import { useMemo, useState, useCallback } from 'react'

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
}
```

## 60. rust 实现

下面是第 60 节的 rust 代码，用于观察语法高亮产生的 DOM 节点规模。

```rust
use std::collections::HashMap;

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
}}
```
