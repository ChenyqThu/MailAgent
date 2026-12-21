// 今日页五节的取数层（task 08-27 P4c）。
//
// 五节的源**有意分散**（design §十「一次算出来」的显式偏离，理由在
// `src/today/aggregate.py` 的模块 docstring）：
//
//   decide / due —— `useDecisionQueue({})`（决策读模型，和牌堆读同一份缓存）
//   meet         —— `useCalendarAgenda()` 收窄到当天窗口（既有 hook / 既有 key）
//   reply        —— `GET /api/today`（唯一新端点：没有能按 ai_action 过滤的读面，
//                    且「已回」判定要跨线程全历史）
//   out          —— `useTodayData()` 的运行和派发 + `GET /api/reports` 当天生成的那几份
//                    （🔴 `agent_run_log` 行**不在**里面：`useTodayData` 用 `isJobRunItem`
//                     把它们滤掉了，那是执行台账 lane 的取向。要不要让今日页也认那一档
//                     是独立一题，本批不顺手扩。）
//
// 🔴 **二级栏与主区读同一份 `sections`**：计数写在 `TodaySectionView.count` 上，两处
// 都从这个 hook 拿。各算一遍必然漂开（一处算了过滤、一处没算）。
//
// reply 的实时性：`events.ts` 里没有「某封邮件的 ai_action 变了」这样一条事件，最接近的
// 是 `llm.success`（分类落库）与 `email.new` / `email.synced`（新信到达 / 状态回填）——
// 这一节的进出正是由这三件事驱动的，所以在 `useEventBridge` 挂了一条定向失效。断线时
// 另有 90s staleTime + 窗口聚焦 refetch 兜底。

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import {
  localOlsonTz,
  useCalendarAgenda
} from '@shared/components/calendar/hooks/useCalendarAgenda'
import { useMailApi } from '@shared/hooks/useMailApi'
import { ageLabel } from '@shared/lib/ageLabel'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { REPORT_HIDE_SCOPE } from '@shared/components/agents/hideScope'
import { useDecisionQueue } from '@shared/decisions/useDecisionQueue'
import type { AgendaEntry, TodayData as TodayApiData } from '@shared/api/types'
import type { TeamsAttentionItemDto } from '@shared/api/teams'
import { TODAY_SECTIONS, type TodaySectionId } from '@shared/state/today-section'

import {
  buildDueItems,
  buildMeetItems,
  buildReplyItems,
  buildReportItems,
  buildTeamsAttentionReplyItems,
  buildTodaySections,
  type TodaySectionBuildContext,
  type TodaySectionView
} from './todaySections'
import { useTodayData } from './useTodayData'

/** 报告一屏拉多少份。当天生成的报告个位数就到头了；再多也只是白拉。 */
const TODAY_REPORT_LIMIT = 20

/** 只有 mail 源进「今天的会」——事项截止归 due 节、agent 排程归 out 节，
 *  同一件事不该在两节各出现一次。 */
const MEET_SOURCES = { mail: true, matter: false, agent: false } as const

const EMPTY_TODAY: TodayApiData = { reply: [], nextHardPoint: null }

/** 本地日界（`[今天 00:00, 明天 00:00)`）。 */
export function localDayWindow(nowMs: number): { startMs: number; endMs: number } {
  const start = new Date(nowMs)
  start.setHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  return { startMs: start.getTime(), endMs: end.getTime() }
}

export interface TodaySectionsData {
  sections: TodaySectionView[]
  byId: Record<TodaySectionId, TodaySectionView>
  /** 今天剩下的最早一条日程。🔴 「硬」没有字段 —— 后端用「最早一条」近似（见端点注释）。 */
  nextHardPoint: AgendaEntry | null
  /** 「在那之前有几件必须拍板」= 牌堆里不是建议卡的卡数（读模型契约 R-35、阶段 2 契约 9.3）。decide 节的计数仍包含建议卡。 */
  pendingDecisions: number
  isPending: boolean
  /** 有节没读出来（= `failed` 非空）。 */
  isError: boolean
  /** 读失败的节，按节序。 */
  failed: TodaySectionId[]
  nowMs: number
  refreshRuns(): void
  /** 只重拉处于失败态的那几路。 */
  reloadFailed(): void
}

