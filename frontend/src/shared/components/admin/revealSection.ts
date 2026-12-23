import { useEffect, useRef, type RefObject } from 'react'

/** 滚动到页面里标了 `data-section` 的区块，并把焦点交给它的标题（标题要有 tabIndex=-1）。 */
export function revealSection(root: HTMLElement | null, section: string): void {
  const target = root?.querySelector<HTMLElement>(`[data-section="${section}"]`)
  if (!target) return
  target.scrollIntoView({ block: 'start' })
  target.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true })
}

const REVEAL_EVENT = 'mailagent:ops-reveal'

/** 目标页已经打开时用它：地址没变，重复导航不会再滚一次。 */
export function requestReveal(section: string): void {
  window.dispatchEvent(new CustomEvent(REVEAL_EVENT, { detail: section }))
}

/** 页面这一侧：收到 `requestReveal` 就滚过去。`before` 在滚动前调用，用来先展开收着的内容。 */
export function useRevealRequests(
  rootRef: RefObject<HTMLElement | null>,
  before?: (section: string) => void
): void {
  const beforeRef = useRef(before)
  useEffect(() => {
    beforeRef.current = before
  })
  useEffect(() => {
    const onReveal = (event: Event): void => {
      const section = (event as CustomEvent<string>).detail
      beforeRef.current?.(section)
      revealSection(rootRef.current, section)
    }
    window.addEventListener(REVEAL_EVENT, onReveal)
    return () => window.removeEventListener(REVEAL_EVENT, onReveal)
  }, [rootRef])
}
