/** 把焦点移进牌堆；牌堆这一帧还没渲染出来（刚从空变成有卡）时等下一帧再试一次 */
export function focusDeck(root: HTMLElement | null): void {
  const focus = (): boolean => {
    const el = root?.querySelector<HTMLElement>('[data-deck]')
    if (!el) return false
    el.focus({ preventScroll: true })
    root?.scrollIntoView?.({ block: 'nearest' })
    return true
  }
  if (!focus()) requestAnimationFrame(() => void focus())
}
