---
title: xx Markdown xxxxxx
author: xxxx
date: 2026-11-27
tags: [markdown, benchmark, xx]
---

# xx Markdown xxxxxx

xxxxxxxxxxxxxxx，xxxxxxxxxxxxxxx、xxxxxxxxxxx。xxxxxxxxxxxxxxx，xxxxxxxxxxxxxxx、xxxxxxxxxxx。

## 1. xxxxxxxxxxxx

xxxxxxxxxxxxxxx，xxxxxxxxxxxxxxx、xxxxxxxxxxx。xxxxxxxxxxxxxxxx，xxxxxxxxxx，xxxxxx。

xxxxxxxx**xxxxx**xxxxx，xxxxxxxxx。

xxxxxx [xxxx](https://example.com/docs/xxxxx)，
xxxxx [xx wiki](https://example.com/wiki/xx) xxxxx。

### xxxx

```swift
struct DocumentParser {
    private let options: Options
}

func parse(_ source: String) -> Document {
    let document = Document(parsing: source, options: options)
    return document
}
```

![xxxx](https://example.com/img/xxxx.png)

### 11. xxxxxxxxxxx

xxxxxxxxxxxxxxx，xxxxxxxxxxxxxxx、xxxxxxxxxxx。xxxxxxxxxxxxxxxxxxx，xxxxxxxxxxxxxxxx。xxxxxx，xxxxxxxxxxxxxxxxxx，xxxxxxxxxxxxx。xxxxxx，xxxxxxxxxxxxxxxxxx，xxxxxxxxxxxxx。

xxxxxxxx**xxxx**xxxxx，xxxxxxxxx。

xxxxxx [xxxx](https://example.com/docs/xxxx)，
xxxxx [xx wiki](https://example.com/wiki/xx) xxxxx。

### xxxx

- **xxx**：xxxxxxxxxxxxxxxx，xxxxxxxxxx，xxxxxx。
  - xxxx：xxxxxxxxxxxxxxx，xxxxxxxxxxxxxxx、xxxxxxxxxxx。
- **xxxxxx**：xxxxxxxxxxxxxxx，xxxxxxxxxxxxxxx、xxxxxxxxxxx。
  - xxxx：xxxxxxxxxxxxxxxx，xxxxxxxxxx，xxxxxx。
- **xxxx**：xxxxxxxx，xxxxxxxxx；xxxxxxxxxx，xxxxxxxxx。
  - xxxx：xxxxxxxxxxxxxxxxxxx，xxxxxxxxxxxxxxxx。
- **xxxx**：xxxxxxxxxxxxxxxxxxx，xxxxxxxxxxxxxxx。
  - xxxx：xxxxxxxxxxxxxxx，xxxxxxxxxxxxxxx、xxxxxxxxxxx。
- **xxxx**：xxxxxx，xxxxxxxxxxxxxxxx，xxxxxxxxxxxxxxxxxxx。
  - xxxx：xxxxxxxxxxxxxxx，xxxxxxxxxxxxxxx、xxxxxxxxxxx。

### xxxx

- [x] xxxxxx
- [ ] xxxxxx
- [x] xxxxxx

### xxxx

| xx | xx | xxx | xx |
| --- | --- | --- | --- |
| xxx | xxxxxxxxxxx | x | xxx |
| xxx | xxxxxxxxxxx | x | xxx |
| xxx | xxxx、xxxxxx | x | xxx |
| xxx | xxxxxxxxxxxx | x | xxx |
| xxx | xxxxxxxxxxx | x | xxx |

### xxxx

```typescript
interface ParseOptions {
  readonly extensions?: ReadonlySet<string>;
  readonly maxNestingDepth?: number;
}

export function parse(source: string, options?: ParseOptions): Document {
  return new Parser(options).parse(source);
}
```

![xxxx](https://example.com/img/xxxx.png)



## 2. xxxxxxxxxxx

xxxxxxxxxxxxxxxxxxx，xxxxxxxxxxxxxxxx。xxxxxxxxxxxxxxx，xxxxxxxxxxxxxxx、xxxxxxxxxxx。xxxxxxxx，xxxxxxxxx；xxxxxxxxxx，xxxxxxxxx。xxxxxxxxxxxxxxxx，xxxxxxxxxx，xxxxxx。

xxxxxxxx**xxxx**xxxxx，xxxxxxxxx。

xxxxxx [xxxx](https://example.com/docs/xxxx)，
xxxxx [xx wiki](https://example.com/wiki/xx) xxxxx。

### xxxx

- [x] xxxxxxxx
- [ ] xxxxxxxx
- [x] xxxxx
- [ ] xxxxxx

### xxxx

```rust
fn parse_document<'a>(arena: &'a Arena<AstNode>, text: &str) -> &'a AstNode<'a> {
    let mut options = Options::default();
    options.extension.tasklist = true;
    options.extension.strikethrough = true;
    options.extension.table = true;
    options.extension.footnotes = true;
    parse_document(arena, text, &options)
}
```

> xxxxxxxxxxxxxxx，xxxxxxxxxxxxxxx、xxxxxxxxxxx。
>
> xxxxxx，xxxxxxxxxxxxxxxxxx，xxxxxxxxxxxxx。

xxxxxxxxxxx[^note-2]。

[^note-2]: xxxxxxxxxxxxxxx，xxxxxxxxxxxxxxx、xxxxxxxxxxx。

