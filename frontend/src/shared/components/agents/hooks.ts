// Sprint 20 — /agents 数据层：TanStack Query 包装 report:* IPC + 响应式 useNarrow。
import { useEffect, useMemo, useState } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { useMailApi } from '@shared/hooks/useMailApi'
import { resolveApiBaseUrl } from '@shared/hooks/useLlmModels'
import { qk } from '@shared/lib/queryKeys'
import { isSessionUnread } from '@shared/lib/chatUnread'
import { commitDeferredFor, useDeferredHidden } from '@shared/lib/deferredCommit'
import { isJobRunItem, isRunLogItem } from '@shared/lib/agentRunItems'
import { useEventsStatusStore } from '@shared/state/eventsStatus'
import { AGENT_HIDE_SCOPE, REPORT_HIDE_SCOPE } from './hideScope'
import {
  GENERATING_POLL_MS,
  isReportGenerating,
  RUN_NOW_KEY,
  useLatestReportQuery
} from './reportRuns'
import type {
  AgentRunHistoryItem,
  AgentRunLogItem,
  AgentRunPendingCount,
  AgentRunStep,
  AgentRunToolOptions,
  ChatOpennessFlags,
  ChatSessionListItem,
  ConnectorSummary,
  EnrichedEmailMeta,
  ProjectProgressRunItem,
  ReportAgentConfig,
  ReportAgentCreateInput,
  ReportCadence,
  ReportConfigPatch,
  ReportDetail,
  ReportListItem,
  ReportRunResult
} from '@shared/api/types'

const EMPTY_PENDING_COUNT: AgentRunPendingCount = { total: 0, byAgent: {} }
const EMPTY_UNREAD_COUNT = { total: 0, byAgent: {} as Record<string, number> }

const LIST_KEY = qk.report.list()
const CONFIG_KEY = qk.report.config()
// codex MEDIUM-2 — prefix of every per-agent latest-report query (['report','latest',agentId]);
// the paginated LIST_KEY (['report','list']) does NOT cover it, so run-now busts it too.
const LATEST_KEY = ['report', 'latest'] as const
/** 每份报告全文的前缀（['report','get',id,…]）。 */
const REPORT_KEY = ['report', 'get'] as const

// task 07-21 — 报告中心列表分页大小（滚动预取，见 ReportsPage）。
const REPORT_PAGE_SIZE = 50

export function useReportList(cadence?: ReportCadence): {
  /** 已去掉撤销窗口内被删的。 */
  items: ReportListItem[]
  /** 同 cadence filter 下的总数（后端 meta.total），列表头展示 + hasMore 判断用。 */
  total: number
  isLoading: boolean
  /** 读取失败且手上没有旧数据。 */
  isError: boolean
  error: unknown
  /** 刷新失败、显示的还是旧数据时，是那份数据的取得时刻；否则 null。 */
  staleSince: number | null
  refetch: () => void
  /** 还有更多页可拉（items.length < total）。 */
  hasMore: boolean
  /** 正在拉下一页（滚动预取节流用，避免同一 tick 重复触发）。 */
  isFetchingMore: boolean
  /** 拉下一页（offset = 已加载条数）。hasMore=false / 拉取中时调用是 no-op。 */
  fetchMore: () => void
} {
  const api = useMailApi()
  const q = useInfiniteQuery({
    queryKey: qk.report.listCadence(cadence ?? 'all'),
    queryFn: ({ pageParam }) =>
      api.report.list({ cadence, limit: REPORT_PAGE_SIZE, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) => {
      const loaded = allPages.reduce((n, p) => n + p.items.length, 0)
      return loaded < lastPage.total ? loaded : undefined
    },
    refetchOnWindowFocus: true,
    refetchInterval: (query) =>
      query.state.data?.pages.some((p) => p.items.some((item) => isReportGenerating(item)))
        ? GENERATING_POLL_MS
        : false
  })
  const hidden = useDeferredHidden(REPORT_HIDE_SCOPE)
  const loaded = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data])
  const items = useMemo(
    () => (hidden.size === 0 ? loaded : loaded.filter((item) => !hidden.has(item.id))),
    [loaded, hidden]
  )
  const total =
    (q.data?.pages[q.data.pages.length - 1]?.total ?? 0) - (loaded.length - items.length)
  return {
    items,
    total,
    isLoading: q.isLoading,
    isError: q.isLoadingError,
    error: q.error,
    staleSince: q.isRefetchError ? q.dataUpdatedAt : null,
    refetch: () => void q.refetch(),
    hasMore: q.hasNextPage ?? false,
    isFetchingMore: q.isFetchingNextPage,
    fetchMore: () => void q.fetchNextPage()
  }
}

