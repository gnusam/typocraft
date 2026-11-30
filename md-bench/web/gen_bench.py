#!/usr/bin/env python3
"""生成浏览器侧基准页面：对比"全量 DOM"与"块级虚拟化"的挂载与滚动性能。

数据来自 blocksplit --dump（含整篇 HTML 与分块 HTML）。
用法: python gen_bench.py [blocks.json] [bench.html]
"""
import io
import json
import sys
from pathlib import Path

web = Path(__file__).resolve().parent
src = Path(sys.argv[1]) if len(sys.argv) > 1 else web / "blocks.json"
dst = Path(sys.argv[2]) if len(sys.argv) > 2 else web / "bench.html"
heavy = len(sys.argv) > 3 and sys.argv[3] == "heavy"
data = json.loads(io.open(src, encoding="utf-8").read())

# 内嵌进 <script type="application/json">，避免 file:// 下 fetch 被 CORS 拦
payload = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")

HEAD_EXTRA = ""
BODY_EXTRA = ""
if heavy:
    HEAD_EXTRA = """
<link rel="stylesheet" href="vendor/node_modules/katex/dist/katex.min.css">
<script src="vendor/node_modules/katex/dist/katex.min.js"></script>
<script src="vendor/node_modules/mermaid/dist/mermaid.min.js"></script>
"""
    BODY_EXTRA = """
// 渲染 KaTeX 公式与 Mermaid 图，测量真实成本
window.renderHeavy = async function(scope){
  const mathEls = scope.querySelectorAll('[data-math-style]');
  const t0 = performance.now();
  for (const el of mathEls){
    try {
      el.innerHTML = katex.renderToString(el.textContent, {
        displayMode: el.dataset.mathStyle === 'display', throwOnError: false });
    } catch(e) {}
  }
  const t1 = performance.now();

  const codes = Array.from(scope.querySelectorAll('pre code.language-mermaid'));
  const each = [];
  for (let i=0;i<codes.length;i++){
    const src = codes[i].textContent;
    const ts = performance.now();
    try {
      const r = await mermaid.render('mm'+i+'_'+Math.random().toString(36).slice(2), src);
      codes[i].closest('pre').innerHTML = r.svg;
    } catch(e) {}
    each.push(+(performance.now()-ts).toFixed(1));
  }
  const t2 = performance.now();
  return { formulas: mathEls.length, katex_total_ms:+(t1-t0).toFixed(1),
           katex_each_ms:+( (t1-t0)/Math.max(1,mathEls.length) ).toFixed(2),
           mermaids: codes.length, mermaid_total_ms:+(t2-t1).toFixed(1),
           mermaid_each_ms: each };
};
"""

