import { useLayoutEffect, useState, type RefObject } from 'react'

/** 右侧栏占位还是浮起，以及它的左缘离窗口右缘多远（右上角的提示给它让位）。右边可能还开着
 *  AI 侧栏，所以量的是父容器的宽度，不是窗口宽度。父容器竖着排时没有并排的位置，直接浮起。 */
export function useSidePanelPlacement(
  panelRef: RefObject<HTMLElement | null>,
  open: boolean,
  { width: panelWidth, minContent }: { width: number; minContent: number }
): { floating: boolean; inset: number } {
  const [placement, setPlacement] = useState({ floating: false, inset: panelWidth })
  useLayoutEffect(() => {
    const parent = panelRef.current?.parentElement
    if (!open || !parent) return
    const measure = (): void => {
      const { width, right } = parent.getBoundingClientRect()
      const floating =
        getComputedStyle(parent).flexDirection === 'column' ||
        (width > 0 && width < panelWidth + minContent)
      const inset = Math.max(0, window.innerWidth - right) + panelWidth
      setPlacement((cur) =>
        cur.floating === floating && cur.inset === inset ? cur : { floating, inset }
      )
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(parent)
    return () => observer.disconnect()
  }, [panelRef, open, panelWidth, minContent])
  return placement
}
