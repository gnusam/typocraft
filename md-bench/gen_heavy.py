import sys
from pathlib import Path
n_formula = 120
n_mermaid = 20
out = Path(sys.argv[1])
parts = ["---","title: 公式与图表样例","---","","# 公式与图表重元素样例",""]
for i in range(n_formula):
    parts += [f"## {i+1}. 推导 {i}", "",
              f"行内公式 $E = mc^2$ 与 $\\frac{{a}}{{b}} \\sum_{{i=1}}^{{n}} x_i$ 混排。", "",
              "$$", f"\\int_{{{i}}}^{{\\infty}} e^{{-x^2}} \\, dx = \\frac{{\\sqrt{{\\pi}}}}{{2}}", "$$", ""]
for i in range(n_mermaid):
    parts += [f"## 图 {i+1}", "", "```mermaid",
              "graph TD", f"  A[{i}] --> B{chr(66+i%26)}", f"  B{chr(66+i%26)} --> C((C{i}))",
              "  C((C%d)) --> D[D]" % i, "```", ""]
out.parent.mkdir(parents=True, exist_ok=True)
t = "\n".join(parts)
out.write_text(t, encoding="utf-8")
print(f"{out}: {out.stat().st_size:,} bytes, {n_formula} formulas, {n_mermaid} mermaid")
