(async () => {
  const R = {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const sc = document.querySelector('#scroller');
  for (let y = 0; y < sc.scrollHeight; y += 300) { sc.scrollTop = y; await sleep(25); }
  sc.scrollTop = 0; await sleep(300);

  // 脚注：找含 sup 的块
  const sups = [...document.querySelectorAll('#content sup')];
  R.supCount = sups.length;
  R.supHtml = sups.map((s) => s.outerHTML.slice(0, 160));
  R.supParents = sups.map((s) => {
    const p = s.closest('.blk');
    return p ? p.innerHTML.slice(0, 400) : null;
  });

  // 图片
  const imgs = [...document.querySelectorAll('#content img')];
  R.imgSrc = imgs.map((i) => i.getAttribute('src'));
  R.imgResolved = imgs.map((i) => i.src);
  R.imgNatural = imgs.map((i) => i.naturalWidth);

  // 块总览
  const blks = [...document.querySelectorAll('.blk')];
  R.blockCount = blks.length;
  R.blockHeads = blks.slice(0, 40).map((b) => (b.textContent || '').trim().slice(0, 40));
  return JSON.stringify(R, null, 2);
})()
