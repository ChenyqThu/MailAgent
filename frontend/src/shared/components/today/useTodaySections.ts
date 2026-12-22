// 今日页各节的取数层。源有意分散（理由在 `src/today/aggregate.py` 的模块 docstring）：
//
//   decide —— `useDecisionQueue({})`（决策读模型，和牌堆读同一份缓存）
//   reply  —— `GET /api/today`（没有能按 ai_action 过滤的读面，且「已回」判定要跨线程全历史）
//   doing  —— `useTodayData()` 的运行和派发
//   done   —— `/assistant/activity` 的 done + 今天跑完的运行 + `GET /api/reports` 今天生成的
//   next   —— `useCalendarAgenda()` 收窄到当天窗口 + 决策读模型里的临期提醒
//
// reply 的实时性：`events.ts` 里没有「某封邮件的 ai_action 变了」这样一条事件，最接近的
// 是 `llm.success`（分类落库）与 `email.new` / `email.synced`（新信到达 / 状态回填）——
// 这一节的进出正是由这三件事驱动的，所以在 `useEventBridge` 挂了一条定向失效。断线时
// 另有 90s staleTime + 窗口聚焦 refetch 兜底。

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { getAssistantActivity } from '@shared/api/assistant'
import type { TeamsAttentionItemDto } from '@shared/api/teams'
import type { TodayData as TodayApiData } from '@shared/api/types'
import { REPORT_HIDE_SCOPE } from '@shared/components/agents/hideScope'
import {
  localOlsonTz,
  useCalendarAgenda
} from '@shared/components/calendar/hooks/useCalendarAgenda'
import { useDecisionQueue } from '@shared/decisions/useDecisionQueue'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { TODAY_SECTIONS, type TodaySectionId } from '@shared/state/today-section'

import { buildDoneRows, type TodayDoneRow } from './todayDoneRows'
import { TODAY_REPLY_HIDE_SCOPE } from './replyHide'
import type { TodayGroup, TodayRunItem } from './todayGroups'
import type { TodayLooked, TodayMeetings } from './todayLooked'
import {
  buildNextRows,
  buildReplyItems,
  buildTeamsAttentionReplyItems,
  meetingsLeft,
  type TodayNextRow,
  type TodaySectionItem
} from './todaySections'
import { withoutDismissed } from './useReplyDismiss'
import { useTodayData } from './useTodayData'

/** 报告一屏拉多少份。当天生成的报告个位数就到头了；再多也只是白拉。 */
const TODAY_REPORT_LIMIT = 20

/** 只取邮箱日历源：事项截止由提醒卡给，agent 排程归「正在做」，同一件事不出现两遍。 */
const MEET_SOURCES = { mail: true, matter: false, agent: false } as const

const EMPTY_TODAY: TodayApiData = { reply: [], nextHardPoint: null }

export interface TodaySectionsData {
  reply: TodaySectionItem[]
  /** 进行中和需要留意的两组。 */
  doing: TodayGroup[]
  done: TodayDoneRow[]
  next: TodayNextRow[]
  /** 每一节有几条；「需要我」是牌堆的卡数。 */
  counts: Record<TodaySectionId, number>
  /** 助手看过多少。`undefined` = 还没读到，`null` = 没读出来。 */
  looked: TodayLooked | null | undefined
  /** 今天的会。`null` = 日历没读出来（或还在读）。 */
  meetings: TodayMeetings | null
  /** 「在那之前有几件必须拍板」= 牌堆里不是建议卡的卡数（读模型契约 R-35、阶段 2 契约 9.3）。
   *  `counts.decide` 仍包含建议卡。 */
  pendingDecisions: number
  isPending: boolean
  /** 有节没读出来（= `failed` 非空）。 */
  isError: boolean
  /** 读失败的节，按节序。 */
  failed: TodaySectionId[]
  nowMs: number
  dayStartMs: number
  /** 只重拉处于失败态的那几路。 */
  reloadFailed(): void
}

