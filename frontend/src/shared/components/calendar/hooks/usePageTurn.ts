import { useEffect, useRef } from 'react'

import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { DUR, gsap, useGSAP } from '@shared/lib/gsap'

const SHIFT_PX = 12

/** 翻到前后一页（天、周、月）时，内容朝翻页方向移进来。只动 `selector` 选中的内容，表头和网格线
 *  不动；键盘翻页不动。`ready` = 这一页的数据到了，没到时画的还是上一页的。 */
export function usePageTurn(
  scopeRef: React.RefObject<HTMLElement | null>,
  selector: string,
  pageStartMs: number,
  ready: boolean
): void {
  const reduce = useReducedMotion()
  const shownRef = useRef(pageStartMs)
  const byKeyboardRef = useRef(false)

  useEffect(() => {
    const note = (e: Event): void => {
      byKeyboardRef.current = e.type === 'keydown'
    }
    window.addEventListener('keydown', note, true)
    window.addEventListener('pointerdown', note, true)
    return () => {
      window.removeEventListener('keydown', note, true)
      window.removeEventListener('pointerdown', note, true)
    }
  }, [])

  useGSAP(
    () => {
      if (!ready || shownRef.current === pageStartMs) return
      const forward = pageStartMs > shownRef.current
      shownRef.current = pageStartMs
      if (reduce || byKeyboardRef.current) return
      const content = scopeRef.current?.querySelectorAll(selector)
      if (!content?.length) return
      gsap.from(content, {
        opacity: 0,
        x: forward ? SHIFT_PX : -SHIFT_PX,
        duration: DUR.fast,
        clearProps: 'opacity,transform'
      })
    },
    { dependencies: [pageStartMs, ready, reduce, selector] }
  )
}