/** codex MEDIUM-2 — the single most-recent report for ONE agent, via the list endpoint's agentId
 *  filter + limit:1 (report_date DESC). Reliable regardless of the paginated全部-list first page:
 *  a low-frequency report agent whose latest report fell past the first 50 rows used to render
 *  "no report" on its card. Cheap (report agents number in the single digits) + React Query cached;
 *  invalidated on run-now / delete via the LATEST_KEY prefix (see useRunNow). */
export function useLatestReport(agentId: string): ReportListItem | null {
  return useLatestReportQuery(agentId).data ?? null
}

/** 一份报告的全文。手里有列表行时传 `version`（行的生成时刻）：报告重做之后正文跟着重取。生成中
 *  传 `enabled: false`，那时取到的正文是空的。 */
export function useReport(
  reportId: string | null,
  opts: { version?: string | number; enabled?: boolean } = {}
): {
  report: ReportDetail | null
  isLoading: boolean
  /** 读取失败且手上没有旧数据。报告不存在不算失败，`report` 为 null。 */
  isError: boolean
  error: unknown
  refetch: () => void
} {
  const api = useMailApi()
  const { version, enabled = true } = opts
  const key = qk.report.get(reportId)
  const q = useQuery({
    queryKey: version === undefined ? key : [...key, version],
    queryFn: () => (reportId ? api.report.get(reportId) : Promise.resolve(null)),
    enabled: enabled && !!reportId,
    refetchInterval: (query) => (isReportGenerating(query.state.data) ? GENERATING_POLL_MS : false)
  })
  return {
    report: q.data ?? null,
    isLoading: q.isLoading,
    isError: q.isLoadingError,
    error: q.error,
    refetch: () => void q.refetch()
  }
}

/** 稳定空清单：查询未就绪时恒返同一引用，消费方的 useMemo / useEffect 才不会每次渲染都重跑。 */
const EMPTY_AGENTS: ReportAgentConfig[] = []
const EMPTY_REPORTS: ReportListItem[] = []

export function useReportConfig(): {
  agents: ReportAgentConfig[]
  isLoading: boolean
  /** 读取失败且手上没有旧数据。有旧数据时照常显示旧的，不算失败。 */
  isError: boolean
  refetch: () => void
} {
  const api = useMailApi()
  const q = useQuery({ queryKey: CONFIG_KEY, queryFn: () => api.report.getConfig() })
  const hidden = useDeferredHidden(AGENT_HIDE_SCOPE)
  const agents = useMemo(() => {
    const rows = q.data ?? EMPTY_AGENTS
    return hidden.size === 0 ? rows : rows.filter((agent) => !hidden.has(agent.id))
  }, [q.data, hidden])
  return {
    agents,
    isLoading: q.isLoading,
    isError: q.isLoadingError,
    refetch: () => void q.refetch()
  }
}

export function useRunNow(): {
  run: (
    agentId: string,
    opts?: { cadence?: ReportCadence; type?: string }
  ) => Promise<ReportRunResult>
  isRunning: boolean
} {
  const api = useMailApi()
  const qc = useQueryClient()
  const mut = useMutation({
    mutationKey: RUN_NOW_KEY,
    mutationFn: ({
      agentId,
      cadence,
      type
    }: {
      agentId: string
      cadence?: ReportCadence
      type?: string
    }) => api.report.runNow(agentId, { cadence, type }),
    // 失败也要刷：请求断了，后端可能还在接着生成。
    // 等报告重拉完才算结束：否则「正在生成」先消失，旧正文会闪一下。
    onSettled: async () => {
      // S5：custom agent run-now enqueue 后刷新 run 历史（前缀匹配 ['agent-runs', ...]）。
      void qc.invalidateQueries({ queryKey: qk.agentRuns.all() })
      await Promise.all(
        [LIST_KEY, LATEST_KEY, REPORT_KEY].map((queryKey) => qc.invalidateQueries({ queryKey }))
      )
    }
  })
  return {
    run: (agentId, opts) => mut.mutateAsync({ agentId, cadence: opts?.cadence, type: opts?.type }),
    isRunning: mut.isPending
  }
}

