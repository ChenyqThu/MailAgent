// Lane C (#5) — timeline 事件块的拖拽 (改期 / 改时长)。
//
// 落点求解全在 lib/timeGrid.computeDragResult (纯函数, 单测覆盖), 指针会话在
// usePointerDrag; 这里把两者接到块上。
//
// 改期时块跟着指针走, 写在块上的时刻是吸附后的落点; 松手后由 useDropLanding 移到
// 落点。改时长时块的底边直接停在 15 分钟格上。
//
// 跨天: 起手时量一次所在 .day-col 的宽度和它是第几列, 横向位移按列宽换成天数,
// 夹在可见的几列以内 (拖不到屏幕外的日子)。改时长不跨天。

import { useState } from 'react'

import {
  computeDragResult,
  HOUR_PX,
  minutesToPx,
  type DragMode,
  type DragResult
} from '../lib/timeGrid'

import { usePointerDrag } from './usePointerDrag'

/** day / week 视图共用的滚动容器 (两个视图的 timeline 都是 .wk-body)。 */
const SCROLL_HOST_SELECTOR = '.wk-body'
const DAY_COL_SELECTOR = '.day-col'
/** 拿起来的卡片占满日列, 至少这么宽, 写得下「16:00 – 17:00」。 */
export const MOVING_MIN_WIDTH_PX = 100

export interface EventDragCommit {
  mode: DragMode
  startMs: number
  endMs: number
}

interface Options {
  /** 当前显示的起止 (含乐观 override) —— 拖拽以「看到的位置」为基准。 */
  startMs: number
  endMs: number
  /** 块顶相对当日 00:00 的 px 偏移和块高。 */
  topPx: number
  heightPx: number
  onCommit: (commit: EventDragCommit) => void
  /** 改期松手或放弃: 块还停在指针下面的那一刻。 */
  onRelease: () => void
}

export interface EventDragApi {
  /** 在拖: 改期 'move' / 改时长 'resize'; 没在拖时为 null。 */
  dragging: DragMode | null
  /** 预览: 块离原位多远 px (改期)。 */
  offset: { x: number; y: number }
  /** 预览: 块高增量 px (改时长)。 */
  heightDeltaPx: number
  /** 预览: 现在松手会落在的起止时刻和跨的天数; 没在拖时为 null。 */
  previewRange: DragResult | null
  startDrag: (e: React.PointerEvent, mode: DragMode) => void
  consumeClick: () => boolean
}

const AT_REST = { x: 0, y: 0 }

export function useEventDrag(options: Options): EventDragApi {
  const { startMs, endMs, topPx, heightPx, onCommit, onRelease } = options
  const { start, consumeClick } = usePointerDrag()
  // 预览带上本次会话的基准: 拖拽期间数据刷新会让它和当前 props 不等。
  const [preview, setPreview] = useState<{
    mode: DragMode
    baseEndMs: number
    offset: { x: number; y: number }
    result: DragResult
  } | null>(null)

  // 会话一次性捕获当时的基准值和回调, 拖拽期间 props 变化不影响本次会话 (拖到一半基准被
  // 换掉才是 bug)。
  const startDrag = (e: React.PointerEvent, mode: DragMode): void => {
    const block = e.currentTarget as HTMLElement
    const { width, maxLeft, maxRight } = measureColumns(block)
    let result: DragResult = { startMs, endMs, dayOffset: 0, changed: false }
    const release = (): void => {
      if (mode === 'move') onRelease()
      setPreview(null)
    }
    start(e, block.closest<HTMLElement>(SCROLL_HOST_SELECTOR), {
      onMove: ({ dxPx, dyPx }) => {
        const dayOffset =
          mode === 'move' && width > 0 ? clamp(Math.round(dxPx / width), -maxLeft, maxRight) : 0
        result = computeDragResult({ mode, startMs, endMs, topPx, dyPx, dayOffset })
        setPreview({
          mode,
          baseEndMs: endMs,
          // 不出可见的几列, 也不出当天; 比日列宽出来的那一截不顶出最右边。
          offset: {
            x: clamp(
              dxPx,
              -maxLeft * width,
              maxRight * width - Math.max(0, MOVING_MIN_WIDTH_PX - width)
            ),
            y: clamp(dyPx, -topPx, Math.max(24 * HOUR_PX - heightPx - topPx, 0))
          },
          result
        })
      },
      onCancel: release,
      onAbort: () => setPreview(null),
      onDrop: () => {
        release()
        if (result.changed) onCommit({ mode, startMs: result.startMs, endMs: result.endMs })
      }
    })
  }

  return {
    dragging: preview?.mode ?? null,
    offset: preview?.mode === 'move' ? preview.offset : AT_REST,
    heightDeltaPx:
      preview?.mode === 'resize'
        ? minutesToPx((preview.result.endMs - preview.baseEndMs) / 60_000)
        : 0,
    previewRange: preview?.result ?? null,
    startDrag,
    consumeClick
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi)
}

/** 块所在的列：宽度、左右各还有几列。不在时间轴列里时不跨天。 */
function measureColumns(block: HTMLElement): { width: number; maxLeft: number; maxRight: number } {
  const col = block.closest<HTMLElement>(DAY_COL_SELECTOR)
  const cols = col?.parentElement
    ? Array.from(col.parentElement.children).filter((el) => el.matches(DAY_COL_SELECTOR))
    : []
  const index = col ? cols.indexOf(col) : -1
  if (!col || index < 0) return { width: 0, maxLeft: 0, maxRight: 0 }
  return {
    width: col.getBoundingClientRect().width,
    maxLeft: index,
    maxRight: cols.length - 1 - index
  }
}
