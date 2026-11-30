(async () => {
  const R = {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const stats = () => document.querySelector('#stats').textContent;

  R.focused = document.hasFocus();

  // 不直接调 clipboard（权限弹窗会让 promise 悬着 → CDP 求值超时），
  // 只发真实快捷键，然后读状态栏。
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'c', bubbles: true, cancelable: true, ctrlKey: true }),
  )
  await sleep(2000)
  R.ctrlCStats = stats().slice(-70)
  R.clipboardRead = await (async () => {
    try {
      return await Promise.race([
        navigator.clipboard.readText(),
        new Promise((r) => setTimeout(() => r('timeout'), 1500)),
      ])
    } catch (e) {
      return 'err: ' + String(e)
    }
  })()

  return JSON.stringify(R, null, 2)
})()
