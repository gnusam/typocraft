#!/usr/bin/env python3
"""生成含大量图片的 Markdown 样例——Typora 类编辑器大文件卡顿的常见诱因。

纯文字文档的滚动在现代浏览器上不卡（已实测），真正的重元素是图片：
每张图都要解码、占位、并参与重绘。这里用内联 SVG data URI，
自带 width/height（避免布局后才知尺寸导致的 CLS）。
"""
import base64
import io
import sys
from pathlib import Path

N_IMAGES = int(sys.argv[2]) if len(sys.argv) > 2 else 200
out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("md-bench/samples/with_images.md")


def svg(w: int, h: int, i: int) -> str:
    body = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}">'
        f'<rect width="{w}" height="{h}" fill="#dfe6ef"/>'
        f'<text x="{w//2}" y="{h//2}" font-size="18" fill="#5a6b7d" '
        f'text-anchor="middle">img {i}</text></svg>'
    )
    return "data:image/svg+xml;base64," + base64.b64encode(body.encode()).decode()


parts = ["---", "title: 含图片样例", "---", "", "# 含图片的大文档", ""]

for i in range(N_IMAGES):
    parts += [
        f"## {i + 1}. 架构示意图",
        "",
        f"![架构示意 {i}]({svg(640, 360, i)})",
        "",
        "该图展示了模块之间的调用关系。上面的架构图是本节的核心内容，"
        "其余文字用于填充上下文，制造真实的段落密度。",
        "",
        f"- 视图层：负责把抽象语法树映射为视图节点",
        f"- 编辑层：维护光标、选区与撤销栈",
        f"- 同步层：在源码与预览间做位置映射",
        "",
    ]

out.parent.mkdir(parents=True, exist_ok=True)
text = "\n".join(parts)
out.write_text(text, encoding="utf-8")
print(f"{out}: {out.stat().st_size:,} bytes, {N_IMAGES} images, {text.count(chr(10))+1:,} lines")