/** F4b — 新建一行 agent（search agent 用，type='search'）。成功后 invalidate
 *  getConfig 查询，让团队清单 + 命令面板 runSearchAgent 取到新行。 */
export function useCreateAgent(): {
  create: (input: ReportAgentCreateInput) => Promise<ReportAgentConfig>
  isCreating: boolean
} {
  const api = useMailApi()
  const qc = useQueryClient()
  const mut = useMutation({
    // 失败由调用方在表单里就地显示，不需要全局兜底再弹一条提示。
    meta: { skipErrorFallback: true },
    mutationFn: async (input: ReportAgentCreateInput) => {
      // id 由名称得出：删掉之后马上重建同名的，到期的删除会把新建的这个也删掉。
      await commitDeferredFor(AGENT_HIDE_SCOPE, input.id)
      return api.report.createAgent(input)
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: CONFIG_KEY })
    }
  })
  return { create: (input) => mut.mutateAsync(input), isCreating: mut.isPending }
}

export function useSetConfig(): {
  save: (agentId: string, patch: ReportConfigPatch) => Promise<ReportAgentConfig>
  isSaving: boolean
} {
  const api = useMailApi()
  const qc = useQueryClient()
  const mut = useMutation({
    // 失败由调用方在表单里就地显示，不需要全局兜底再弹一条提示。
    meta: { skipErrorFallback: true },
    mutationFn: ({ agentId, patch }: { agentId: string; patch: ReportConfigPatch }) =>
      api.report.setConfig(agentId, patch),
    onSuccess: (row, { agentId, patch }) => {
      // 重拉完成之前就把存下的这一行写进缓存：设置页拿缓存里的配置拼整列覆写的补丁，
      // 读到旧值会把刚收回的授权又写回去。启用开关另有乐观值，没写它就不动。
      qc.setQueryData<ReportAgentConfig[]>(CONFIG_KEY, (rows) =>
        rows?.map((current) =>
          current.id === agentId
            ? { ...current, ...row, enabled: 'enabled' in patch ? row.enabled : current.enabled }
            : current
        )
      )
      void qc.invalidateQueries({ queryKey: CONFIG_KEY })
    }
  })
  return {
    save: (agentId, patch) => mut.mutateAsync({ agentId, patch }),
    isSaving: mut.isPending
  }
}

/** KOS（Gbrain）是否已配好（KOS_MCP_BASE + OAuth creds）→ 决定是否展示「Gbrain
 *  知识库增强」配置项。未配好返回 false（隐藏该项）。复用 chat:kosAvailable IPC，
 *  Query 缓存去重（与 MessageList 的保存按钮同一信号）。 */
export function useKosAvailable(): boolean {
  const api = useMailApi()
  const q = useQuery({
    queryKey: qk.chat.kosAvailable(),
    queryFn: () => api.chat.kosAvailable(),
    staleTime: Infinity
  })
  return q.data ?? false
}

/** S5 — /chat/config.customAgentsEnabled（MAILAGENT_CUSTOM_AGENTS_ENABLED，默认 ON）。
 *  镜像 fetchSkillInstallEnabled 先例：未配 / 不可达 → false（隐藏 custom 入口，字节级同现状）。 */
async function fetchCustomAgentsEnabled(): Promise<boolean> {
  try {
    const resp = await fetch(`${resolveApiBaseUrl()}/chat/config`, { credentials: 'include' })
    if (!resp.ok) return false
    const body = (await resp.json()) as { data?: { customAgentsEnabled?: unknown } }
    return body?.data?.customAgentsEnabled === true
  } catch {
    return false
  }
}

/** R3 (task 07-05) — /chat/config 开放性 flag 分面。与 fetchCustomAgentsEnabled 的
 *  false-on-failure 不同：这里区分 false（字段明确 off → 控件禁用 + 提示）与 undefined
 *  （旧后端无字段 / 不可达 → 按现状渲染不禁用），故失败/缺字段一律回 undefined。 */
