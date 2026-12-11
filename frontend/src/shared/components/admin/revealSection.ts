/** 滚动到页面里标了 `data-section` 的区块，并把焦点交给它的标题（标题要有 tabIndex=-1）。 */
export function revealSection(root: HTMLElement | null, section: string): void {
  const target = root?.querySelector<HTMLElement>(`[data-section="${section}"]`)
  if (!target) return
  target.scrollIntoView({ block: 'start' })
  target.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true })
}
