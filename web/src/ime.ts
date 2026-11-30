/**
 * IME 守卫：组字期**绝不**回写 textarea.value。
 *
 * 三条硬规则（照搬 `md-bench/web/ime_test.html` 的 T1–T4，三平台通用）：
 * 1. `compositionstart` → 组字中；`compositionend` → 结束。
 * 2. 组字期的 `input` 事件只更新预编辑文本，**不**把渲染结果写回 value。
 *    外部回写会打断输入法，候选窗直接消失（Windows WebView2 最常见的坑）。
 * 3. `keydown` 用 `e.isComposing || e.keyCode === 229` **双守卫**拦 Enter：
 *    组字期的 Enter 是"选词"，不是"换行"。`keyCode === 229` 是老 Safari /
 *    部分 Windows IME 不给 `isComposing` 时的回退路径。
 */

export type ImeOptions = {
  /** 组字结束（或非组字的 input）→ 把当前 value 提交出去。 */
  onCommit: (value: string, selectionStart: number) => void
  /** 组字状态变化（UI 提示用）。 */
  onComposing?: (composing: boolean) => void
}

export class ImeGuard {
  private composing = false

  constructor(
    private ta: HTMLTextAreaElement,
    private opt: ImeOptions,
  ) {
    ta.addEventListener('compositionstart', () => {
      this.composing = true
      this.opt.onComposing?.(true)
    })

    ta.addEventListener('compositionupdate', () => {
      // 预编辑文本由浏览器自己管，我们不碰 value。
    })

    ta.addEventListener('compositionend', () => {
      this.composing = false
      this.opt.onComposing?.(false)
      // 组字期的 value 已经带上最终文字了，这时才允许提交。
      this.opt.onCommit(this.ta.value, this.ta.selectionStart ?? 0)
    })

    ta.addEventListener('input', () => {
      if (this.composing) return // 组字期：不提交、不回写
      this.opt.onCommit(this.ta.value, this.ta.selectionStart ?? 0)
    })

    ta.addEventListener('keydown', (e) => {
      const composing = e.isComposing || e.keyCode === 229
      if (e.key === 'Enter' && composing) {
        e.preventDefault() // 组字期的 Enter 是选词，不能变成换行
        return
      }
    })
  }

  get isComposing(): boolean {
    return this.composing
  }

  /**
   * 把外部算出来的值写回 textarea。
   *
   * 组字期一律拒绝——这是打断输入机的头号原因（T1 的判据）。
   * 返回 false 表示"没写进去"。
   */
  writeBack(value: string): boolean {
    if (this.composing) return false
    if (this.ta.value !== value) this.ta.value = value
    return true
  }
}