async function fetchOpennessFlags(): Promise<ChatOpennessFlags> {
  try {
    const resp = await fetch(`${resolveApiBaseUrl()}/chat/config`, { credentials: 'include' })
    if (!resp.ok) return {}
    const body = (await resp.json()) as { data?: Record<string, unknown> }
    const pick = (key: string): boolean | undefined =>
      typeof body?.data?.[key] === 'boolean' ? (body.data[key] as boolean) : undefined
    return {
      sessionToolsEnabled: pick('sessionToolsEnabled'),
      configToolsEnabled: pick('configToolsEnabled'),
      webToolsEnabled: pick('webToolsEnabled'),
      execToolsEnabled: pick('execPolicyEnabled'),
      connectorToolsEnabled: pick('connectorToolsEnabled')
    }
  } catch {
    return {}
  }
}

export function useOpennessFlags(enabled: boolean): ChatOpennessFlags {
  const q = useQuery({
    queryKey: qk.chat.config('opennessFlags'),
    queryFn: fetchOpennessFlags,
    enabled,
    staleTime: 30_000,
    retry: false
  })
  return q.data ?? {}
}

export function useCustomAgentsEnabled(): boolean {
  const q = useQuery({
    queryKey: qk.chat.config('customAgentsEnabled'),
    queryFn: fetchCustomAgentsEnabled,
    staleTime: 30_000,
    retry: false
  })
  return q.data ?? false
}

/** /chat/config.customAgentCallEnabled（MAILAGENT_CUSTOM_AGENT_CALL，默认 ON）。
 *  renderer 只用它隐藏 @Agent 入口；gateway 是否注册工具仍由 electron main 的同名 flag 决定。 */
export function useCustomAgentCallEnabled(): boolean {
  const q = useQuery({
    queryKey: qk.chat.config('customAgentCallEnabled'),
    queryFn: async () => {
      try {
        const resp = await fetch(`${resolveApiBaseUrl()}/chat/config`, { credentials: 'include' })
        if (!resp.ok) return false
        const body = (await resp.json()) as { data?: { customAgentCallEnabled?: unknown } }
        return body?.data?.customAgentCallEnabled === true
      } catch {
        return false
      }
    },
    staleTime: 30_000,
    retry: false
  })
  return q.data ?? false
}

/** P1 — /chat/config.sessionProvenanceEnabled（MAILAGENT_SESSION_PROVENANCE，默认 ON）。
 *  该 flag 仍由 Electron main 决定 gateway 行为；renderer 只消费 serve-api 对同一 .env 的
 *  main-env-only 热读投影，避免绕过 env:get 白名单直接读取 snapshot。缺字段/不可达时隐藏未读 UI。 */
export function useSessionProvenanceEnabled(): boolean {
  const q = useQuery({
    queryKey: qk.chat.config('sessionProvenanceEnabled'),
    queryFn: async () => {
      try {
        const resp = await fetch(`${resolveApiBaseUrl()}/chat/config`, { credentials: 'include' })
        if (!resp.ok) return false
        const body = (await resp.json()) as { data?: { sessionProvenanceEnabled?: unknown } }
        return body?.data?.sessionProvenanceEnabled === true
      } catch {
        return false
      }
    },
    staleTime: 30_000,
    retry: false
  })
  return q.data ?? false
}

export function useTriggerV2Enabled(): boolean {
  const q = useQuery({
    queryKey: qk.chat.config('triggerV2Enabled'),
    queryFn: async () => {
      try {
        const resp = await fetch(`${resolveApiBaseUrl()}/chat/config`, { credentials: 'include' })
        if (!resp.ok) return false
        const body = (await resp.json()) as { data?: { triggerV2Enabled?: unknown } }
        return body?.data?.triggerV2Enabled === true
      } catch {
        return false
      }
    },
    staleTime: 15_000
  })
  return q.data === true
}

/** 日历触发开没开；undefined = 还在查或没能读取，不能当成「没开」。 */
export function useCalendarTriggerState(): boolean | undefined {
  const q = useQuery({
    queryKey: qk.chat.config('calendarTriggerEnabled'),
    queryFn: async () => {
      try {
        const resp = await fetch(`${resolveApiBaseUrl()}/chat/config`, { credentials: 'include' })
        if (!resp.ok) return null
        const body = (await resp.json()) as { data?: { calendarTriggerEnabled?: unknown } }
        return body?.data?.calendarTriggerEnabled === true
      } catch {
        return null
      }
    },
    staleTime: 15_000
  })
  return q.data ?? undefined
}

