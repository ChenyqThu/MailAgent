/** 约半秒，长于清单列展开的过渡。 */
const MAX_FRAMES = 30

/** 聚焦一个可能还没渲染出来、或还在展开动画里（`visibility: hidden` 时聚焦无效）的元素：聚焦
 *  没成功就下一帧重找再试。 */
export function focusWhenVisible(find: () => HTMLElement | null, frames = MAX_FRAMES): void {
  const target = find()
  target?.focus()
  if ((target && document.activeElement === target) || frames <= 0) return
  requestAnimationFrame(() => focusWhenVisible(find, frames - 1))
}
