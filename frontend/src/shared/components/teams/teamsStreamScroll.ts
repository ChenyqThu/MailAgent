import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { DynamicRowHeight } from 'react-window'

import type { TeamsStreamRow } from './teamsMessageHelpers'

const DEFAULT_ROW_HEIGHT = 86
/** 离底不超过这么多就算停在底部。 */
const TAIL_SLACK_PX = 48
const FAR_FROM_TAIL_PX = 180
/** 浏览器会把 scrollTop 取整到设备像素，差这么多以内还是我们自己设的位置。 */
const SCROLL_ROUNDING_PX = 1.5

export type TeamsStreamTarget = 'tail' | { key: string; align: 'start' | 'center' }

/** 要求列表停到某处。同一个 id 只执行一次，用户自己一滚就作废。 */
export interface TeamsStreamRequest {
  id: number
  /** 还不知道该停在哪时是 null。 */
  target: TeamsStreamTarget | null
  /** false 表示行还会变，先停过去，变了再停一次。 */
  settled: boolean
}

interface StreamLayout {
  rows: readonly TeamsStreamRow[]
  heights: ReadonlyMap<string, number>
  /** 每一行的顶端，最后多一个是总高。 */
  offsets: readonly number[]
}

export interface TeamsStreamInput {
  layout: StreamLayout
  hasNewer: boolean
  request: TeamsStreamRequest
}

export interface TeamsStreamKeeperProps extends TeamsStreamInput {
  onInput: (scroller: HTMLElement, input: TeamsStreamInput) => void
}

interface StreamEdge {
  /** 首次进入的定位做完了。 */
  arrived: boolean
  tailExposed: boolean
  farFromTail: boolean
}

export const streamHeight = (layout: StreamLayout): number => layout.offsets[layout.rows.length]

function rowsInView(layout: StreamLayout, top: number, client: number): number[] {
  const found: number[] = []
  for (let i = 0; i < layout.rows.length && layout.offsets[i] < top + client; i++) {
    if (layout.offsets[i + 1] > top) found.push(i)
  }
  return found
}

const viewMeasured = (layout: StreamLayout, top: number, client: number): boolean =>
  rowsInView(layout, top, client).every((i) => layout.heights.has(layout.rows[i].key))

function targetTop(target: TeamsStreamTarget, layout: StreamLayout, client: number): number {
  if (target === 'tail') return streamHeight(layout) - client
  const index = layout.rows.findIndex((row) => row.key === target.key)
  const top = layout.offsets[index]
  return target.align === 'start' ? top : top - (client - (layout.offsets[index + 1] - top)) / 2
}

/** 行有增减或变高后，scrollTop 该是多少，正在看的那一行才不动。 */
function keepReading(
  before: StreamLayout,
  top: number,
  client: number,
  after: StreamLayout
): number {
  const nextIndex = new Map(after.rows.map((row, i) => [row.key, i]))
  const firstMessage = before.rows.findIndex((row) => row.type === 'message')
  let fallback: number | null = null
  for (const i of rowsInView(before, top, client)) {
    const { type, key } = before.rows[i]
    // 日期线、未读线会随更早的消息挪位置，不能拿来对齐。
    if (type !== 'message' && type !== 'outbound') continue
    const next = nextIndex.get(key)
    if (next === undefined) continue
    const aligned = after.offsets[next] + top - before.offsets[i]
    // 最早的一条接上更早的消息后可能去掉名字行，自己会变矮，尽量用它下面的。
    if (before.offsets[i] >= top && i !== firstMessage) return aligned
    fallback ??= aligned
  }
  return fallback ?? top
}