export function useCalendarTriggerEnabled(): boolean {
  return useCalendarTriggerState() === true
}

export function useAgentPluginsEnabled(): boolean {
  const q = useQuery({
    queryKey: qk.chat.config('agentPluginsEnabled'),
    queryFn: async () => {
      try {
        const resp = await fetch(`${resolveApiBaseUrl()}/chat/config`, { credentials: 'include' })
        if (!resp.ok) return false
        const body = (await resp.json()) as { data?: { agentPluginsEnabled?: unknown } }
        return body?.data?.agentPluginsEnabled === true
      } catch {
        return false
      }
    },
    staleTime: 15_000
  })
  return q.data === true
}

/** S6 W2（P5 红点链）— 全局 + per-agent 待审批（paused_pending）计数，5s 轮询。
 *  enabled=false（flag off / customAgentsEnabled=false）→ 不发请求、不轮询、恒返 {total:0,byAgent:{}}
 *  → 所有红点面字节级不渲染。读失败（flag off / 不可达）→ 服务端已守读优雅降级返 EMPTY。 */
export function useAgentPendingCount(enabled: boolean): AgentRunPendingCount {
  const api = useMailApi()
  // perf-sse-realtime R1-5: `agent.run.changed` SSE (useEventBridge 失效
  // qk.agentRuns.all() 前缀) 承担实时性, connected 时轮询降为 30s 兜底; 无桥保持 5s。
  const sseConnected = useEventsStatusStore((s) => s.status.state === 'connected')
  const q = useQuery({
    queryKey: qk.agentRuns.pendingCount(),
    queryFn: () => api.report.pendingCount(),
    enabled,
    staleTime: 4_000,
    refetchInterval: enabled ? (sseConnected ? 30_000 : 5_000) : false
  })
  return q.data ?? EMPTY_PENDING_COUNT
}

export function useAgentUnreadCount(enabled: boolean): {
  total: number
  byAgent: Record<string, number>
} {
  const api = useMailApi()
  // 同 useAgentPendingCount: agent.run.changed 事件失效 qk.chat.agentUnread(),
  // connected 时 30s 兜底。
  const sseConnected = useEventsStatusStore((s) => s.status.state === 'connected')
  const q = useQuery({
    queryKey: qk.chat.agentUnread(),
    queryFn: async () => {
      const sessions = await api.chat.listAllSessions({ includeArchived: false, origin: 'agent' })
      const byAgent: Record<string, number> = {}
      let total = 0
      for (const session of sessions) {
        if (!isSessionUnread(session) || !session.agent_id) continue
        total += 1
        byAgent[session.agent_id] = (byAgent[session.agent_id] ?? 0) + 1
      }
      return { total, byAgent }
    },
    enabled,
    staleTime: 4_000,
    refetchInterval: enabled ? (sseConnected ? 30_000 : 5_000) : false
  })
  return q.data ?? EMPTY_UNREAD_COUNT
}

/** 某个 Agent 等待批准时间最长的那次运行（记录直达用）。agentId=null → 不发请求。
 *  不用旧缓存：旧的那条可能已经批过或者过期了。 */
export function useEarliestPendingRun(agentId: string | null): {
  /** undefined = 还没查到结果；null = 没有待批准的运行，或者没能读取。 */
  jobId: number | null | undefined
} {
  const api = useMailApi()
  const q = useQuery({
    queryKey: [...qk.agentRuns.pausedPending(), agentId],
    // 后端按状态取出待审批的运行再分页，这里取一页的上限 100。
    queryFn: async () => {
      const { items } = await api.report.listRuns({
        agentId: agentId ?? undefined,
        state: 'paused_pending',
        limit: 100
      })
      return items
        .filter(isJobRunItem)
        .reduce<AgentRunHistoryItem | null>(
          (earliest, run) => (earliest && earliest.createdAt <= run.createdAt ? earliest : run),
          null
        )
    },
    enabled: agentId != null,
    staleTime: 0,
    gcTime: 0
  })
  return { jobId: q.isError ? null : q.data === undefined ? undefined : (q.data?.jobId ?? null) }
}

