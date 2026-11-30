(async () => {
  const R = {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const inv = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  const tab = () => window.__mdTab();
  const stats = () => document.querySelector('#stats').textContent;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const step = async (name, fn) => {
    try {
      R[name] = await fn();
    } catch (e) {
      R[name] = { ERROR: String(e) };
    }
  };

  const sc = $('#scroller');
  for (let y = 0; y < sc.scrollHeight; y += 300) { sc.scrollTop = y; await sleep(25); }
  sc.scrollTop = 0; await sleep(500);

  await step('image', async () => {
    const imgs = $$('#content img');
    return {
      count: imgs.length,
      attr: imgs.map((i) => i.getAttribute('src')),
      resolved: imgs.map((i) => i.src),
      natural: imgs.map((i) => i.naturalWidth),
    };
  });

  await step('footnote', async () => ({
    refs: $$('sup.footnote-ref').length,
    hrefs: $$('sup.footnote-ref a').map((a) => a.getAttribute('href')),
    literalText: $('#content').textContent.includes('[^note]'),
  }));

  await step('m4', async () => ({
    hlSpans: $$('pre code span[class^="hl-"]').length,
    katex: $$('.katex').length,
    katexErrors: $$('.katex-error').length,
    mermaidSvg: $$('.md-mermaid svg').length,
    mermaidErrors: $$('.md-mermaid-error').length,
  }));

  await step('search', async () => {
    $('#btn-search').click();
    await sleep(150);
    const si = $('#search-panel .panel-input');
    si.value = 'needle';
    si.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(600);
    const out = {
      visible: !$('#search-panel').hidden,
      rows: $$('#search-panel .panel-row').length,
      count: $('#search-panel .panel-count').textContent,
      firstPreview: $('#search-panel .panel-row-title')?.textContent?.slice(0, 60),
    };
    $('#search-panel .panel-row')?.click();
    await sleep(500);
    out.jump = {
      panelClosed: $('#search-panel').hidden,
      scrollTop: Math.round(sc.scrollTop),
      activeIndex: $('.blk.cur')?.dataset?.index ?? null,
    };
    return out;
  });

  await step('outline', async () => {
    $('#btn-outline').click();
    await sleep(500);
    return {
      visible: !$('#outline-panel').hidden,
      rows: $$('#outline-panel .outline-row').length,
      items: $$('#outline-panel .outline-row').map((r) => r.textContent),
    };
  });

  await step('exportHtml', async () => {
    const html = await inv('export_html', { tab: tab() });
    return {
      len: html.length,
      doctype: html.startsWith('<!DOCTYPE html>'),
      inlineCss: html.includes('<style>') && html.includes('body {'),
      hasH1: html.includes('<h1'),
      hasHighlight: html.includes('hl-keyword'),
      hasMathMark: html.includes('data-math-style'),
      internalAttr: html.includes('data-src'),
      imgRel: (html.match(/<img[^>]*>/g) || []).slice(0, 2),
    };
  });

  await step('theme', async () => {
    const before = document.documentElement.dataset.theme;
    const bg0 = getComputedStyle(document.body).backgroundColor;
    $('#btn-theme').click();
    await sleep(300);
    const after = document.documentElement.dataset.theme;
    const bg1 = getComputedStyle(document.body).backgroundColor;
    $('#btn-theme').click();
    await sleep(300);
    return { before, after, bg0, bg1, restored: document.documentElement.dataset.theme };
  });

  await step('settings', async () => {
    $('#btn-settings').click();
    await sleep(300);
    const sp = $('#settings-panel');
    const out = {
      visible: !sp.hidden,
      inputs: sp.querySelectorAll('input').length,
      themeOptions: [...sp.querySelectorAll('option')].map((o) => o.value),
      recentRows: sp.querySelectorAll('.settings-recent-row').length,
      firstRecent: sp.querySelector('.settings-recent-row')?.textContent ?? null,
    };
    sp.querySelector('.settings-close').click();
    await sleep(150);
    out.closed = sp.hidden;
    return out;
  });

  await step('tabs', async () => {
    const before = $$('#tabs .tab').length;
    $('#btn-new').click();
    await sleep(900);
    const out = {
      before,
      after: $$('#tabs .tab').length,
      titles: $$('#tabs .tab-name').map((e) => e.textContent),
      current: $('#tabs .tab.cur')?.dataset?.tab ?? null,
    };
    const meta = await inv('doc_meta', { tab: tab() });
    out.newTabDoc = { byteLen: meta.byte_len, blocks: meta.block_count };
    return out;
  });

  await step('shortcuts', async () => {
    const key = (k, opts = {}) =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ctrlKey: true, ...opts }));
    const out = {};
    key('f'); await sleep(250);
    out.ctrlF = !$('#search-panel').hidden;
    $('#search-panel .panel-x')?.click(); await sleep(100);
    key('a'); await sleep(400);
    out.ctrlA = stats().includes('已选中全文');
    key('c'); await sleep(500);
    out.ctrlC = stats().slice(-50);
    key('n'); await sleep(900);
    out.ctrlN = { tabs: $$('#tabs .tab').length };
    key('w'); await sleep(900);
    out.ctrlW = { tabs: $$('#tabs .tab').length };
    return out;
  });

  await step('paste', async () => {
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
    const file = new File([bytes], 'pasted.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    document.dispatchEvent(ev);
    await sleep(1800);
    return { defaultPrevented: ev.defaultPrevented, stats: stats().slice(-90) };
  });

  await step('exportPanel', async () => {
    $('#btn-export').click();
    await sleep(250);
    const out = {
      visible: !$('#export-panel').hidden,
      buttons: $$('#export-panel button').map((b) => b.textContent),
    };
    $$('#export-panel button').find((b) => b.textContent === '关闭')?.click();
    return out;
  });

  // --- 13. 拖放打开 .md（FA.6）---
  // 走的是 Tauri 的拖放事件通道（tauri://drag-drop）→ 前端监听器 → openDoc 新标签。
  await step('dragDrop', async () => {
    const before = $$('#tabs .tab').length;
    await inv('plugin:event|emit', {
      event: 'tauri://drag-drop',
      payload: {
        paths: ['E:\\MarkEditor\\md-bench\\fixtures\\feature-demo.md'],
        position: { x: 100, y: 100 },
      },
    });
    await sleep(1500);
    return {
      before,
      after: $$('#tabs .tab').length,
      titles: $$('#tabs .tab-name').map((e) => e.textContent),
      current: $('#tabs .tab.cur')?.dataset?.tab ?? null,
    };
  });

  // --- 14. 拖放非 markdown 文件 → 不该开新标签 ---
  await step('dragDropNonMd', async () => {
    const before = $$('#tabs .tab').length;
    await inv('plugin:event|emit', {
      event: 'tauri://drag-drop',
      payload: { paths: ['C:\\Windows\\notepad.exe'], position: { x: 1, y: 1 } },
    });
    await sleep(800);
    return { before, after: $$('#tabs .tab').length };
  });

  return JSON.stringify(R, null, 2);
})()
