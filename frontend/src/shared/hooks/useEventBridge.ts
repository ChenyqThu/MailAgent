// Sprint 16 — mount-once SSE event router.
//
// 挂在 App 根 (QueryClientProvider 内部)。订阅 main 进程的 SSE 事件流, 路由到
// React Query invalidate 调用。同 query key 的 invalidate 200ms debounce, 避免
// 高频 burst (大批量 outbox 派发) 打爆 refetch。
//
// 分层失效 (fe-review P1-2): 邮件级写事件不再宽 invalidate 整个 ['emails'] 前缀
// (会一次 refetch 主列表 + cross + pinned-supplement + thread-batch +
// thread-enriched 五个活跃族)。改由 planInvalidation 规划 directive:
//   • 主列表族恒 refetch (predicate isMainListKey) —— 承接新邮件到达 + 可见行状态
//   • 四个 supplement 族仅当其缓存持有「主列表未覆盖」的变更 id 才 refetch
//     (EmailList 的合并视图里主列表行优先级高于所有 supplement, 故主列表已含的 id
//      不必再动 supplement); 判定 = isEmailSupplementKey + queryDataHoldsAnyId,
//     id 跨 debounce 窗口累积, flush 时用主列表缓存 (collectMainListIds) 扣除。
// EmailRow.optimisticPatch 的 ['emails'] 前缀写 cache 语义不受影响 (与 refetch
// 扇出解耦)。路由决策全在纯模块 emailInvalidation.ts, 单测在
// tests/shared/emailInvalidation.test.ts。
//
// 同时通过 mailApi.events.onStatus 把 SSE 连接状态写入 zustand `useEventsStatus`
// store, 让 SettingsPage / usePollingFallback 等读到。

import { useEffect } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'

import { useMailApi } from './useMailApi'
import { useEventsStatusStore } from '@shared/state/eventsStatus'
import {
  planInvalidation,
  eventInternalIds,
  isMainListKey,
  isEmailSupplementKey,
  isThreadMembersKey,
  queryDataHoldsAnyId,
  collectMainListIds
} from '@shared/lib/emailInvalidation'
import type { SseEvent } from '@shared/api/types'
import { qk } from '@shared/lib/queryKeys'
import {
  globalAttentionKey,
  isMatterAttentionDetailKey,
  liveItemDispatchesKey,
  matterAttentionKey,
  matterAttentionPublicIds,
  matterChangedPublicId,
  matterItemDispatchesKey,
  matterRunsKey
} from '@shared/components/matters/hooks'
import { invalidateLibraryChange } from '@shared/components/library/hooks'
import { refreshMatter } from '@shared/components/matters/matterMutation'
import { applyRunStepMessage, matterRunStepsKey } from '@shared/components/matters/steps/runSteps'
import i18n from '@shared/i18n'
import { handleScheduledSendEvent } from '@shared/components/email/compose/pendingSends'
import { refreshNotifications } from '@shared/components/notifications/notificationMutation'

const DEBOUNCE_MS = 200

// Debounce keys for the two predicate-based invalidations. Exact-key
// directives debounce under their own JSON.stringify(key).
const MAIN_LIST_DEBOUNCE_KEY = 'emails:main-list'
const SUPPLEMENTS_DEBOUNCE_KEY = 'emails:supplements'
const THREAD_MEMBERS_DEBOUNCE_KEY = 'email:thread-members'

function refreshReports(queryClient: QueryClient): void {
  for (const queryKey of [qk.report.list(), ['report', 'latest'], ['report', 'get']]) {
    void queryClient.invalidateQueries({ queryKey })
  }
}

/**
 * 单挂载 hook。组件 mount 时启动 SSE event 订阅 + status 同步,
 * unmount 时清理 (App 根永远 mount, 实际上只清理 HMR).
 */