html = """<!DOCTYPE html>
<html><head><meta charset="utf-8">
__HEAD_EXTRA__
<style>
  body { margin:0; font:16px/1.7 "Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif; color:#222; }
  #host { max-width:760px; margin:0 auto; padding:24px; }
  h1,h2,h3 { line-height:1.35; }
  pre { background:#f6f8fa; padding:12px; overflow:auto; border-radius:6px; }
  table { border-collapse:collapse; }
  td,th { border:1px solid #ddd; padding:4px 8px; }
  code { background:#f0f2f5; padding:1px 4px; border-radius:3px; }
  .blk { }
</style></head>
<body><div id="host"></div>
<script id="payload" type="application/json">__PAYLOAD__</script>
<script>
const DATA = JSON.parse(document.getElementById('payload').textContent);
const host = document.getElementById('host');

function heapMB(){
  return performance.memory ? +(performance.memory.usedJSHeapSize/1048576).toFixed(1) : null;
}

// 模式 A：全量 DOM（Typora 路线）
window.mountFull = function(){
  host.innerHTML = '';
  const t0 = performance.now();
  host.innerHTML = DATA.full_html;
  const t1 = performance.now();
  const h = host.offsetHeight;              // 强制同步布局
  const t2 = performance.now();
  return { mode:'full', innerHTML_ms:+(t1-t0).toFixed(2), layout_ms:+(t2-t1).toFixed(2),
           elements: host.querySelectorAll('*').length, docHeight:h, heapMB: heapMB() };
};

// 模式 B：块级虚拟化（每帧挂载/卸载可见块）
let EST = 90, OVER = 6, mounted = new Map(), spacer = null;
window.mountVirtual = function(estH, over){
  EST = estH || 90; OVER = over === undefined ? 6 : over;
  mounted = new Map();
  host.innerHTML = '';
  spacer = document.createElement('div');
  spacer.style.position = 'relative';
  spacer.style.height = (DATA.blocks.length * EST) + 'px';
  host.appendChild(spacer);
  const t0 = performance.now();
  vupdate();
  const t1 = performance.now();
  const h = host.offsetHeight;
  const t2 = performance.now();
  return { mode:'virtual', innerHTML_ms:+(t1-t0).toFixed(2), layout_ms:+(t2-t1).toFixed(2),
           elements: host.querySelectorAll('*').length, docHeight:h, heapMB: heapMB(),
           mounted: mounted.size };
};

function vupdate(){
  if (!spacer) return;
  const total = DATA.blocks.length;
  const st = window.scrollY;
  const vh = window.innerHeight;
  const start = Math.max(0, Math.floor(st/EST) - OVER);
  const end   = Math.min(total-1, Math.ceil((st+vh)/EST) + OVER);
  for (const [i, el] of Array.from(mounted.entries())) {
    if (i < start || i > end) { el.remove(); mounted.delete(i); }
  }
  for (let i = start; i <= end; i++) {
    if (!mounted.has(i)) {
      const d = document.createElement('div');
      d.className = 'blk';
      d.style.position = 'absolute';
      d.style.top = (i*EST) + 'px';
      d.innerHTML = DATA.blocks[i].html;
      spacer.appendChild(d);
      mounted.set(i, d);
    }
  }
}

// 滚动测试：每帧滚一段并测量帧间隔
window.scrollTest = function(steps, stepPx, useVirtual){
  return new Promise(resolve => {
    const times = []; let last = performance.now(); let n = 0;
    function tick(){
      const now = performance.now();
      times.push(now - last); last = now;
      window.scrollBy(0, stepPx);
      if (useVirtual) vupdate();
      n++;
      if (n < steps) requestAnimationFrame(tick);
      else {
        const s = times.slice(1).sort((a,b)=>a-b);
        resolve({ frames:s.length,
          median_ms:+s[Math.floor(s.length/2)].toFixed(2),
          p95_ms:+s[Math.floor(s.length*0.95)].toFixed(2),
          max_ms:+s[s.length-1].toFixed(2),
          over16_7:s.filter(x=>x>16.7).length,
          over50:s.filter(x=>x>50).length,
          total_s:+((times.reduce((a,b)=>a+b,0))/1000).toFixed(2) });
      }
    }
    requestAnimationFrame(tick);
  });
};

// 一次性跑完两种模式
window.runAll = async function(){
  const out = {};
  window.scrollTo(0,0);
  out.full_mount = window.mountFull();
  out.full_scroll = await window.scrollTest(60, 400, false);
  window.scrollTo(0,0);
  out.virtual_mount = window.mountVirtual(90, 6);
  out.virtual_scroll = await window.scrollTest(60, 400, true);
  out.virtual_after = { elements: host.querySelectorAll('*').length, heapMB: heapMB(),
                        mounted: mounted.size };
  window.scrollTo(0,0);
  return out;
};
</script></body></html>
"""

html = html.replace("__PAYLOAD__", payload)
html = html.replace("__HEAD_EXTRA__", HEAD_EXTRA)
html = html.replace("</script></body></html>", BODY_EXTRA + "</script></body></html>")
out = dst
out.write_text(html, encoding="utf-8")
print(f"{out}: {out.stat().st_size:,} bytes, {len(data['blocks'])} blocks, heavy={heavy}")