export function useTodaySections(): TodaySectionsData {
  const { t, i18n } = useTranslation()
  const api = useMailApi()
  const base = useTodayData()
  const decisions = useDecisionQueue({})
  const nowMs = base.nowMs
  const tz = localOlsonTz()

  // 日界随 nowMs 走（`useTodayData` 的统一基准）—— 逐处各读一次 Date.now() 会让
  // 窗口与相对时间用两个不同的 now。
  const window = useMemo(() => localDayWindow(nowMs), [nowMs])
  const fromIso = useMemo(() => new Date(window.startMs).toISOString(), [window.startMs])
  const toIso = useMemo(() => new Date(window.endMs).toISOString(), [window.endMs])

  const agenda = useCalendarAgenda({ fromIso, toIso }, MEET_SOURCES)

  const today = useQuery({
    queryKey: qk.today.aggregate(tz, window.startMs),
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

  // 刚删、还在撤销窗口里的报告也不在这里列出。
  const deletedReports = useDeferredHidden(REPORT_HIDE_SCOPE)
  const visibleReports = useMemo(
    () => (reports.data?.items ?? []).filter((report) => !deletedReports.has(report.id)),
    [reports.data, deletedReports]
  )

  const ctx: TodaySectionBuildContext = useMemo(
    () => ({
      t,
      formatTime: (ms: number) =>
        new Date(ms).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' }),
      formatAge: (ms: number) => ageLabel(t, ms)
    }),
    [t, i18n.language]
  )

  const data = today.data ?? EMPTY_TODAY
  const teamsAttention = useMemo(
    () => (data as TodayApiData & { teamsAttention?: TeamsAttentionItemDto[] }).teamsAttention ?? [],
    [data]
  )

  const sections = useMemo(
    () =>
      buildTodaySections(
        {
          groups: base.groups,
          meet: buildMeetItems(agenda.data ?? [], nowMs, ctx),
          reply: [
            ...buildReplyItems(data.reply, t),
            ...buildTeamsAttentionReplyItems(teamsAttention, nowMs, t)
          ],
          reports: buildReportItems(visibleReports, window, ctx),
          due: buildDueItems(decisions.cards, nowMs, ctx),
          decideCount: decisions.cards.length
        },
        nowMs,
        ctx
      ),
    [
      base.groups,
      agenda.data,
      data.reply,
      teamsAttention,
      visibleReports,
      window,
      decisions.cards,
      nowMs,
      ctx,
      t
    ]
  )

  const byId = useMemo(
    () =>
      Object.fromEntries(sections.map((s) => [s.id, s])) as Record<
        TodaySectionId,
        TodaySectionView
      >,
    [sections]
  )

  // 数据源 → 节：决策读模型供 decide 和 due（due 整节是读模型里的临期提醒）；运行和派发
  // 供 out；报告供 out；今日端点供 reply（连带页首的硬时间点）；agenda 供 meet。
  // 决策读模型有缓存时读失败不算失败：牌堆照常显示上一份。
  const decisionsFailed = decisions.isError && decisions.data === undefined
  const failed = useMemo(() => {
    const ids = new Set<TodaySectionId>()
    if (decisionsFailed) {
      ids.add('decide')
      ids.add('due')
    }
    if (base.isError || base.runsError) ids.add('out')
    if (reports.isError) ids.add('out')
    if (today.isError) ids.add('reply')
    if (agenda.isError) ids.add('meet')
    return TODAY_SECTIONS.filter((id) => ids.has(id))
  }, [
    decisionsFailed,
    base.isError,
    base.runsError,
    reports.isError,
    today.isError,
    agenda.isError
  ])

  return {
    sections,
    byId,
    nextHardPoint: data.nextHardPoint,
    // 建议卡（kind='start'）可以不理，不算「要拍板」（阶段 2 契约 9.3）；确认关闭卡同理
    // （阶段 6 契约 3.4）
    pendingDecisions: decisions.cards.filter(
      (card) => card.kind !== 'start' && card.kind !== 'close'
    ).length,
    // 日历 / 报告 / 今日端点都是**补充**：它们还在路上时先把已有的几节铺出来，
    // 不整页转圈（首屏骨架由运行、派发和决策读模型决定）。
    isPending: base.isPending || decisions.isLoading,
    isError: failed.length > 0,
    failed,
    nowMs,
    refreshRuns: base.refreshRuns,
    reloadFailed: () => {
      base.reloadFailed()
      if (decisions.isError) decisions.refetch()
      if (today.isError) void today.refetch()
      if (agenda.isError) void agenda.refetch()
      if (reports.isError) void reports.refetch()
    }
  }
}
