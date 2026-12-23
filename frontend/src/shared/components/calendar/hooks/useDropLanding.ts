import { useLayoutEffect } from 'react'

import { DUR, gsap } from '@shared/lib/gsap'

/** 松手那一刻卡片在窗口里的位置。 */
export interface DropPoint {
  key: string
  left: number
  top: number
}

/** 改期松手后，卡片从指针下面移到落点。改到别的日子时原来那张会卸掉、在另一列重新挂上，所以松手
 *  的位置记在视图里（`dropsRef`），由之后画出来的那张接过去。不传 `dropsRef` 就不做动画。 */
export function useDropLanding(
  cardRef: React.RefObject<HTMLElement | null>,
  key: string,
  dropsRef: React.RefObject<DropPoint | null> | undefined
): void {
  useLayoutEffect(() => {
    const card = cardRef.current
    const from = dropsRef?.current
    if (!card || !dropsRef || from?.key !== key) return
    dropsRef.current = null
    const to = card.getBoundingClientRect()
    // .evt 自己的 transform 过渡会拖住每一帧，先关掉。
    gsap.set(card, { transition: 'none', zIndex: 9 })
    gsap.fromTo(
      card,
      { x: from.left - to.left, y: from.top - to.top },
      { x: 0, y: 0, duration: DUR.fast, clearProps: 'transform,transition,zIndex' }
    )
  })
}