export function useTodaySections(): TodaySectionsData {
  const { t, i18n } = useTranslation()
  const locale = i18n.language
  const api = useMailApi()
  const base = useTodayData()
  const decisions = useDecisionQueue({})
  const { nowMs, day, groups } = base
  const tz = localOlsonTz()

  const fromIso = useMemo(() => new Date(day.startMs).toISOString(), [day])
  const toIso = useMemo(() => new Date(day.endMs).toISOString(), [day])
  const agenda = useCalendarAgenda({ fromIso, toIso }, MEET_SOURCES)

  const today = useQuery({
    queryKey: qk.today.aggregate(tz, day.startMs),
    queryFn: () => api.today.get({ tz }),
    // 实时性靠 useEventBridge 的 `llm.success` / `email.*` 定向失效；这里是断线兜底。
    staleTime: 90_000,
    refetchInterval: 90_000,
    refetchOnWindowFocus: 'always'
  })

  const reports = useQuery({
    queryKey: qk.report.list(),
    queryFn: () => api.report.list({ limit: TODAY_REPORT_LIMIT }),
    refetchInterval: 90_000,
    refetchOnWindowFocus: 'always',
    staleTime: 60_000
  })

  const activity = useQuery({
    queryKey: qk.assistant.activity(),
    queryFn: getAssistantActivity,
    refetchInterval: 90_000,
    refetchOnWindowFocus: 'always',
    staleTime: 60_000
  })

  // 刚删、还在撤销窗口里的报告也不在这里列出。
  const deletedReports = useDeferredHidden(REPORT_HIDE_SCOPE)
  const visibleReports = useMemo(
    () => (reports.data?.items ?? []).filter((report) => !deletedReports.has(report.id)),
    [reports.data, deletedReports]
  )

  const data = today.data ?? EMPTY_TODAY
  const hiddenReplies = useDeferredHidden(TODAY_REPLY_HIDE_SCOPE)
  const reply = useMemo(() => {
    const teamsAttention =
      (data as TodayApiData & { teamsAttention?: TeamsAttentionItemDto[] }).teamsAttention ?? []
    return [
      ...buildReplyItems(withoutDismissed(data.reply, [...hiddenReplies].map(Number)), t),
      ...buildTeamsAttentionReplyItems(teamsAttention, nowMs, t)
    ]
  }, [data, hiddenReplies, nowMs, t])

  // 建议卡（kind='start'）可以不理，不算「要拍板」（阶段 2 契约 9.3）；确认关闭卡同理
  // （阶段 6 契约 3.4）
  const pendingDecisions = decisions.cards.filter(
    (card) => card.kind !== 'start' && card.kind !== 'close'
  ).length
  const meetingEntries = useMemo(
    () => (agenda.data ?? []).filter((entry) => entry.source === 'mail'),
    [agenda.data]
  )
  const next = useMemo(
    () =>
      buildNextRows({ meetings: meetingEntries, cards: decisions.cards, pendingDecisions }, nowMs, {
        t,
        formatTime: (ms) =>
          new Date(ms).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
      }),
    [meetingEntries, decisions.cards, pendingDecisions, nowMs, t, locale]
  )

  const doing = useMemo(() => groups.filter((group) => group.id !== 'recent'), [groups])
  const done = useMemo(
    () =>
      buildDoneRows(
        {
          done: activity.data?.done ?? [],
          runs: groups
            .flatMap((group) => (group.id === 'recent' ? group.items : []))
            .filter((item): item is TodayRunItem => item.source === 'run'),
          reports: visibleReports
        },
        day,
        t
      ),
    [activity.data, groups, visibleReports, day, t]
  )

  const looked = useMemo(
    () =>
      activity.data === undefined
        ? activity.isError
          ? null
          : undefined
        : { sinceMs: activity.data.since_ms, ...activity.data.looked },
    [activity.data, activity.isError]
  )

  // 决策读模型有缓存时读失败不算失败：牌堆照常显示上一份。
  const decisionsFailed = decisions.isError && decisions.data === undefined
  const broken: Record<TodaySectionId, boolean> = {
    decide: decisionsFailed,
    reply: today.isError,
    doing: base.isError || base.runsError,
    done: activity.isError || reports.isError || base.runsError,
    next: agenda.isError || decisionsFailed
  }
  const failed = TODAY_SECTIONS.filter((id) => broken[id])

  return {
    reply,
    doing,
    done,
    next,
    counts: {
      decide: decisions.cards.length,
      reply: reply.length,
      doing: doing.reduce((n, group) => n + group.items.length, 0),
      done: done.length,
      next: next.length
    },
    looked,
    meetings:
      agenda.data === undefined
        ? null
        : { total: meetingEntries.length, left: meetingsLeft(meetingEntries, nowMs).length },
    pendingDecisions,
    // 日历、报告、今日端点、看过多少都是**补充**：它们还在路上时先把已有的几节铺出来，
    // 不整页转圈（首屏骨架由运行、派发和决策读模型决定）。
    isPending: base.isPending || decisions.isLoading,
    isError: failed.length > 0,
    failed,
    nowMs,
    dayStartMs: day.startMs,
    reloadFailed: () => {
      base.reloadFailed()
      if (decisions.isError) decisions.refetch()
      if (today.isError) void today.refetch()
      if (agenda.isError) void agenda.refetch()
      if (reports.isError) void reports.refetch()
      if (activity.isError) void activity.refetch()
    }
  }
}
