// 日历里按住拖动的一次会话：起手阈值、滚动容器的补偿、近边缘自动滚动、Esc 放弃，以及松手后吞掉
// 浏览器补的那一下 click。拖日程改期、在空白处拖出新日程、拖不动时说明原因，都建在它上面。
//
// 监听挂 window 而不是被按住的元素：指针一旦离开它，元素上的 pointermove 就断了。
//
// 🔴 不设 touch-action:none —— 那会让触屏上「从日程上起手滚动网格」失效。触屏走 pointercancel
// 干净放弃，拖拽是鼠标和触控板的能力。

import { useCallback, useEffect, useRef } from 'react'

import { DRAG_THRESHOLD_PX } from '../lib/timeGrid'

/** 指针进入滚动容器上下边缘这么多 px 内开始自动滚动。 */
const EDGE_PX = 28
/** 每帧滚动步长 px。 */
const EDGE_STEP_PX = 8

export interface PointerDragMove {
  /** 离起手处多远。dyPx 已经把容器滚动算进去。 */
  dxPx: number
  dyPx: number
  clientX: number
  clientY: number
}

export interface PointerDragHandlers {
  /** 越过起手阈值以后，每次移动或自动滚动都调用。 */
  onMove: (move: PointerDragMove) => void
  /** 按了 Esc：就地放弃。会话留到松手才结束，好让随后那一下 click 照样被吞掉。 */
  onCancel?: () => void
  /** 拖过之后松手。没拖过（点击）、按过 Esc、指针被系统收走时不调用。 */
  onDrop?: () => void
  /** 指针被系统收走（触屏开始滚动）。 */
  onAbort?: () => void
}

/** 返回的函数拆掉会话，之后不会再有回调。 */
function track(
  origin: { clientX: number; clientY: number },
  scrollHost: HTMLElement | null,
  handlers: PointerDragHandlers,
  onEnd: (moved: boolean) => void
): () => void {
  const originScrollTop = scrollHost?.scrollTop ?? 0
  const last = { clientX: origin.clientX, clientY: origin.clientY }
  let moved = false
  let canceled = false
  let rafId: number | null = null

  const update = (): void => {
    if (canceled) return
    const dyPx = last.clientY - origin.clientY + (scrollHost?.scrollTop ?? 0) - originScrollTop
    const dxPx = last.clientX - origin.clientX
    if (!moved) {
      if (Math.abs(dyPx) < DRAG_THRESHOLD_PX && Math.abs(dxPx) < DRAG_THRESHOLD_PX) return
      moved = true
      document.body.style.userSelect = 'none'
    }
    handlers.onMove({ dxPx, dyPx, ...last })
  }
  const onMove = (ev: PointerEvent): void => {
    last.clientX = ev.clientX
    last.clientY = ev.clientY
    update()
  }
  const end = (outcome: 'drop' | 'abort'): void => {
    teardown()
    onEnd(moved)
    if (!moved || canceled) return
    if (outcome === 'drop') handlers.onDrop?.()
    else handlers.onAbort?.()
  }
  const onUp = (): void => end('drop')
  const onPointerCancel = (): void => end('abort')
  const onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape' || canceled) return
    // 只吃掉这一次 Escape，日历页 Esc 另有关弹层的意思。
    ev.preventDefault()
    ev.stopPropagation()
    canceled = true
    handlers.onCancel?.()
  }
  // 指针停在边缘不动时 pointermove 不再触发，自动滚动必须自己有节拍。
  const tick = (): void => {
    rafId = requestAnimationFrame(tick)
    if (!scrollHost || !moved || canceled) return
    const rect = scrollHost.getBoundingClientRect()
    // 容器没高度、内容不溢出时没有「边缘」可言，别对着 0 高矩形算出恒定滚动。
    if (rect.height <= 0 || scrollHost.scrollHeight <= scrollHost.clientHeight) return
    let step = 0
    if (last.clientY < rect.top + EDGE_PX) step = -EDGE_STEP_PX
    else if (last.clientY > rect.bottom - EDGE_PX) step = EDGE_STEP_PX
    if (step === 0) return
    const before = scrollHost.scrollTop
    scrollHost.scrollTop = before + step
    if (scrollHost.scrollTop !== before) update()
  }
  const teardown = (): void => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onPointerCancel)
    window.removeEventListener('keydown', onKeyDown, true)
    if (rafId !== null) cancelAnimationFrame(rafId)
    if (moved) document.body.style.userSelect = ''
  }

  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onPointerCancel)
  window.addEventListener('keydown', onKeyDown, true)
  if (scrollHost) rafId = requestAnimationFrame(tick)
  return teardown
}

export interface PointerDrag {
  start: (
    e: React.PointerEvent,
    scrollHost: HTMLElement | null,
    handlers: PointerDragHandlers
  ) => void
  /** 真拖过之后吞掉紧随的 click。读一次即复位。 */
  consumeClick: () => boolean
}

export function usePointerDrag(): PointerDrag {
  const teardownRef = useRef<(() => void) | null>(null)
  const suppressClickRef = useRef(false)

  const start = useCallback<PointerDrag['start']>((e, scrollHost, handlers) => {
    if (e.button !== 0 || teardownRef.current) return
    // 上一次拖拽的抑制位若没人来消费（松手时指针已离开元素，click 派发到共同祖先），留着会吞掉
    // 下一次真点击。新交互开始即清。
    suppressClickRef.current = false
    teardownRef.current = track(e, scrollHost, handlers, (moved) => {
      teardownRef.current = null
      suppressClickRef.current = moved
    })
  }, [])

  // 拖到一半元素被卸载（切视图、数据刷新）时别把 window 监听和 userSelect 留下。
  useEffect(() => {
    return () => {
      teardownRef.current?.()
      teardownRef.current = null
    }
  }, [])

  const consumeClick = useCallback((): boolean => {
    const pending = suppressClickRef.current
    suppressClickRef.current = false
    return pending
  }, [])

  return { start, consumeClick }
}
