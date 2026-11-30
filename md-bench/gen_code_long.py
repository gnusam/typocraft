import sys
from pathlib import Path
n = int(sys.argv[2]) if len(sys.argv) > 2 else 500
out = Path(sys.argv[1])
body = []
for i in range(n):
    body.append(f"    let value_{i} = compute_{i % 7}(input, offset + {i})?;  // 第 {i} 行")
code = "fn process(input: &str, offset: usize) -> Result<Vec<u32>, Error> {\n" + "\n".join(body) + "\n    Ok(vec![])\n}"
parts = ["---","title: 超长代码块","---","","# 单个超长代码块",""]
parts += ["```rust", code, "```", ""]
for i in range(30):
    parts += [f"## 章节 {i+1}", "", f"这是第 {i+1} 节的正文内容，用于填充上下文。" , ""]
out.parent.mkdir(parents=True, exist_ok=True)
t = "\n".join(parts)
out.write_text(t, encoding="utf-8")
print(f"{out}: {out.stat().st_size:,} bytes, 单个代码块 {n} 行")
