// 刚勾选的任务先留在原来那一组里，过一会儿再归到「已完成」：当场跳走会看不清勾的是哪一条。

import { useEffect, useRef, useState } from 'react'

import type { MatterTaskGroupId } from './matterTasks'

const SETTLE_MS = 900

export function useSettlingTasks(): {
  /** 任务编号 → 勾选之前在哪一组 */
  settling: ReadonlyMap<number, MatterTaskGroupId>
  settle(itemId: number, group: MatterTaskGroupId): void
} {
  const [settling, setSettling] = useState<ReadonlyMap<number, MatterTaskGroupId>>(new Map())
  const timers = useRef(new Set<number>())
  useEffect(() => {
    const pending = timers.current
    return () => pending.forEach((timer) => window.clearTimeout(timer))
  }, [])
  const settle = (itemId: number, group: MatterTaskGroupId): void => {
    if (group === 'done') return
    setSettling((current) => new Map(current).set(itemId, group))
    const timer = window.setTimeout(() => {
      timers.current.delete(timer)
      setSettling((current) => {
        const next = new Map(current)
        next.delete(itemId)
        return next
      })
    }, SETTLE_MS)
    timers.current.add(timer)
  }
  return { settling, settle }
}
