import { useLayoutEffect, useState, type RefObject } from 'react'

/** 元素内容区现在的宽度。还没量到时是 null。 */
export function useElementWidth(ref: RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (el === null) return
    // 没有排版的环境里量出来是 0，按还没量到算。
    const measure = (): void => setWidth(el.clientWidth || null)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return width
}