export function useEventBridge(): void {
  const queryClient = useQueryClient()
  const mailApi = useMailApi()
  const setStatus = useEventsStatusStore((s) => s.setStatus)

  useEffect(() => {
    // ---- 拉初始 status (handler 注册前) ----
    void mailApi.events
      .status()
      .then(setStatus)
      .catch(() => {
        // events api 不可用 (Web build / 早期启动) — 不阻塞 UI
        setStatus({
          state: 'disabled',
          lastError: null,
          lastEventTs: null,
          url: ''
        })
      })

    // ---- per-key debounce store ----
    const pending: Record<string, ReturnType<typeof setTimeout>> = {}
    function debounceInvalidate(keyJson: string, fn: () => void): void {
      if (pending[keyJson]) clearTimeout(pending[keyJson])
      pending[keyJson] = setTimeout(() => {
        delete pending[keyJson]
        void fn()
      }, DEBOUNCE_MS)
    }

    // supplement 族的 refetch 用 containment 门控 —— 把 debounce 窗口内所有变更
    // 的 internal_id 累积起来, 一次 flush 只对「缓存持有主列表未覆盖 id」的
    // supplement 查询 refetch。id 集合在 flush 时快照 + 清空。
    const supplementIds = new Set<number>()

    function flushSupplements(): void {
      const ids = new Set(supplementIds)
      supplementIds.clear()
      if (ids.size === 0) return
      // 主列表 refetch 已覆盖它当前持有的 id (合并视图主列表行优先), 这些 id 不必
      // 再动 supplement。只对主列表未覆盖的 id (老 pinned / 窗口外线程成员) 检查
      // supplement 缓存持有关系。
      // ⚠️ coverage 只能用 **active** 主列表: type:'active' 过滤掉切过 view / 用过
      // 更大 fetchLimit 后残留 (未 GC) 的 inactive 历史 cache —— 它不代表当前显示,
      // 若含某 id 会误判 "已覆盖" 而漏刷 active supplement (违反 optimisticPatch 收敛)。
      const mainListEntries = queryClient
        .getQueriesData<unknown>({ predicate: (q) => isMainListKey(q.queryKey), type: 'active' })
        .map(([queryKey, data]) => ({ queryKey, data }))
      const mainListIds = collectMainListIds(mainListEntries)
      const uncovered = new Set([...ids].filter((id) => !mainListIds.has(id)))
      if (uncovered.size === 0) return
      void queryClient.invalidateQueries({
        predicate: (q) =>
          isEmailSupplementKey(q.queryKey) && queryDataHoldsAnyId(q.state.data, uncovered)
      })
    }

    // thread-members 门控: 与 supplement 同款 id-containment, 但 **不做主列表覆盖
    // 抑制** —— thread sidebar / bundle 的 ['email','thread',id] 缓存是独立视图,
    // 不与主列表合并, 主列表 refetch 不会更新它, 故任何持有该 id 的线程缓存都要刷。
    const threadMemberIds = new Set<number>()

    function flushThreadMembers(): void {
      const ids = new Set(threadMemberIds)
      threadMemberIds.clear()
      if (ids.size === 0) return
      void queryClient.invalidateQueries({
        predicate: (q) => isThreadMembersKey(q.queryKey) && queryDataHoldsAnyId(q.state.data, ids)
      })
    }

    // ---- directive executor ----
    // ids = 本事件涉及的全部 internal_id (单封事件 1 个; issue #58 的入向已读回收批量
    // 事件 internal_id=null、id 在 data.internal_ids, 一轮一条不刷屏)。containment 门控
    // 按整批累积, 否则批量事件只刷列表/徽标, 打开中的详情 toolbar 仍显示未读。
    function runDirective(
      directive: ReturnType<typeof planInvalidation>[number],
      ids: readonly number[]
    ): void {
      switch (directive.kind) {
        case 'main-list':
          debounceInvalidate(MAIN_LIST_DEBOUNCE_KEY, () =>
            queryClient.invalidateQueries({ predicate: (q) => isMainListKey(q.queryKey) })
          )
          break
        case 'supplements':
          for (const id of ids) supplementIds.add(id)
          debounceInvalidate(SUPPLEMENTS_DEBOUNCE_KEY, flushSupplements)
          break
        case 'thread-members':
          for (const id of ids) threadMemberIds.add(id)
          debounceInvalidate(THREAD_MEMBERS_DEBOUNCE_KEY, flushThreadMembers)
          break
        case 'key': {
          const key = directive.key
          debounceInvalidate(JSON.stringify(key), () =>
            queryClient.invalidateQueries({ queryKey: key })
          )
          break
        }
      }
    }

    // 资料库的变动攒在一起刷：一次对话或一次导入可能连着改好几个文件。
    const libraryFolders = new Set<string>()
    const libraryFileIds = new Set<number>()

    function flushLibrary(): void {
      const folders = [...libraryFolders]
      const fileIds = [...libraryFileIds]
      libraryFolders.clear()
      libraryFileIds.clear()
      void invalidateLibraryChange(queryClient, { folders, fileIds })
    }

    // 决策队列（GET /api/decisions）聚合提案、提醒、派发、智能体运行和聊天审批五个来源，
    // 任何一个变了都整份重取（读模型契约第 9 节）。
    function invalidateDecisions(): void {
      debounceInvalidate('decisions:all', () =>
        queryClient.invalidateQueries({ queryKey: qk.decisions.all() })
      )
    }

    // 任务页和今日页「已替你做的」都是跨事项的整份聚合，几类事件都会动它们。
    function invalidateTasks(): void {
      debounceInvalidate('matters:tasks', () =>
        queryClient.invalidateQueries({ queryKey: qk.matters.tasks() })
      )
    }
    function invalidateActivity(): void {
      debounceInvalidate('assistant:activity', () =>
        queryClient.invalidateQueries({ queryKey: qk.assistant.activity() })
      )
    }

    // ---- event → invalidate router ----
    function handleEvent(ev: SseEvent): void {
      // Matters P5 — matter.attention 走这里而**不是** planInvalidation：那个 switch 的
      // directive 词表（main-list / supplements / thread-members）全是邮件域概念，matter
      // 缓存一个都用不上。加分支的人注意：SSE 事件在本文件有两个分发点，matter 域在此、
      // 邮件域在 emailInvalidation.ts（后者 default 分支会静默丢弃未注册类型）。
      if (ev.event_type === 'matter.attention') {
        invalidateDecisions()
        debounceInvalidate('matters:global-attention', () =>
          queryClient.invalidateQueries({ queryKey: globalAttentionKey() })
        )
        // perf-sse-realtime: worker 起 payload 增发 `public_ids`（与缓存键同 id space）
        // → 定向失效每个事项的 detail attention。拿不到（老格式事件在途 / 后端映射
        // 失败发空）→ 回落按形状全量失效 —— 这条事件**不许漏刷**（漏刷 = 信号角标
        // 停在旧值），与 matter.changed 的「宁可漏刷」纪律相反。
        const publicIds = matterAttentionPublicIds(ev.data)
        if (publicIds) {
          for (const pid of publicIds) {
            debounceInvalidate(`matters:attention:${pid}`, () =>
              queryClient.invalidateQueries({ queryKey: matterAttentionKey(pid) })
            )
          }
        } else {
          debounceInvalidate('matters:detail-attention', () =>
            queryClient.invalidateQueries({
              predicate: (query) => isMatterAttentionDetailKey(query.queryKey)
            })
          )
        }
        return
      }
      // R2 — matter.notify: macOS 弹窗归 notification_fanout（通知中心行），本事件
      // 只供 renderer 刷 attention 面（该信号刚达到通知级别 = 角标/列表必然变了）。
      // payload 恒带 public_id（sse-events.md 表）, 缺失时只刷全局列表。
      if (ev.event_type === 'matter.notify') {
        invalidateDecisions()
        debounceInvalidate('matters:global-attention', () =>
          queryClient.invalidateQueries({ queryKey: globalAttentionKey() })
        )
        const notifyPid = matterChangedPublicId(ev.data)
        if (notifyPid) {
          debounceInvalidate(`matters:attention:${notifyPid}`, () =>
            queryClient.invalidateQueries({ queryKey: matterAttentionKey(notifyPid) })
          )
        }
        return
      }
      // R1-5 — matter run lifecycle（queued/running/终态/取消, payload 带 public_id）:
      // 定向失效该事项的 runs 列表, 是 useMatterRuns 降频到 30s 后的实时通道。
      if (ev.event_type === 'matter.run.changed') {
        const runPid = matterChangedPublicId(ev.data)
        if (!runPid) return
        debounceInvalidate(`matters:runs:${runPid}`, () =>
          queryClient.invalidateQueries({ queryKey: matterRunsKey(runPid) })
        )
        return
      }
      // L4 批次3 — 行动项派发的状态迁移（派发/认领/反问/交付/失败/取消, payload 带
      // public_id + dispatch_id + item_id）: 两个面各刷一次 —— 例外面那份是**跨事项**
      // 聚合（没有 id 可挂, 恒失效）, 详情页那份按 public_id 定向。
      // 🔴 拿不到 public_id 时仍刷跨事项那条: 它是「等我回答」的唯一入口, 漏刷 =
      // 用户看不见 agent 在等他（与 matter.attention 同一条「不许漏刷」的取向）。
      if (ev.event_type === 'matter.item.dispatch.changed') {
        invalidateDecisions()
        invalidateTasks()
        invalidateActivity()
        debounceInvalidate('matters:item-dispatches', () =>
          queryClient.invalidateQueries({ queryKey: liveItemDispatchesKey() })
        )
        const dispatchPid = matterChangedPublicId(ev.data)
        if (dispatchPid) {
          debounceInvalidate(`matters:item-dispatches:${dispatchPid}`, () =>
            queryClient.invalidateQueries({ queryKey: matterItemDispatchesKey(dispatchPid) })
          )
          // 一轮收尾、新一轮开始都只有这条事件（步骤事件不报终态）：重取快照拿到结局
          debounceInvalidate(`matters:run-steps:${dispatchPid}`, () =>
            queryClient.invalidateQueries({ queryKey: matterRunStepsKey(dispatchPid) })
          )
        }
        return
      }
      // 行动项运行的工具调用起止：直接写步骤缓存，不走防抖，也不失效决策队列。
      if (ev.event_type === 'matter.run.step') {
        applyRunStepMessage(queryClient, ev.data, i18n.t)
        return
      }
      // 助手主动层（阶段 2 契约 9.2）：载荷只带 scope，不带 id 和内容。brief、metrics 的键
      // 里带日期或天数，所以失效它们整个前缀；未知 scope 不处理。
      if (ev.event_type === 'assistant.changed') {
        const scope = (ev.data as { scope?: unknown } | null | undefined)?.scope
        const invalidateAssistant = (...segments: string[]): void =>
          debounceInvalidate(`assistant:${segments.join(':')}`, () =>
            queryClient.invalidateQueries({ queryKey: [...qk.assistant.all(), ...segments] })
          )
        if (scope === 'suggestions') {
          invalidateDecisions()
          invalidateTasks()
          invalidateActivity()
          invalidateAssistant('status')
        } else if (scope === 'brief') {
          invalidateAssistant('brief')
        } else if (scope === 'status') {
          invalidateAssistant('status')
          invalidateAssistant('metrics')
          invalidateActivity()
        } else if (scope === 'presence') {
          invalidateAssistant('ambient')
        }
        return
      }
      // R1-5 — custom agent run 生命周期（queued/running/终态/审批结算）: 红点面
      // （待审批计数 + agent 未读）与 agent-runs 历史/列表都可能动。payload 只是
      // hint, 不做 per-job 定向（这些 key 不按 job 分片）。
      if (ev.event_type === 'agent.run.changed') {
        invalidateDecisions()
        invalidateActivity()
        debounceInvalidate('agent-runs:all', () =>
          queryClient.invalidateQueries({ queryKey: qk.agentRuns.all() })
        )
        debounceInvalidate('chat:agent-unread', () =>
          queryClient.invalidateQueries({ queryKey: qk.chat.agentUnread() })
        )
        // 自定义 Agent 也会写报告，而它的完成通知可以在设置里关掉。
        debounceInvalidate('report:finished', () => refreshReports(queryClient))
        return
      }
      // R1-3 — contact.changed（扫描 tick / 画像完成 / 建议采纳）: 列表前缀 +（带
      // contact_ids 时）逐 id detail 前缀。⚠️ 通讯录域的正确性兜底是列表 staleTime
      // 与手动刷新 —— 本分支只是加速, 不得假设事件必达。
      if (ev.event_type === 'contact.changed') {
        debounceInvalidate('contacts:list', () =>
          queryClient.invalidateQueries({ queryKey: ['contacts', 'list'] })
        )
        const contactIds = Array.isArray((ev.data as { contact_ids?: unknown })?.contact_ids)
          ? ((ev.data as { contact_ids: unknown[] }).contact_ids.filter(
              (v): v is number => typeof v === 'number' && Number.isFinite(v)
            ) as number[])
          : []
        for (const id of contactIds) {
          debounceInvalidate(`contacts:detail:${id}`, () =>
            queryClient.invalidateQueries({ queryKey: ['contacts', 'detail', id] })
          )
        }
        return
      }
      // 资料库：文件变动带 file_id 和所在文件夹；挂载的增删改会牵动整棵树，整域刷。
      if (ev.event_type === 'library.changed') {
        const change = ev.data as {
          file_id?: unknown
          parent_path?: unknown
          old_parent_path?: unknown
        } | null
        if (typeof change?.file_id !== 'number') {
          debounceInvalidate('library:all', () =>
            queryClient.invalidateQueries({ queryKey: qk.library.all() })
          )
          return
        }
        libraryFileIds.add(change.file_id)
        for (const path of [change.parent_path, change.old_parent_path]) {
          if (typeof path === 'string') libraryFolders.add(path)
        }
        debounceInvalidate('library:changed', flushLibrary)
        return
      }
      // S1 — 事项本体的变更（owner 在 UI 里改的 / agent 工具改的 / 跟进 run 落的提案）。
      // 后端在**事务提交后**发, 且 payload 只带 public_id —— 与 `matter.attention` 不同,
      // 这里能定向失效, 不必按形状全量刷 (那条的 payload 是内部数字 id, 对不上缓存键)。
      // 失效清单复用 `refreshMatter`: SSE 路径与用户点击路径共用同一份, 不会漂开。
      if (ev.event_type === 'matter.changed') {
        const publicId = matterChangedPublicId(ev.data)
        // 带事项编号时 refreshMatter 的清单里已有决策队列，不再单独失效一次
        if (!publicId) {
          invalidateDecisions()
          return
        }
        // 按事项分桶 debounce: 一轮 agent run 会连发十几条 (每条 matter_event 一次),
        // 同一事项只刷一次; 不同事项互不压制。
        debounceInvalidate(`matters:changed:${publicId}`, () => {
          void refreshMatter(queryClient, publicId)
        })
        return
      }
      // 统一通知中心（08-20）—— payload 只是 hint（design §4.1: 不携带行 id/业务
      // 数据），前端一律 refetch 通知前缀。断线兜底另有 60s 轮询，事件只是加速。
      if (ev.event_type === 'notification.changed') {
        debounceInvalidate('notifications:changed', () => refreshNotifications(queryClient))
        // 报告写完（成功、失败、没有内容）都会落一条通知，报告域没有自己的事件。
        debounceInvalidate('report:finished', () => refreshReports(queryClient))
        return
      }
      // 今日页「待回邮件」（P4c，`GET /api/today`）。events.ts 里**没有**「某封邮件的
      // ai_action 变了」这样一条事件；最接近的三条就是这一节进出的全部驱动力：
      //   · `llm.success` —— 分类落库，一封信这才有 `ai_action`（= 才可能进这一节）
      //   · `email.new` —— 新信到达（含我方发件入库 → 线程判「已回」→ 出这一节）
      //   · `email.synced` —— 元数据回填后 mailbox / thread_id 才稳
      // 🔴 **不 return**：这三条同时也是邮件域的事件，还要继续走 planInvalidation
      // （提前返回会让主列表停止刷新 —— 一个不报错的错误）。
      if (
        ev.event_type === 'llm.success' ||
        ev.event_type === 'email.new' ||
        ev.event_type === 'email.synced'
      ) {
        debounceInvalidate('today:aggregate', () =>
          queryClient.invalidateQueries({ queryKey: qk.today.all() })
        )
      }
      // 排队发送的结果：收掉撤销提示、报告成败。列表刷新仍走下面的 planInvalidation。
      if (
        ev.event_type === 'email.send.completed' ||
        ev.event_type === 'email.send.failed' ||
        ev.event_type === 'email.send.cancelled'
      ) {
        handleScheduledSendEvent(ev)
      }
      const directives = planInvalidation(ev.event_type, ev.internal_id, ev.data)
      const ids = eventInternalIds(ev.internal_id, ev.data)
      for (const directive of directives) runDirective(directive, ids)
    }

    const unsubEvent = mailApi.events.onEvent(handleEvent)
    const unsubStatus = mailApi.events.onStatus(setStatus)
    // 手动聊天停在审批上没有后端事件，靠会话落盘的广播刷新决策队列。Web 版没有这条 IPC。
    const unsubTurn = mailApi.chat.onTurnPersisted?.(invalidateDecisions)

    return () => {
      unsubEvent()
      unsubStatus()
      unsubTurn?.()
      for (const t of Object.values(pending)) clearTimeout(t)
    }
  }, [mailApi, queryClient, setStatus])
}