/** S5 — 某 custom agent 的 run 历史（listRuns）。state 由后端 derive_agent_run_state
 *  单源投影，前端只穷举渲染不推导。agentId=null → 不发请求。
 *  task 07-21 — `limit` 现作分页大小（每页条数），支持 loadMore（团队页记录列的
 *  「加载更多」按钮）；AgentRecordView 只用 runs（首页/首屏够用），不受影响。 */
export function useAgentRuns(
  agentId: string | null,
  limit = 20
): {
  runs: AgentRunHistoryItem[]
  /** 08-31 — 同一聚合里的 agent_run_log 行（报告 / 画像 / 项目周报的过程台账）。 */
  runLogs: AgentRunLogItem[]
  isLoading: boolean
  isFetching: boolean
  /** 最近一次读取（含「加载更多」）失败。已经取到的行仍在 runs / runLogs 里。 */
  isError: boolean
  refetch: () => void
  total: number
  hasMore: boolean
  isLoadingMore: boolean
  loadMore: () => void
} {
  const api = useMailApi()
  const q = useInfiniteQuery({
    queryKey: qk.agentRuns.list(agentId, limit),
    queryFn: ({ pageParam }) =>
      api.report.listRuns({ agentId: agentId ?? undefined, limit, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) => {
      const loaded = allPages.reduce((n, p) => n + p.items.length, 0)
      return loaded < lastPage.total ? loaded : undefined
    },
    enabled: agentId != null
  })
  const items = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data])
  // 🔴 两种台账在一个聚合里返回，这里就地分开：既有 6 个消费方（today / 运行历史区 /
  // 状态徽标 / 日历 …）只认 async_jobs run 行，让它们看到 run_log 行就要各自再判一次 kind。
  const runs = useMemo(() => items.filter(isJobRunItem), [items])
  const runLogs = useMemo(() => items.filter(isRunLogItem), [items])
  const total = q.data?.pages[q.data.pages.length - 1]?.total ?? 0
  return {
    runs,
    runLogs,
    isLoading: q.isLoading,
    isFetching: q.isFetching,
    isError: q.isError,
    refetch: () => void q.refetch(),
    total,
    hasMore: q.hasNextPage ?? false,
    isLoadingMore: q.isFetchingNextPage,
    loadMore: () => void q.fetchNextPage()
  }
}

/** 08-31 — 一次 run_log 执行的过程节点（transcript 合成源）。runLogId=null → 不发请求。 */
export function useRunLogSteps(runLogId: number | null): {
  steps: AgentRunStep[]
  isLoading: boolean
  isError: boolean
  refetch: () => void
} {
  const api = useMailApi()
  const q = useQuery({
    queryKey: qk.agentRuns.runLogSteps(runLogId ?? -1),
    queryFn: () => api.report.runLogSteps(runLogId as number),
    enabled: runLogId != null,
    staleTime: 10_000
  })
  return {
    steps: q.data ?? [],
    isLoading: q.isLoading,
    isError: q.isLoadingError,
    refetch: () => void q.refetch()
  }
}

/** P4a 团队页 — 记录列时间线的会话源：origin='agent'（headless run 会话）+ origin='team'
 *  （P4b 起：人以 agent 身份开的交互式会话，落 origin='team' 而非 'agent'，两条查询合并）。
 *  agent 支与 ChatsTab 的内联 `[...qk.chat.allSessions(), 'agent']` 同 key（共享缓存）；
 *  per-member 过滤在 mergeMemberTimeline（exact agent_id 匹配 + 显式排除 matter:* 命名空间）。 */
export function useAgentOriginSessions(enabled: boolean): {
  sessions: ChatSessionListItem[]
  isLoading: boolean
  isError: boolean
  refetch: () => void
} {
  const api = useMailApi()
  const agentQ = useQuery({
    queryKey: qk.chat.agentOriginSessions(),
    queryFn: () => api.chat.listAllSessions({ origin: 'agent' }),
    enabled,
    staleTime: 10_000
  })
  const teamQ = useQuery({
    queryKey: qk.chat.teamOriginSessions(),
    queryFn: () => api.chat.listAllSessions({ origin: 'team' }),
    enabled,
    staleTime: 10_000
  })
  const sessions = useMemo(
    () => [...(agentQ.data ?? []), ...(teamQ.data ?? [])],
    [agentQ.data, teamQ.data]
  )
  return {
    sessions,
    isLoading: agentQ.isLoading || teamQ.isLoading,
    isError: agentQ.isError || teamQ.isError,
    refetch: () => {
      for (const q of [agentQ, teamQ]) if (q.isError) void q.refetch()
    }
  }
}

