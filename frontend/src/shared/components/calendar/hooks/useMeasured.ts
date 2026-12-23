import { useCallback, useState } from 'react'

/** 从元素的尺寸算出一个数，尺寸变了重算；还没排版（量出来是 0）时是 null。
 *  返回的 ref 挂到要量的元素上，元素晚于组件出现也量得到。`read` 须是稳定的引用。 */
export function useMeasured<T extends HTMLElement>(
  read: (el: T) => number
): [ref: (el: T | null) => (() => void) | undefined, value: number | null] {
  const [value, setValue] = useState<number | null>(null)
  const ref = useCallback(
    (el: T | null) => {
      if (el === null) return
      const measure = (): void => setValue(read(el) || null)
      measure()
      if (typeof ResizeObserver === 'undefined') return
      const observer = new ResizeObserver(measure)
      observer.observe(el)
      return () => observer.disconnect()
    },
    [read]
  )
  return [ref, value]
}
