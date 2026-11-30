#!/usr/bin/env python3
"""从中文样例派生同结构 ASCII 对照样例。

做法：把每个 CJK 码位替换成一个 ASCII 字母。这样字符数、行数、节点数、
块结构完全不变，唯一变化的是每行字节数（中文 3 字节/字 → ASCII 1 字节/字）。

用途：隔离 sourcepos_chars 的内存放大机理——comrak 为每条非 ASCII 行分配
Vec<usize>（容量 = 行字节数 + 1，每项 8 字节），ASCII 行则走 Ascii 变体不分配。
"""
import io
import sys
from pathlib import Path


def to_ascii(text: str) -> str:
    out = []
    for ch in text:
        if "一" <= ch <= "鿿":
            out.append("x")
        else:
            out.append(ch)
    return "".join(out)


def main() -> None:
    if len(sys.argv) < 3:
        print("usage: gen_ascii.py <src.md> <dst.md>", file=sys.stderr)
        sys.exit(1)

    src, dst = Path(sys.argv[1]), Path(sys.argv[2])
    text = io.open(src, encoding="utf-8").read()
    ascii_text = to_ascii(text)

    src_lines = text.splitlines()
    dst_lines = ascii_text.splitlines()
    assert len(src_lines) == len(dst_lines), "行数必须一致，否则结构不可比"

    dst.write_text(ascii_text, encoding="utf-8")
    cjk = sum(1 for ch in text if "一" <= ch <= "鿿")
    print(
        f"{dst.name}: {dst.stat().st_size:,} bytes, {len(ascii_text):,} chars, "
        f"{len(dst_lines):,} lines (源 {src.stat().st_size:,} bytes / {len(text):,} chars / {cjk:,} CJK)"
    )


if __name__ == "__main__":
    main()
