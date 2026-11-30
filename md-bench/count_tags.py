import io

a = io.open("md-bench/dump/comrak.html", encoding="utf-8").read()
b = io.open("md-bench/dump/pulldown.html", encoding="utf-8").read()

tags = ["h1", "h2", "h3", "h4", "h5", "table", "thead", "tbody", "tr",
        "ul", "ol", "blockquote", "pre", "p", "li", "input"]

print(f'{"tag":<12}{"comrak":>9}{"pulldown":>11}{"diff":>8}')
print("-" * 42)
for t in tags:
    ca, cb = a.count("<" + t), b.count("<" + t)
    print(f'{t:<12}{ca:>9}{cb:>11}{cb - ca:>8}')

print()
print("=== 源码中实际存在的表格分隔行数量 ===")
src = io.open("md-bench/samples/medium.md", encoding="utf-8").read()
pipe_rows = [ln for ln in src.splitlines() if ln.strip().startswith("|")]
sep_rows = [ln for ln in pipe_rows if set(ln.replace("|", "").replace(" ", "")) <= {"-"} and "-" in ln]
print(f"表格总行数 {len(pipe_rows)}，其中分隔行 {len(sep_rows)}")
print(f"预期表格数 ≈ {len(sep_rows)}")
print()
print("首个表格分隔行:")
print("  " + sep_rows[0] if sep_rows else "  (无)")
