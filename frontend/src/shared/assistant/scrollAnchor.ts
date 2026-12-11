// 滚动位置保持：对话视口被整棵重挂（加载更早消息后重新灌入）时，回到刚才在读的那条消息。
//
// 用法：触发重挂之前 `arm()`；AgentThread 用 `useScrollKeeper` 在卸载时记下位置、在新视口挂载时
// 滚回去。只生效一次，没有 arm 的重挂（切换对话、一轮结束后重新灌入）照旧落到最底部。

import { useLayoutEffect, useState, type RefObject } from 'react'

interface ScrollAnchor {
  /** 视口里看得见的消息，自上而下，连同它们离视口顶部的距离。 */
  rows: ReadonlyArray<{ id: string; offset: number }>
  /** 流式输出的消息和从库里读回来的可能不是同一个 id，一条都对不上时按离底部的距离恢复。 */
  fromBottom: number
}

export interface ScrollKeeper {
  arm(): void
  disarm(): void
  /** 下一次挂载要不要恢复位置。 */
  pending(): boolean
  capture(viewport: HTMLElement): void
  restore(viewport: HTMLElement): void
}

export function createScrollKeeper(): ScrollKeeper {
  let armed = false
  let anchor: ScrollAnchor | null = null
  return {
    arm: () => {
      armed = true
    },
    disarm: () => {
      armed = false
      anchor = null
    },
    pending: () => armed || anchor !== null,
    capture: (viewport) => {
      if (!armed) return
      armed = false
      const view = viewport.getBoundingClientRect()
      const rows = [...viewport.querySelectorAll<HTMLElement>('[data-message-id]')].flatMap(
        (row) => {
          const rect = row.getBoundingClientRect()
          return rect.bottom > view.top && rect.top < view.bottom
            ? [{ id: row.dataset.messageId ?? '', offset: rect.top - view.top }]
            : []
        }
      )
      anchor = { rows, fromBottom: viewport.scrollHeight - viewport.scrollTop }
    },
    restore: (viewport) => {
      if (anchor === null) return
      const mounted = new Map(
        [...viewport.querySelectorAll<HTMLElement>('[data-message-id]')].map((row) => [
          row.dataset.messageId ?? '',
          row
        ])
      )
      const kept = anchor.rows.find((row) => mounted.has(row.id))
      const top =
        kept === undefined
          ? viewport.scrollHeight - anchor.fromBottom
          : viewport.scrollTop +
            mounted.get(kept.id)!.getBoundingClientRect().top -
            viewport.getBoundingClientRect().top -
            kept.offset
      // 视口带 scroll-smooth，不写 instant 会从顶部一路滚过来。
      viewport.scrollTo({ top, behavior: 'instant' })
    }
  }
}

/** 返回 true 表示这次挂载要恢复位置，调用方据此关掉「挂载时滚到最底部」。 */
export function useScrollKeeper(
  viewportRef: RefObject<HTMLElement | null>,
  keeper: ScrollKeeper | undefined
): boolean {
  const [restoring] = useState(() => keeper?.pending() === true)
  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (viewport === null || keeper === undefined) return undefined
    let frame = 0
    if (restoring) {
      keeper.restore(viewport)
      // 消息里的 markdown 在下一帧才撑开高度，再对一次。
      frame = requestAnimationFrame(() => {
        keeper.restore(viewport)
        keeper.disarm()
      })
    }
    return () => {
      cancelAnimationFrame(frame)
      keeper.capture(viewport)
    }
  }, [keeper, restoring, viewportRef])
  return restoring
}
