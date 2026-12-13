// 弹窗和浮层「点外面」的约定：没改过内容的照常点外面就关；有没保存的改动、或请求正在进行时
// 点外面不关。Esc、× 和取消按钮不归这里管。

/**
 * - `'free'`：点外面直接关（纯展示，没有会丢的输入）。
 * - `{ dirty }`：`dirty` 为真时点外面不关，卡片轻晃一下并调 `onBlocked`（用来显示
 *   「按 Esc 或点 × 关闭」这类提示）；为假时和 `'free'` 一样。
 */
export type OverlayDismiss = 'free' | { dirty: boolean; onBlocked?: () => void }

export function blocksOutsideDismiss(dismiss: OverlayDismiss | undefined): boolean {
  return typeof dismiss === 'object' && dismiss.dirty
}

/** 点外面被拦下时让卡片轻晃一下：这次点击是有意没生效，不是界面卡住了。 */
export function nudgeBlockedOverlay(card: Element | null | undefined): void {
  if (!card || typeof card.animate !== 'function') return
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  // 用独立的 translate 属性，不覆盖卡片自己靠 transform 做的居中。
  card.animate(
    { translate: ['0', '-5px', '5px', '-3px', '0'] },
    { duration: 240, easing: 'ease-out' }
  )
}
