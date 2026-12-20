import { useCallback, useMemo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { createMattersApi, createMatterChatApi } from '@shared/api/matters'
import type { MatterChatApi } from '@shared/api/matters'
import type { ReportAgentConfig } from '@shared/api/types'
import type {
  MatterAttentionListResponse,
  MatterAttentionMutationResult,
  MatterItemDispatch,
  MatterItemDispatchListResponse,
  MatterItemExecProfile,
  MattersApi,
  MatterListOptions,
  MatterListResponse,
  MatterMutationOptions,
  MatterMutationResult,
  MatterNotifyLevel,
  MatterNotifyLevelResponse,
  MatterPendingUpdatesResponse,
  MatterRunListResponse,
  MatterRunStartResult,
  MatterUpdate
} from '@shared/api/types/matter'
import { AGENT_HIDE_SCOPE } from '@shared/components/agents/hideScope'
import { resolveApiBaseUrl } from '@shared/components/settings/custom-ai/shared'
import { useAppConfig } from '@shared/hooks/useAppConfig'
import type { AppConfigFlags } from '@shared/hooks/useAppConfig'
import { useMailApi } from '@shared/hooks/useMailApi'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import type { OptimisticContext } from '@shared/hooks/useOptimisticMutation'
import { offerUndo, useDeferredHidden } from '@shared/lib/deferredCommit'
import { asWriteError } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { useEventsStatusStore } from '@shared/state/eventsStatus'

import { ATTENTION_ACTION_LABEL_KEY } from './attentionMeta'
import { attentionReasonText } from './attentionReason'
import { matterScopeParams } from './matterListQuery'
import { refreshMatter, useMatterMutation } from './matterMutation'
import { matterWriteErrorText } from './matterWriteErrorText'

export function useMattersApi(): MattersApi {
  return useMemo(() => createMattersApi(resolveApiBaseUrl()), [])
}

/** 工作台「活跃行」主列表的 options 单源 —— MattersWorkspace 的 liveList 与
 *  启动预热 (lib/startupPrefetch T2) 共用: key / queryFn / 缓存配方一体, 预热写进
 *  缓存的必然被页面首挂命中 (防「key 漂移预热了个寂寞」)。
 *  🔴 这个 key 下的缓存是 infinite 形状（`{pages, pageParams}`）：读它只能用
 *  useInfiniteQuery / prefetchInfiniteQuery，混用单页 useQuery 会互相写坏。
 *  缓存配方同 useEmailListRows (速赢包 §2): staleTime 5min + gcTime 15min, 写侧由
 *  refreshMatter / `matter.changed` SSE 精准失效, 所以可以放长。 */
export function matterLiveListOptions(api: MattersApi): MatterListPagedOptions {
  return matterListPagedOptions(api, qk.matters.list(), {})
}

/** 已归档 / 回收站的行不在活跃列表里，按范围单独取。 */
export function matterScopeListOptions(
  api: MattersApi,
  scope: 'archived' | 'trash'
): MatterListPagedOptions {
  return matterListPagedOptions(api, qk.matters.list(scope), matterScopeParams(scope))
}

interface MatterListPagedOptions {
  queryKey: ReturnType<typeof qk.matters.list>
  queryFn: (context: { pageParam: unknown }) => Promise<MatterListResponse>
  initialPageParam: string | undefined
  getNextPageParam: (lastPage: MatterListResponse) => string | undefined
  staleTime: number
  gcTime: number
}

function matterListPagedOptions(
  api: MattersApi,
  queryKey: ReturnType<typeof qk.matters.list>,
  params: MatterListOptions
): MatterListPagedOptions {
  return {
    queryKey,
    queryFn: ({ pageParam }) =>
      api.list({ ...params, limit: 100, cursor: pageParam as string | undefined }),
    initialPageParam: undefined,
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
    staleTime: 5 * 60_000,
    gcTime: 15 * 60_000
  }
}

/** P3 — the Matter Chat surface's own serve-api face (context snapshot / scope audit / undo).
 *  Separate from `useMattersApi` for the same reason the factories are separate (api/matters.ts). */
export function useMatterChatApi(): MatterChatApi {
  return useMemo(() => createMatterChatApi(resolveApiBaseUrl()), [])
}

/** 模块级 = 引用稳定（select 每次换新函数会让 react-query 每次重算投影）。 */
const selectMatterFlags = (
  flags: AppConfigFlags
): { mattersEnabled: boolean; matterAgentEnabled: boolean } => ({
  mattersEnabled: flags.mattersEnabled,
  matterAgentEnabled: flags.matterAgentEnabled
})

/** 事项总闸 + 事项 Agent 闸。数据源是与通讯录**共享**的那一次 `/chat/config`
 *  （`useAppConfig`：单 key 单请求；失败即 error 而不是缓存成「已禁用」）。
 *
 *  🔴 `flagsPending` 区分的是「还不知道开没开」与「确定关着」—— 两者的 `mattersEnabled`
 *  都是 false，但前者该出骨架、后者该渲染 null（task 08-20 P0-3：整页 `return null` 的白屏）。
 *  取 `isPending` 而不是 `!isSuccess`：请求进 error 态时按「关着」处理，否则永远停在骨架。 */
export function useMatterFlags(): {
  mattersEnabled: boolean
  matterAgentEnabled: boolean
  flagsPending: boolean
  /** 总闸请求失败（重试耗尽）且没有缓存：不知道开没开，该出「加载失败 + 重试」而不是白屏。 */
  flagsError: boolean
  refetchFlags: () => void
} {
  const query = useAppConfig(selectMatterFlags)
  return {
    ...(query.data ?? { mattersEnabled: false, matterAgentEnabled: false }),
    flagsPending: query.isPending,
    flagsError: query.isError && query.data === undefined,
    refetchFlags: () => void query.refetch()
  }
}

export function useMattersEnabled(): boolean {
  return useMatterFlags().mattersEnabled
}

/** 事项 runs 列表缓存键。导出给 useEventBridge：`matter.run.changed` SSE（payload 带
 *  public_id）到达时定向失效, 让 30s 兜底轮询之外的实时刷新走事件。 */
export const matterRunsKey = (matterId: string) => [...qk.matters.detail(matterId), 'runs'] as const
export const globalAttentionKey = () => [...qk.matters.all(), 'attention', 'open'] as const
export const matterAttentionKey = (matterId: string) =>
  [...qk.matters.detail(matterId), 'attention', 'open'] as const
export const notifyLevelKey = () => [...qk.matters.config(), 'notify-level'] as const

/** 匹配任意 matter 的 detail attention 缓存（matterId 未知时按形状判）。`matter.attention`
 *  SSE 到达时要失效**所有**已打开事项的信号缓存 —— 事件其实带 `matter_ids`，但那是内部数字
 *  主键、而这些键用 `publicId` 字符串，对不上（详见 useEventBridge 该分支的注释）。判定放在
 *  key 工厂旁边，别让消费方手抄 `['matters','detail',id,'attention',…]` 的下标。 */
export function isMatterAttentionDetailKey(key: readonly unknown[]): boolean {
  const probe = matterAttentionKey('*')
  return (
    key.length >= probe.length && key[0] === probe[0] && key[1] === probe[1] && key[3] === probe[3]
  )
}

/** `matter.changed` SSE 的 payload 判定（S1）——「这条事件该刷哪个事项」。
 *
 *  与 `isMatterAttentionDetailKey` 同款：判定放在 key 工厂旁边、纯函数可直测，
 *  别让 `useEventBridge` 手写一段内联的 typeof 判断。
 *
 *  🔴 拿不到合法 public_id 一律返 null（调用方直接 return，不做任何失效）——
 *  这条总线是 lossy 的，宁可漏刷一次，也不能因为一条畸形事件去全量刷缓存
 *  （`matter.attention` 正是因为 payload 用了对不上的内部数字 id，才被迫退化成按形状全量失效）。
 */
export function matterChangedPublicId(data: unknown): string | null {
  if (data == null || typeof data !== 'object') return null
  const value = (data as { public_id?: unknown }).public_id
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** `matter.attention` payload 的 public_ids（perf-sse-realtime：worker 起增发
 *  `public_ids`, 让消费端从「按形状全量失效」升级成定向失效）。
 *
 *  返 null = 拿不到可用的 public_ids（老格式 / 后端映射失败发了空数组 / 畸形）——
 *  调用方**必须**回落全量失效：这条事件的语义是「有信号变了」, 漏刷 = 角标停在旧值,
 *  与 `matterChangedPublicId` 的「宁可漏刷」相反（那条有 refreshMatter 精确清单兜底）。 */
export function matterAttentionPublicIds(data: unknown): string[] | null {
  if (data == null || typeof data !== 'object') return null
  const raw = (data as { public_ids?: unknown }).public_ids
  if (!Array.isArray(raw)) return null
  const ids = raw.filter((v): v is string => typeof v === 'string' && v.length > 0)
  return ids.length > 0 ? ids : null
}

export function useMatterRuns(
  matterId: string,
  enabled = true
): UseQueryResult<MatterRunListResponse> {
  const api = useMattersApi()
  // perf-sse-realtime R1-5: SSE 在场时实时性靠 `matter.run.changed`（useEventBridge
  // 定向失效 matterRunsKey），活跃 run 的轮询降为 30s 兜底（lossy 总线丢一条也会
  // 在一个兜底周期内自愈）；SSE 不在（web 无桥 / 断线）保持原 2s。
  const sseConnected = useEventsStatusStore((s) => s.status.state === 'connected')
  return useQuery({
    queryKey: matterRunsKey(matterId),
    queryFn: () => api.listRuns(matterId),
    enabled,
    refetchInterval: (query) =>
      query.state.data?.items.some(
        (run) => run.lifecycle_state === 'queued' || run.lifecycle_state === 'running'
      )
        ? sseConnected
          ? 30_000
          : 2000
        : false
  })
}

/** 待审提案的**唯一**取数口：一个请求覆盖全部活跃事项（`GET /api/matters/updates`）。
 *
 *  🔴 工作台与详情页共用同一个 key ⇒ react-query 只发一次请求。这正是本批要消掉的东西：
 *  原来工作台按事项扇出 `listUpdates` + 按提案扇出 `getUpdate`（N + P 个请求），详情页
 *  另发一次自己的 `listUpdates` —— 一次进入就能把 6 个 loopback 连接槽占满。
 *  🔴 参数（key / staleTime / gcTime）只在这里写一份：两处各写一份 = 两个观察者的新鲜度
 *  判据不一致，「谁先挂载谁说了算」的抖动。 */
function pendingUpdatesOptions(api: MattersApi): {
  queryKey: readonly unknown[]
  queryFn: () => Promise<MatterPendingUpdatesResponse>
  staleTime: number
  gcTime: number
} {
  return {
    queryKey: qk.matters.pendingUpdates(),
    queryFn: () => api.listPendingUpdates(),
    // 提案的实时性靠写侧 refreshMatter / `matter.changed` SSE 精准失效（见 matterMutation.ts），
    // 不靠短 staleTime —— 后者只会让「切走再切回」每次重拉。
    staleTime: 5 * 60_000,
    gcTime: 15 * 60_000
  }
}

export function usePendingMatterUpdates(
  enabled = true
): UseQueryResult<MatterPendingUpdatesResponse> {
  const api = useMattersApi()
  return useQuery({ ...pendingUpdatesOptions(api), enabled })
}

const NO_UPDATES: MatterUpdate[] = []

/** 上面那份聚合缓存的**单事项切片**（详情页用）。不是第二个请求：同 key ⇒ 同一份数据，
 *  select 只在客户端切一刀。 */
export function useMatterPendingUpdates(
  matterId: string,
  enabled = true
): UseQueryResult<MatterUpdate[]> {
  const api = useMattersApi()
  const select = useCallback(
    (data: MatterPendingUpdatesResponse): MatterUpdate[] =>
      data.items.find((entry) => entry.matter_public_id === matterId)?.updates ?? NO_UPDATES,
    [matterId]
  )
  return useQuery({ ...pendingUpdatesOptions(api), enabled, select })
}

export function useGlobalAttention(enabled = true): UseQueryResult<MatterAttentionListResponse> {
  const api = useMattersApi()
  return useQuery({
    queryKey: globalAttentionKey(),
    queryFn: () => api.listAttention('open'),
    enabled,
    // 缓存配方同 useEmailListRows（速赢包 §2）。(Sidebar 已提升为 RootLayout 单例
    // —— task 08-20-perf-shell-prefetch-sidebar §② —— 路由切换不再 remount, 长
    // staleTime 的收益从「防切页重拉」变成纯兜底。) 信号的实时性靠
    // `matter.attention` SSE 精准失效（useEventBridge），不靠短 staleTime。
    staleTime: 5 * 60_000,
    gcTime: 15 * 60_000
  })
}

export function useMatterAttention(
  matterId: string,
  enabled = true
): UseQueryResult<MatterAttentionListResponse> {
  const api = useMattersApi()
  return useQuery({
    queryKey: matterAttentionKey(matterId),
    queryFn: () => api.listMatterAttention(matterId, 'open'),
    enabled,
    // 同上（SSE 失效 + 事项写入连带 detail 前缀失效，缓存可以放长）。
    staleTime: 5 * 60_000,
    gcTime: 15 * 60_000
  })
}

export type AttentionAction = 'resolved' | 'snoozed' | 'dismissed'
export interface AttentionActionInput {
  matterId: string
  signalId: number
  action: AttentionAction
  /** L4 批次2 — dismiss-only, optional: forwarded to `dismissAttention` verbatim. Ignored by
   *  resolve/snooze (their endpoints take no reason). */
  reason?: string
}

/**
 * 处理一条需关注信号。今日页、看板、事项详情共用：信号立刻从列表里消失并提交，提示上带
 * 「撤销」；失败时放回列表、说明原因并给「重试」。提示都在这里，调用处不要再提示。
 */
export function useAttentionAction(): UseMutationResult<
  MatterAttentionMutationResult,
  Error,
  AttentionActionInput,
  OptimisticContext
> {
  const { t } = useTranslation()
  const api = useMattersApi()
  const client = useQueryClient()
  return useOptimisticMutation({
    mutationFn: ({ matterId, signalId, action, reason }: AttentionActionInput) =>
      action === 'resolved'
        ? api.resolveAttention(matterId, signalId)
        : action === 'snoozed'
          ? api.snoozeAttention(matterId, signalId, { preset: '3d' })
          : api.dismissAttention(matterId, signalId, reason),
    optimistic: ({ matterId, signalId }) =>
      [globalAttentionKey(), matterAttentionKey(matterId)].map((queryKey) =>
        patchCache<MatterAttentionListResponse>(queryKey, (data) => ({
          ...data,
          items: data.items.filter((signal) => signal.id !== signalId)
        }))
      ),
    errorTitle: ({ action }) =>
      t('matters.attention.toast.failed', { action: t(ATTENTION_ACTION_LABEL_KEY[action]) }),
    errorDetail: (error) => matterWriteErrorText(error, t),
    retryable: true,
    onSuccess: ({ signal }, { matterId, signalId, action }) => {
      const refresh = (): void => {
        void client.invalidateQueries({ queryKey: globalAttentionKey() })
        void client.invalidateQueries({ queryKey: matterAttentionKey(matterId) })
      }
      offerUndo({
        title: t(`matters.attention.toast.${action}`),
        // 连着处理几条时提示会叠在一起，要看得出各自撤销的是哪一条。
        detail: attentionReasonText(signal, t) || undefined,
        // 不先把信号放回界面再调接口：同一主题已经有更新的信号时撤销会被拒绝，先放回来会让
        // 新旧两条同时出现一下。
        undo: () => api.reopenAttention(matterId, signalId),
        onUndone: refresh,
        onUndoError: (error) => {
          refresh()
          toastFailure({
            title: t('undo.failed'),
            error,
            t,
            detail:
              asWriteError(error).code === 'E_CONFLICT'
                ? t('matters.attention.toast.superseded')
                : matterWriteErrorText(error, t)
          })
        }
      })
    }
  })
}

export function useNotifyLevel(enabled = true): UseQueryResult<MatterNotifyLevelResponse> {
  const api = useMattersApi()
  return useQuery({
    queryKey: notifyLevelKey(),
    queryFn: () => api.getNotifyLevel(),
    enabled,
    // 写侧 useSetNotifyLevel 直接 setQueryData 回写 → 读侧缓存可以放长。
    staleTime: 5 * 60_000,
    gcTime: 15 * 60_000
  })
}

export function useSetNotifyLevel(): UseMutationResult<
  MatterNotifyLevelResponse,
  Error,
  MatterNotifyLevel
> {
  const api = useMattersApi()
  const client = useQueryClient()
  return useMutation({
    mutationFn: (level) => api.setNotifyLevel(level),
    onSuccess: (data) => client.setQueryData(notifyLevelKey(), data)
  })
}

/** 🔴 带 `expectedVersion` 的写 ⇒ 必须走 `useMatterMutation`（它把「冲突后重新拉取」焊死在
 *  包装里）。这里的 version 藏在调用方传进来的 options 里，肉眼扫文件看不见 —— 所以
 *  `matterMutationGate.test.ts` 对本函数单列了一条断言。 */
export function useStartMatterRun(
  matterId: string
): UseMutationResult<MatterRunStartResult, Error, MatterMutationOptions> {
  const api = useMattersApi()
  const client = useQueryClient()
  return useMatterMutation({
    matterId,
    mutationFn: (options: MatterMutationOptions) => api.startRun(matterId, options),
    onSuccess: () => client.invalidateQueries({ queryKey: matterRunsKey(matterId) })
  })
}

export function useMatterAgentProfiles(enabled = true): UseQueryResult<ReportAgentConfig[]> {
  const mailApi = useMailApi()
  const hidden = useDeferredHidden(AGENT_HIDE_SCOPE)
  return useQuery({
    queryKey: [...qk.matters.config(), 'agent-profiles'],
    queryFn: async () =>
      (await mailApi.report.getConfig()).filter((profile) => profile.type === 'custom'),
    select: useCallback(
      (profiles: ReportAgentConfig[]) => profiles.filter((profile) => !hidden.has(profile.id)),
      [hidden]
    ),
    enabled
  })
}

// ── 行动项执行契约（task 08-25 批次 3）─────────────────────────────────────────

/** 一件事名下的全部派发（详情页的执行历史）。挂在 `detail(id)` 前缀下 ⇒ 一次事项写入
 *  连带失效，不用在写侧再列一条。 */
export const matterItemDispatchesKey = (matterId: string) =>
  [...qk.matters.detail(matterId), 'item-dispatches'] as const

/** 跨事项的「等我回答 / 挂了」派发（例外面第四源）。导出给 `useEventBridge`：
 *  `matter.item.dispatch.changed` 到达时定向失效。 */
export const liveItemDispatchesKey = () => [...qk.matters.itemDispatches()] as const

export function useMatterItemDispatches(
  matterId: string,
  enabled = true
): UseQueryResult<MatterItemDispatch[]> {
  const api = useMattersApi()
  return useQuery({
    queryKey: matterItemDispatchesKey(matterId),
    queryFn: () => api.listItemDispatches(matterId),
    enabled,
    // 实时性靠 `matter.item.dispatch.changed` SSE 定向失效 + 写侧 refreshMatter；
    // 长 staleTime 只是断线兜底（同 attention / pendingUpdates 的配方）。
    staleTime: 5 * 60_000,
    gcTime: 15 * 60_000
  })
}

export function useLiveItemDispatches(
  enabled = true
): UseQueryResult<MatterItemDispatchListResponse> {
  const api = useMattersApi()
  return useQuery({
    queryKey: liveItemDispatchesKey(),
    // 🔴 不传 states：默认值是服务端单源（`DEFAULT_LIVE_DISPATCH_STATES`）。在这里抄一份
    // 就是第二处会漂的词表 —— 后端加一个「也该进面」的态时，前端会静默过滤掉它。
    queryFn: () => api.listLiveItemDispatches(),
    enabled,
    staleTime: 5 * 60_000,
    gcTime: 15 * 60_000
  })
}

/** 正在排队或执行的派发（侧栏圆点）。挂在 `itemDispatches()` 前缀下，SSE 与 `refreshMatter`
 *  的失效都覆盖得到。 */
export const runningItemDispatchesKey = () => [...qk.matters.itemDispatches(), 'running'] as const

export function useRunningItemDispatches(
  enabled = true
): UseQueryResult<MatterItemDispatchListResponse> {
  const api = useMattersApi()
  return useQuery({
    queryKey: runningItemDispatchesKey(),
    // 这里显式传态是有意的：这条查询要的就是「排队中 / 执行中」，不是服务端缺省的两态。
    queryFn: () => api.listLiveItemDispatches({ states: ['queued', 'running'] }),
    enabled,
    staleTime: 5 * 60_000,
    gcTime: 15 * 60_000
  })
}

export interface ItemDispatchActionInput {
  matterId: string
  /** 派发：需要 itemId；回答 / 取消：需要 dispatchId。 */
  itemId?: number
  dispatchId?: number
  action: 'dispatch' | 'answer' | 'cancel'
  executorId?: string | null
  profile?: MatterItemExecProfile | null
  text?: string
}

/**
 * 派发 / 回答 / 取消的**唯一**写口（详情页与例外面共用）。
 *
 * 🔴 三个动作都**不带** `expectedVersion`：服务端对它们 `require_version=False`，而例外面
 * 只认识派发行、拿不到事项版本号。走 `useMatterMutation` 仍有价值 —— 万一服务端回
 * `E_VERSION_CONFLICT`（并发写抬高了版本），它会替我们重新拉取事项。
 */
export function useItemDispatchAction(): UseMutationResult<
  MatterMutationResult,
  Error,
  ItemDispatchActionInput
> {
  const api = useMattersApi()
  const client = useQueryClient()
  return useMatterMutation({
    matterId: (variables: ItemDispatchActionInput) => variables.matterId,
    mutationFn: (input: ItemDispatchActionInput) => {
      if (input.action === 'dispatch') {
        if (input.itemId == null) return Promise.reject(new Error('dispatch requires itemId'))
        return api.dispatchItem(input.matterId, input.itemId, {
          executor_id: input.executorId ?? null,
          profile: input.profile ?? null
        })
      }
      if (input.dispatchId == null) {
        return Promise.reject(new Error(`${input.action} requires dispatchId`))
      }
      return input.action === 'answer'
        ? api.answerItemDispatch(input.matterId, input.dispatchId, input.text ?? '')
        : api.cancelItemDispatch(input.matterId, input.dispatchId)
    },
    // 一次派发同时改动事项行（last_activity_at）、派发史与跨事项聚合 —— 走共享出口，
    // 别在这里手抄一份失效清单（闸：matterRefreshGate.test.ts）。
    onSuccess: (_result, variables) => refreshMatter(client, variables.matterId)
  })
}
