(async () => {
  const R = {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // 滚一遍全文，让虚拟滚动的块都挂载过
  const sc = document.querySelector('#scroller');
  const H = sc.scrollHeight;
  for (let y = 0; y < H; y += 300) {
    sc.scrollTop = y;
    await sleep(30);
  }
  sc.scrollTop = 0;
  await sleep(400);

  // --- M4.1 语法高亮 ---
  const codeBlocks = [...document.querySelectorAll('pre code')];
  R.codeBlocks = codeBlocks.length;
  const hlSpans = [...document.querySelectorAll('pre code span[class^="hl-"]')];
  R.highlightSpans = hlSpans.length;
  R.highlightClasses = [...new Set(hlSpans.map((s) => s.className))].slice(0, 12);
  R.highlightLangs = codeBlocks.map((c) => c.className).filter(Boolean);

  // 高亮后代码文本必须与源码一致（抽查 rust 块）
  const rust = codeBlocks.find((c) => c.className.includes('rust'));
  R.rustText = rust ? rust.textContent.trim().slice(0, 80) : null;
  R.rustHasKeyword = rust ? !!rust.querySelector('.hl-keyword') : false;

  // --- M4.2 KaTeX ---
  R.katexNodes = document.querySelectorAll('.katex').length;
  R.katexErrors = document.querySelectorAll('.katex-error').length;
  R.mathInline = document.querySelectorAll('.md-math').length;
  R.mathDisplay = document.querySelectorAll('.md-math-display').length;
  const mnode = document.querySelector('.md-math .katex');
  R.mathSample = mnode ? mnode.textContent.trim().slice(0, 40) : null;

  // --- M4.3 mermaid ---
  await sleep(1500);
  R.mermaidBlocks = document.querySelectorAll('.md-mermaid').length;
  R.mermaidSvg = document.querySelectorAll('.md-mermaid svg').length;
  R.mermaidErrors = document.querySelectorAll('.md-mermaid-error').length;
  const sv = document.querySelector('.md-mermaid svg');
  R.mermaidNodes = sv ? sv.querySelectorAll('.node').length : 0;

  // --- 图片 ---
  R.imgCount = document.querySelectorAll('#content img').length;
  const im = document.querySelector('#content img');
  R.imgLoaded = im ? im.complete && im.naturalWidth > 0 : null;

  // --- 脚注 / 表格 / 任务列表 ---
  R.footnoteRefs = document.querySelectorAll('sup.footnote-ref').length;
  R.tables = document.querySelectorAll('table').length;
  R.taskCheckboxes = document.querySelectorAll('input[type=checkbox]').length;

  return JSON.stringify(R, null, 2);
})()
