#!/usr/bin/env python3
"""生成语法高亮的浏览器基准页：测首次布局（DOM 节点数对布局成本的影响）。

输入：highlight.exe 的 dump（hl.json / hl_long.json）。
用法: python gen_bench_hl.py <hl.json> <hl_long.json> <out.html>
"""
import io
import json
import sys
from pathlib import Path

web = Path(__file__).resolve().parent
hl = json.loads(io.open(web / "hl.json", encoding="utf-8").read())
hl_long = json.loads(io.open(web / "hl_long.json", encoding="utf-8").read())
payload = json.dumps({"a": hl, "b": hl_long}, ensure_ascii=False).replace("</", "<\\/")

html = """<!DOCTYPE html>
<html><head><meta charset="utf-8">
<style>
  body { margin:0; font:16px/1.6 "Microsoft YaHei","Noto Sans CJK SC",sans-serif; color:#222; }
  #host { max-width:820px; margin:0 auto; padding:20px; }
  pre { background:#f6f8fa; padding:12px; overflow:auto; border-radius:6px; }
  .tok-keyword { color:#a626a4; } .tok-string { color:#50a14f; }
  .tok-comment { color:#a0a1a7; font-style:italic; } .tok-number { color:#986801; }
  .tok-function { color:#4078f2; } .tok-type { color:#c18401; }
</style></head>
<body><div id="host"></div>
<script id="payload" type="application/json">__PAYLOAD__</script>
<script>
const D = JSON.parse(document.getElementById('payload').textContent);
const host = document.getElementById('host');
const sleep = ms => new Promise(r=>setTimeout(r,ms));

function mount(html){
  host.innerHTML = '';
  const t0 = performance.now();
  host.innerHTML = html;
  const t1 = performance.now();
  const h = host.offsetHeight;          // 强制同步布局
  const t2 = performance.now();
  return { innerHTML_ms:+(t1-t0).toFixed(2), layout_ms:+(t2-t1).toFixed(2),
           elements: host.querySelectorAll('*').length, spans: host.querySelectorAll('span').length,
           docHeight: h };
}

// 把整篇 HTML 拆成顶层块（块级虚拟化的最小单位）
function splitBlocks(html){
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  return Array.from(tmp.children).map(el => el.outerHTML);
}

// 简易虚拟滚动：按估算高度挂载可见块
let EST = 120, OVER = 6, mounted = new Map(), spacer = null, blocks = [];
function vupdate(){
  if (!spacer) return;
  const st = window.scrollY, vh = window.innerHeight;
  const start = Math.max(0, Math.floor(st/EST) - OVER);
  const end   = Math.min(blocks.length-1, Math.ceil((st+vh)/EST) + OVER);
  for (const [i, el] of Array.from(mounted.entries()))
    if (i < start || i > end) { el.remove(); mounted.delete(i); }
  for (let i = start; i <= end; i++){
    if (!mounted.has(i)){
      const d = document.createElement('div');
      d.style.position = 'absolute'; d.style.top = (i*EST)+'px';
      d.innerHTML = blocks[i];
      spacer.appendChild(d); mounted.set(i, d);
    }
  }
}
function mountVirtual(blockArr, estH){
  EST = estH || 120; blocks = blockArr; mounted = new Map();
  host.innerHTML = '';
  spacer = document.createElement('div');
  spacer.style.position = 'relative';
  spacer.style.height = (blocks.length*EST)+'px';
  host.appendChild(spacer);
  const t0 = performance.now();
  vupdate();
  const t1 = performance.now();
  const h = host.offsetHeight;
  const t2 = performance.now();
  return { innerHTML_ms:+(t1-t0).toFixed(2), layout_ms:+(t2-t1).toFixed(2),
           elements: host.querySelectorAll('*').length, spans: host.querySelectorAll('span').length,
           mounted: mounted.size, docHeight:h };
}

window.runAll = async function(){
  const out = {};

  // ===== 场景 1：60 个代码块文档 =====
  out.s1_plain  = mount(D.a.plain);
  out.s1_class  = mount(D.a.hl_class);
  out.s1_theme  = mount(D.a.hl_theme);

  // 虚拟化：把高亮版按顶层块切开，只挂视口内
  const blkClass = splitBlocks(D.a.hl_class);
  window.scrollTo(0,0);
  out.s1_virtual = mountVirtual(blkClass, 120);
  // 滚到代码块密集的中段
  window.scrollTo(0, 6000); await sleep(250);
  out.s1_virtual_mid = mountVirtual(blkClass, 120);
  out.s1_virtual_mid.mounted = mounted.size;
  out.s1_virtual_mid.elements = host.querySelectorAll('*').length;
  out.s1_virtual_mid.spans = host.querySelectorAll('span').length;

  // ===== 场景 2：单个 500 行代码块（虚拟化盲区）=====
  window.scrollTo(0,0);
  out.s2_plain = mount(D.b.plain);
  out.s2_class = mount(D.b.hl_class);
  const blkLong = splitBlocks(D.b.hl_class);
  out.s2_virtual = mountVirtual(blkLong, 120);
  // 滚到那个超长代码块
  window.scrollTo(0, 0); await sleep(150);
  window.scrollTo(0, 200); await sleep(250);
  vupdate();
  out.s2_virtual_at_block = { mounted: mounted.size,
    elements: host.querySelectorAll('*').length,
    spans: host.querySelectorAll('span').length };
  window.scrollTo(0,0);
  return out;
};
</script></body></html>
"""

html = html.replace("__PAYLOAD__", payload)
out = Path(sys.argv[3]) if len(sys.argv) > 3 else web / "bench_hl.html"
out.write_text(html, encoding="utf-8")
print(f"{out}: {out.stat().st_size:,} bytes")