/** 09-02 misc05 团队页 —「事项跟进」成员的记录列会话源：`anchor_type='matter'` 的**交互**会话。
 *
 *  🔴 过滤在服务端（`anchorType='matter'`）：拉全量再前端筛会让事项会话多起来时被那 300 条
 *  上限挤掉 —— 列表少一半却仍是 200。
 *  🔴 只拉 `origin='interactive'`：事项域的 headless run 会话**同样**锚在 matter 上
 *  （gateway `createAgentSession` 的 `anchor:{type:'matter'}`），但它们有好几种 kind ——
 *  跟进 / 创建带调研 / 行动项派发 —— 会话行上分不出来，一并塞进「事项跟进」就是张冠李戴。
 *  它们的归宿仍是那件事页面的 run 时间线（记录面顶部的说明指向那里）。 */
export function useMatterAnchoredSessions(enabled: boolean): {
  sessions: ChatSessionListItem[]
  isLoading: boolean
  isError: boolean
  refetch: () => void
} {
  const api = useMailApi()
  const q = useQuery({
    queryKey: qk.chat.matterAnchoredSessions(),
    queryFn: () => api.chat.listAllSessions({ origin: 'interactive', anchorType: 'matter' }),
    enabled,
    staleTime: 10_000
  })
  return {
    sessions: q.data ?? [],
    isLoading: q.isLoading,
    isError: q.isError,
    refetch: () => void q.refetch()
  }
}

/** P4a 团队页 — 某报告 agent 的最近 N 份报告（记录列时间线的 report 源）。
 *  r8 §A.0 当时的事实是「报告本身即记录，无过程 transcript」；08-31 起报告 agent 也写
 *  `agent_run_log`（有 transcript），所以这一条只剩**产物**语义 —— 有对应 run_log 的产物行
 *  由 `mergeMemberTimeline` 按 `reportId` 去重掉，剩下的是没有过程台账的老报告。 */
export function useAgentReports(
  agentId: string | null,
  limit = 30,
  /** 正在运行：后端刚写下「生成中」那一行时列表还不知道，要接着拉。 */
  running = false
): { reports: ReportListItem[]; isLoading: boolean; isError: boolean; refetch: () => void } {
  const api = useMailApi()
  const q = useQuery({
    queryKey: qk.report.listByAgent(agentId ?? '', limit),
    queryFn: async () => {
      const { items } = await api.report.list({ agentId: agentId ?? undefined, limit })
      return items
    },
    enabled: agentId != null,
    staleTime: 10_000,
    refetchInterval: (query) =>
      running || query.state.data?.some((item) => isReportGenerating(item))
        ? GENERATING_POLL_MS
        : false
  })
  const hidden = useDeferredHidden(REPORT_HIDE_SCOPE)
  const reports = useMemo(
    () => (q.data ?? EMPTY_REPORTS).filter((item) => !hidden.has(item.id)),
    [q.data, hidden]
  )
  return {
    reports,
    isLoading: q.isLoading,
    isError: q.isError,
    refetch: () => void q.refetch()
  }
}

/** P4a 团队页 — AI 邮件预处理的执行面：最近被分类过的邮件（listEnriched 投影，客户端
 *  过滤出带 AI 字段的行）。llm_processing 没有「一次预处理批」的概念（r8 §A.0），
 *  per-邮件逐封列就是它的真实形状；无 per-邮件耗时可显（该列不在 listEnriched 投影里，
 *  不硬凑）。 */
