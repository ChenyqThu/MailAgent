// 盯着标签条上打开的那些任务：标题变了标签跟着变，任务没了就把标签关掉。

import { useEffect, useRef } from 'react'

import type { MatterTaskList } from '@shared/api/matters'
import { useTabWorkspace } from '@shared/state/tab-workspace'
import { closeObjectTab, setObjectTabTitle } from '@shared/state/tab-workspace-bridge'

/** 返回这次打开页面以后，清单里出现过哪些任务。 */
export function useTaskTabs(
  list: MatterTaskList | undefined
): React.RefObject<ReadonlySet<number>> {
  const seen = useRef<Set<number>>(new Set())
  const tabs = useTabWorkspace((state) => state.tabs)
  useEffect(() => {
    if (list === undefined) return
    const titles = new Map(list.items.map((item) => [item.id, item.title]))
    for (const { kind, targetId } of tabs) {
      if (kind !== 'task') continue
      const title = titles.get(targetId)
      if (title !== undefined) setObjectTabTitle('task', targetId, title)
      // 没出现过的不算没了：清单可能是旧的，也可能太长没列全。点到它时再去核对。
      else if (seen.current.has(targetId) && !list.truncated) {
        closeObjectTab('task', targetId, { reopenable: false })
      }
    }
    for (const id of titles.keys()) seen.current.add(id)
  }, [list, tabs])
  return seen
}
