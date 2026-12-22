// 搜索页空态的两节：最近关闭的标签（标签满员时被自动关掉的也在里面）和开着的标签
// （按最近使用排序）。搜索标签自身和没有标题的条目不进列表。

import { useMemo } from 'react'

import {
  isSingletonKind,
  selectReopenable,
  useTabWorkspace,
  type DomainTabKind,
  type TabKind
} from '@shared/state/tab-workspace'

const CLOSED_LIMIT = 3
const OPEN_LIMIT = 6

export interface RecentEntry {
  readonly kind: DomainTabKind
  readonly targetId: number
  readonly title: string
}

export interface RecentOpens {
  readonly closed: readonly RecentEntry[]
  readonly open: readonly RecentEntry[]
  /** `closed` 第一行就是「重新打开关闭的标签」快捷键会打开的那个。 */
  readonly shortcutReopensFirst: boolean
}

export function useRecentOpens(): RecentOpens {
  const tabs = useTabWorkspace((s) => s.tabs)
  const closedStack = useTabWorkspace((s) => s.closedStack)
  const reopenable = useTabWorkspace(selectReopenable)

  return useMemo(() => {
    const seen = new Set<string>()
    const push = (
      out: RecentEntry[],
      { kind, targetId, title }: { kind: TabKind; targetId: number; title: string }
    ): void => {
      if (isSingletonKind(kind) || title === '') return
      const key = `${kind}:${targetId}`
      if (seen.has(key)) return
      seen.add(key)
      out.push({ kind, targetId, title })
    }
    // 先收开着的：关掉后又打开的对象只算开着。
    const open: RecentEntry[] = []
    for (const tab of [...tabs].sort((a, b) => b.lastActiveAt - a.lastActiveAt)) push(open, tab)
    // 栈末 = 最近关掉的，先进列表。
    const closed: RecentEntry[] = []
    for (const entry of [...closedStack].reverse()) push(closed, entry)
    return {
      closed: closed.slice(0, CLOSED_LIMIT),
      open: open.slice(0, OPEN_LIMIT),
      shortcutReopensFirst:
        reopenable !== null &&
        reopenable.kind === closed[0]?.kind &&
        reopenable.targetId === closed[0].targetId
    }
  }, [tabs, closedStack, reopenable])
}
