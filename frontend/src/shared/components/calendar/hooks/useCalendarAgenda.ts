// task 08-27 P3 —— 三源聚合 hook (GET /api/calendar/agenda)。
//
// 消费面: 月 / 日 / 周 / 日程四视图 + 二级栏日历源树的成员聚合; recurring 视图
// 仍走旧 useCalendarEventsInWindow (它列的是 RRULE 系列, 不是时间窗口)。
//
// 组级开关 (sources) 与成员级排除集 (excluded) 都在客户端过滤:
// queryKey 不含它们, 切勾选不重发请求, 各视图与二级栏日历源树共享同一窗口缓存
// (源树刻意不传这两个参 —— 它要列的是全部成员, 被排除的那条也得留在树上才能
// 再勾回来)。tz 进 queryKey (后端按 Olson 名展开 matter/agent 的"天", 换时区
// 语义不同)。

import { useQuery, keepPreviousData } from '@tanstack/react-query'
import { useMemo, useState } from 'react'

import type { AgendaEntry, AgendaSource } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { usePendingCalendarCreates } from '@shared/state/calendar-pending-creates'
import { useCalendarTimeOverrides } from '@shared/state/calendar-time-override'
import type { CalendarMemberExclusions } from '@shared/state/calendar-view'

import { filterAgendaByMembers } from '../lib/calendar-filter'
import { filterAgendaBySources } from '../lib/monthGrid'
import {
  CALENDAR_HIDE_SCOPE,
  dropDeletedEntries,
  overlayEntries,
  withPendingCreates
} from '../lib/pendingWrites'

/** 本机 Olson 时区名 (module-level 求值一次; 会话内换系统时区不追)。 */
export function localOlsonTz(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** 60s ± 15s jitter — 同 useCalendarEventsInWindow 的 thundering-herd 处理。 */
function useJitteredInterval(baseMs: number, jitterMs: number): number {
  const [v] = useState(() => baseMs + Math.floor(Math.random() * 2 * jitterMs) - jitterMs)
  return v
}

export function useCalendarAgenda(
  opts: { fromIso: string; toIso: string },
  sources?: Readonly<Record<AgendaSource, boolean>>,
  enabled = true,
  /** 成员级排除集 (二级栏日历源树 / 「按日历筛选」下拉的同一份状态)。 */
  excluded?: CalendarMemberExclusions
): {
  data: AgendaEntry[] | undefined
  /** 这个窗口里被组开关和成员勾选藏起来的条数。空视图要据此说「被筛掉了」而不是「没有日程」。 */
  hiddenCount: number
  isLoading: boolean
  isFetching: boolean
  /** 显示的还是上一个窗口的数据 (keepPreviousData)。 */
  isPlaceholderData: boolean
  isError: boolean
  error: unknown
  /** 手里这份数据的取得时刻 (epoch 毫秒)。 */
  dataUpdatedAt: number
  refetch: () => void
} {
  const mailApi = useMailApi()
  const tz = localOlsonTz()
  const refetchIntervalMs = useJitteredInterval(60_000, 15_000)
  const q = useQuery({
    enabled,
    queryKey: [...qk.calendar.agenda(), opts.fromIso, opts.toIso, tz],
    queryFn: () => mailApi.calendar.agenda({ fromIso: opts.fromIso, toIso: opts.toIso, tz }),
    staleTime: 60_000,
    // 切月时旧窗口留屏直到新数据 ready (与 events hook 同语义)。
    placeholderData: keepPreviousData,
    refetchInterval: refetchIntervalMs,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true
  })
  // 删除中的不显示, 刚改过的显示新值, 刚新建的先显示 —— 本地数据要等删除提交 / 下一轮同步才追上。
  const hidden = useDeferredHidden(CALENDAR_HIDE_SCOPE)
  const overrides = useCalendarTimeOverrides((s) => s.overrides)
  const creates = usePendingCalendarCreates((s) => s.creates)
  const { fromIso, toIso } = opts
  const { data, hiddenCount } = useMemo(() => {
    if (!q.data) return { data: undefined, hiddenCount: 0 }
    const all = withPendingCreates(
      overlayEntries(dropDeletedEntries(q.data, hidden), overrides),
      creates,
      { fromIso, toIso }
    )
    const shown = filterAgendaByMembers(filterAgendaBySources(all, sources), excluded)
    return { data: shown, hiddenCount: all.length - shown.length }
  }, [q.data, hidden, overrides, creates, fromIso, toIso, sources, excluded])
  return {
    data,
    hiddenCount,
    isLoading: q.isLoading,
    isFetching: q.isFetching,
    isPlaceholderData: q.isPlaceholderData,
    isError: q.isError,
    error: q.error,
    dataUpdatedAt: q.dataUpdatedAt,
    refetch: () => void q.refetch()
  }
}