export function useTeamsStreamScroll({
  rows,
  hasNewer,
  request
}: {
  rows: readonly TeamsStreamRow[]
  hasNewer: boolean
  request: TeamsStreamRequest
}): {
  rowHeight: DynamicRowHeight
  /** 传给放在 List 里的 TeamsStreamKeeper。 */
  keeper: TeamsStreamKeeperProps
  edge: StreamEdge
  onScroll: (event: React.UIEvent) => void
  /** 用户眼前是不是列表最开头的两行。 */
  isNearTop: () => boolean
} {
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map())
  const [edge, setEdge] = useState<StreamEdge>({
    arrived: false,
    tailExposed: false,
    farFromTail: false
  })
  const scrollerRef = useRef<HTMLElement | null>(null)
  const inputRef = useRef<TeamsStreamInput | null>(null)
  const placedRef = useRef<{ layout: StreamLayout; top: number; client: number } | null>(null)
  const doneRequestRef = useRef<number | null>(null)
  const observerRef = useRef<ResizeObserver | null>(null)
  const observedRef = useRef<ReadonlySet<Element>>(new Set())

  const layout = useMemo<StreamLayout>(() => {
    const offsets = [0]
    for (const row of rows) {
      offsets.push(offsets[offsets.length - 1] + (heights.get(row.key) ?? DEFAULT_ROW_HEIGHT))
    }
    return { rows, heights, offsets }
  }, [rows, heights])

  const reportEdge = useCallback((): void => {
    const input = inputRef.current
    const placed = placedRef.current
    const client = scrollerRef.current?.clientHeight ?? 0
    if (!input || !placed) return
    const done = doneRequestRef.current === input.request.id
    const gap = streamHeight(input.layout) - placed.top - client
    setEdge((prev) => {
      const next: StreamEdge = {
        arrived: prev.arrived || done,
        tailExposed:
          done &&
          client > 0 &&
          !input.hasNewer &&
          gap <= TAIL_SLACK_PX &&
          viewMeasured(input.layout, placed.top, client),
        farFromTail: input.hasNewer || gap > FAR_FROM_TAIL_PX
      }
      return next.arrived === prev.arrived &&
        next.tailExposed === prev.tailExposed &&
        next.farFromTail === prev.farFromTail
        ? prev
        : next
    })
  }, [])

  const place = useCallback((): void => {
    const scroller = scrollerRef.current
    const input = inputRef.current
    if (!scroller || !input) return
    const client = scroller.clientHeight
    if (client === 0) {
      reportEdge()
      return
    }
    const { layout: next, hasNewer: more, request: asked } = input
    const prev = placedRef.current
    const now = scroller.scrollTop
    let from = now
    if (prev) {
      // 内容变短时浏览器会先把位置压到新的底部，那也不是用户滚的。
      const squeezed = now < prev.top && now >= scroller.scrollHeight - client - 1
      if (squeezed || Math.abs(now - prev.top) <= SCROLL_ROUNDING_PX) from = prev.top
    }

    let top = from
    if (doneRequestRef.current !== asked.id && asked.target !== null) {
      top = targetTop(asked.target, next, client)
    } else if (prev) {
      const gap = streamHeight(prev.layout) - from - prev.client
      if (!more && gap <= TAIL_SLACK_PX) {
        const appended = prev.layout.rows.at(-1)?.key !== next.rows.at(-1)?.key
        top = streamHeight(next) - client - (appended ? 0 : Math.max(0, gap))
      } else {
        top = keepReading(prev.layout, from, prev.client, next)
      }
    }
    top = Math.max(0, Math.min(top, streamHeight(next) - client))
    if (Math.abs(top - now) > 0.1) scroller.scrollTop = top
    placedRef.current = { layout: next, top, client }
    if (asked.target !== null && asked.settled && viewMeasured(next, top, client)) {
      doneRequestRef.current = asked.id
    }
    reportEdge()
  }, [reportEdge])

  const onInput = useCallback(
    (scroller: HTMLElement, input: TeamsStreamInput): void => {
      scrollerRef.current = scroller
      inputRef.current = input
      place()
    },
    [place]
  )

  const saveHeights = useCallback((sizes: ReadonlyMap<string, number>): void => {
    setHeights((prev) => {
      const changed = [...sizes].filter(
        ([key, size]) => size > 0 && Math.abs((prev.get(key) ?? 0) - size) > 0.05
      )
      return changed.length > 0 ? new Map([...prev, ...changed]) : prev
    })
  }, [])

  const observeRowElements = useCallback<DynamicRowHeight['observeRowElements']>(
    (elements) => {
      const next = new Set<Element>(elements)
      if (typeof ResizeObserver !== 'undefined') {
        observerRef.current ??= new ResizeObserver((entries) => {
          const sizes = new Map<string, number>()
          for (const { target, borderBoxSize } of entries) {
            const key = (target as HTMLElement).dataset.teamsStreamRow
            if (key) sizes.set(key, borderBoxSize[0].blockSize)
          }
          // 图片加载后行已经变高，要赶在这一帧画出来之前把后面的行挪开。
          flushSync(() => saveHeights(sizes))
          place()
        })
        const observer = observerRef.current
        const scroller = [...next][0]?.parentElement
        if (scroller) next.add(scroller)
        for (const element of observedRef.current) {
          if (!next.has(element)) observer.unobserve(element)
        }
        for (const element of next) {
          if (!observedRef.current.has(element)) observer.observe(element)
        }
        observedRef.current = next
      }
      // 刚画出来的行当场量好，第一帧就在对的位置。
      const sizes = new Map<string, number>()
      for (const element of elements) {
        const { dataset, offsetHeight } = element as HTMLElement
        const { height } = element.getBoundingClientRect()
        // 外层在做缩放动画时，画出来的高度不能用。
        const size = Math.abs(height - offsetHeight) < 1 ? height : offsetHeight
        if (dataset.teamsStreamRow) sizes.set(dataset.teamsStreamRow, size)
      }
      saveHeights(sizes)
      return () => {}
    },
    [place, saveHeights]
  )

  useEffect(
    () => () => {
      observerRef.current?.disconnect()
      observerRef.current = null
      observedRef.current = new Set()
    },
    []
  )

  const rowHeight = useMemo<DynamicRowHeight>(
    () => ({
      getAverageRowHeight: () => DEFAULT_ROW_HEIGHT,
      getRowHeight: (index) => layout.offsets[index + 1] - layout.offsets[index],
      setRowHeight: (index, size) => saveHeights(new Map([[layout.rows[index].key, size]])),
      observeRowElements
    }),
    [layout, observeRowElements, saveHeights]
  )

  const onScroll = useCallback(
    (event: React.UIEvent): void => {
      const placed = placedRef.current
      if (!placed || event.target !== scrollerRef.current) return
      const { scrollTop } = event.target as HTMLElement
      if (Math.abs(scrollTop - placed.top) > SCROLL_ROUNDING_PX) {
        placed.top = scrollTop
        doneRequestRef.current = inputRef.current?.request.id ?? null
      }
      reportEdge()
    },
    [reportEdge]
  )

  const isNearTop = useCallback((): boolean => {
    const placed = placedRef.current
    return placed !== null && placed.top < (placed.layout.offsets[2] ?? Infinity)
  }, [])

  return {
    rowHeight,
    keeper: { layout, hasNewer, request, onInput },
    edge,
    onScroll,
    isNearTop
  }
}
