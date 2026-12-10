// 搜索页「最近打开」的数据：标签工作区里开着的标签（按最近使用排序），再接最近关闭的。
// 搜索标签自身和没有标题的条目不进列表。

import { useMemo } from 'react'

import { useTabWorkspace, type DomainTabKind, type TabKind } from '@shared/state/tab-workspace'

const RECENTS_LIMIT = 6

export interface RecentEntry {
  readonly kind: DomainTabKind
  readonly targetId: number
  readonly title: string
}

export function useRecentOpens(): readonly RecentEntry[] {
  const tabs = useTabWorkspace((s) => s.tabs)
  const closedStack = useTabWorkspace((s) => s.closedStack)

  return useMemo(() => {
    const out: RecentEntry[] = []
    const seen = new Set<string>()
    const push = (kind: TabKind, targetId: number, title: string): void => {
      if (kind === 'search' || kind === 'browser' || title === '') return
      const key = `${kind}:${targetId}`
      if (seen.has(key)) return
      seen.add(key)
      out.push({ kind, targetId, title })
    }
    for (const tab of [...tabs].sort((a, b) => b.lastActiveAt - a.lastActiveAt)) {
      push(tab.kind, tab.targetId, tab.title)
    }
    // 栈末 = 最近关掉的，先进列表。
    for (let i = closedStack.length - 1; i >= 0; i--) {
      push(closedStack[i].kind, closedStack[i].targetId, closedStack[i].title)
    }
    return out.slice(0, RECENTS_LIMIT)
  }, [tabs, closedStack])
}
