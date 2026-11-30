(async () => {
  const R = {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const inv = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  const stats = () => document.querySelector('#stats').textContent;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];

  // --- A. 切到已保存的 feature-demo 标签 ---
  const savedTab = $$('#tabs .tab-name').find((e) => e.textContent.includes('feature-demo'));
  savedTab?.click();
  await sleep(1200);
  R.currentTab = $('#tabs .tab.cur')?.dataset?.tab ?? null;
  R.title = document.title;

  // --- B. 在已保存文档里粘贴图片 ---
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4, 5, 6]);
  const file = new File([bytes], 'pasted.png', { type: 'image/png' });
  const dt = new DataTransfer();
  dt.items.add(file);
  const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
  document.dispatchEvent(ev);
  await sleep(2000);
  R.pasteIntoSaved = {
    defaultPrevented: ev.defaultPrevented,
    stats: stats().slice(-100),
  };

  // --- C. 图片 markdown 引用是否写进了文档 ---
  const text = await inv('get_document_text', { tab: window.__mdTab() });
  R.docHasImageLink = /!\[pasted\]\(([^)]+)\)/.exec(text)?.[0] ?? null;
  R.docImageRelPath = /!\[pasted\]\(([^)]+)\)/.exec(text)?.[1] ?? null;

  // --- D. 剪贴板降级（execCommand）能不能用 ---
  R.legacyCopy = await (async () => {
    const ta = document.createElement('textarea');
    ta.value = 'clip-test-123';
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (e) {
      ok = 'throw:' + String(e);
    }
    ta.remove();
    return ok;
  })();

  // --- E. 拖入图片（DOM drop 事件，不是 Tauri 拖放）---
  const bytes2 = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9, 9]);
  const file2 = new File([bytes2], 'dropped.png', { type: 'image/png' });
  const dt2 = new DataTransfer();
  dt2.items.add(file2);
  const ev2 = new DragEvent('drop', { dataTransfer: dt2, bubbles: true, cancelable: true });
  document.dispatchEvent(ev2);
  await sleep(1800);
  R.dropIntoSaved = { defaultPrevented: ev2.defaultPrevented, stats: stats().slice(-100) };

  return JSON.stringify(R, null, 2);
})()
