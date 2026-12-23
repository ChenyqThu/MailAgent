import { toastInfo } from '@shared/state/toast'

import { usePointerDrag } from './usePointerDrag'

/** 拖不动的卡片：拖过起手阈值时说明原因，之后那一下 click 不算点击。没有原因要说时什么都不做。 */
export function useRefusedDrag(reason: string | undefined): {
  onPointerDown: ((e: React.PointerEvent) => void) | undefined
  consumeClick: () => boolean
} {
  const { start, consumeClick } = usePointerDrag()
  return {
    onPointerDown:
      reason === undefined
        ? undefined
        : (e) => {
            let told = false
            start(e, null, {
              onMove: () => {
                if (told) return
                told = true
                toastInfo(reason)
              }
            })
          },
    consumeClick
  }
}