export function useRecentPreprocessedEmails(
  enabled: boolean,
  limit = 30
): { emails: EnrichedEmailMeta[]; isLoading: boolean; isError: boolean; refetch: () => void } {
  const api = useMailApi()
  const q = useQuery({
    queryKey: qk.team.preprocessRecent(limit),
    queryFn: async () => {
      // 多拉一些再过滤：近期邮件里未分类（LLM 关闭/跳过）的行不进执行面。
      // 🔴 判据首选 `llm_status`（有 llm_processing 行 = 跑过一次预处理）——只看 labels
      // 派生字段会把 **status='failed' 的行整批滤掉**（失败的行没有 labels），失败的
      // 预处理在团队页里因此根本看不见（r10 §0）。labels 那一支保留作降级：老后端不返
      // llm_status，只留新判据会让整个执行面空掉。
      const rows = await api.email.listEnriched({ limit: limit * 3 })
      return rows
        .filter(
          (r) =>
            r.llm_status != null ||
            r.ai_priority != null ||
            r.ai_action != null ||
            r.ai_category != null
        )
        .slice(0, limit)
    },
    enabled,
    staleTime: 30_000
  })
  return {
    emails: q.data ?? [],
    isLoading: q.isLoading,
    isError: q.isError,
    refetch: () => void q.refetch()
  }
}

/** R5 (task 07-05) — 项目周报同步执行历史（projectProgressRuns）。
 *  自有 status 词表（processing/completed/failed/skipped，非 custom agent 的 9 值域）。
 *  enabled=false（抽屉未开）→ 不发请求。抽屉每次打开时 refetchOnMount 取最新。 */
export function useProjectProgressRuns(
  enabled: boolean,
  limit = 20
): {
  runs: ProjectProgressRunItem[]
  isLoading: boolean
  isError: boolean
  refetch: () => void
} {
  const api = useMailApi()
  const q = useQuery({
    queryKey: qk.projectProgressRuns(limit),
    queryFn: () => api.report.projectProgressRuns(limit),
    enabled,
    staleTime: 4_000
  })
  return {
    runs: q.data ?? [],
    isLoading: q.isLoading,
    isError: q.isError,
    refetch: () => void q.refetch()
  }
}

// 稳定空清单单例：q.data 未就绪时恒返同一引用，避免消费方 useEffect 依赖 options.defaults
// 时因新数组引用每渲染都触发（→ 无限 setState 循环）。
const EMPTY_TOOL_OPTIONS: AgentRunToolOptions = { tools: [], defaults: [] }

/** S5 — custom agent allowed_tools 可选清单（后端权威投影，前端不硬编码工具名）。
 *  enabled=false（flag off / 抽屉未开）→ 不发请求；失败返 EMPTY_TOOL_OPTIONS，`error` 带原因。 */
export function useToolOptions(enabled: boolean): {
  options: AgentRunToolOptions
  isLoading: boolean
  error: unknown
  refetch: () => void
} {
  const api = useMailApi()
  const q = useQuery({
    queryKey: qk.agentRuns.toolOptions(),
    queryFn: () => api.report.toolOptions(),
    enabled,
    staleTime: 60_000
  })
  return {
    options: q.data ?? EMPTY_TOOL_OPTIONS,
    isLoading: q.isLoading,
    error: q.error,
    refetch: () => void q.refetch()
  }
}

// PR4 T3 — connector 行集合的稳定空单例（镜像 EMPTY_TOOL_OPTIONS 的引用稳定纪律）。
const EMPTY_CONNECTORS: ConnectorSummary[] = []

/** MCP connector PR4 T3 — 第七「外部服务」能力卡的行数据源（GET /api/connector 全集）。
 *  enabled=false（抽屉未开）→ 不发请求；失败降级空数组（卡内只剩存量 grant 行 / 空态），
 *  🔴 但**不触碰 grant state** —— 行不可见时已配授权仍以抽屉 state 为准物化，绝不静默丢。 */
export function useConnectorOptions(enabled: boolean): ConnectorSummary[] {
  const api = useMailApi()
  const q = useQuery({
    queryKey: qk.connectors(),
    queryFn: () => api.connector.list(),
    enabled,
    staleTime: 30_000,
    retry: false
  })
  return q.data ?? EMPTY_CONNECTORS
}

/** 窄屏（< 780px）→ 报告/会话用单栏 + 返回栈（移植自设计稿 useNarrow）。 */
export function useNarrow(breakpoint = 780): boolean {
  const [narrow, setNarrow] = useState(() => window.innerWidth < breakpoint)
  useEffect(() => {
    const on = (): void => setNarrow(window.innerWidth < breakpoint)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [breakpoint])
  return narrow
}
