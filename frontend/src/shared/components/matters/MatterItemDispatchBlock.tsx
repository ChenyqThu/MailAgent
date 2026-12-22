/**
 * 一条行动项的**执行契约**面（L4 批次 3 · A2）：派给谁、现在到哪一步、缺信息时去「需要我」
 * 回答它、以及这条行动项跑过几轮。
 *
 * 挂在行动项行下（只有 `kind='action'` 有执行契约 —— 服务端的表级 CHECK 也是这么划的）。
 *
 * 三条纪律：
 *  🔴 状态**只透传**服务端的 `state`（CAS 推进），前端不从「有没有 update_id」之类的痕迹
 *    自己推 —— 合成一列 / 自行推导正是这一批要终结的失效形态。
 *  🔴 一条行动项同时只有一次活跃派发（服务端 partial unique 是最终防线）；活跃时**不给**
 *    第二个派发入口，而不是画一个必然 409 的按钮。
 *  🔴 执行档改的是**行动项上的默认档**（`exec_profile`，走既有 item PATCH 面），派发时不
 *    再单独传一份 —— 服务端本来就会从 item 冻结。两处各传一份 = 两个会漂的真值。
 */

import { useMemo, useState } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Bot, ChevronDown, ChevronRight, Loader2, MessageSquare, Send, X } from 'lucide-react'

import { getProactiveSettings } from '@shared/api/assistant'
import type {
  MatterItem,
  MatterItemDispatch,
  MatterItemExecProfile
} from '@shared/api/types/matter'
import type { ReportAgentConfig } from '@shared/api/types'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@shared/components/ui/select'
import { useMailApi } from '@shared/hooks/useMailApi'
import { cn } from '@shared/lib/cn'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { formatMatterAgo } from '@shared/lib/matterDerive'
import { qk } from '@shared/lib/queryKeys'
import { runErrorText } from '@shared/lib/runErrorText'
import { requestOpenAgentSession } from '@shared/state/ai-chat-panel'

import { ItemOwnerChip } from './assistant/ItemOwnerChip'
import { TaskRowMark } from './assistant/TaskRowMark'
import { ItemDepsChip, ItemDepsReady } from './deps/ItemDepsChip'
import { ItemDepsSection } from './deps/ItemDepsSection'
import { NO_DEPS, allDepsDone, blockedSentence, blockersOf } from './deps/itemDepsModel'
import { useItemDeps } from './deps/useItemDeps'
import { useItemDispatchAction } from './hooks'
import { MATTER_EXEC_PROFILE_OPTIONS, isLiveDispatchState } from './matterDispatchVocab'
import { MatterDispatchStateBadge } from './MatterDispatchStateBadge'
import type { MatterRunStepsEntry } from './steps/runSteps'
import { toastMatterFailure } from './matterWriteErrorText'
import { DISPATCH_CANCEL_SCOPE, useCancelDispatch } from './useCancelDispatch'

const BUILTIN_EXECUTOR = 'matter_followup'
const SETTINGS_STALE_MS = 30_000

/** 执行器的显示名。执行器列表里已经没有的（停用或删掉的自定义 Agent）用通用说法，不露编号。 */
function executorLabel(
  id: string | null | undefined,
  agents: readonly ReportAgentConfig[],
  t: TFunction
): string {
  if (!id || id === BUILTIN_EXECUTOR) return t('matters.dispatch.builtinExecutor')
  return agents.find((agent) => agent.id === id)?.title || t('matters.dispatch.customExecutor')
}

export function MatterItemDispatchBlock({
  matterId,
  item,
  dispatches,
  agents,
  now,
  locale,
  busy,
  onProfileChange,
  onReview,
  onAnswer,
  runSteps
}: {
  matterId: string
  item: MatterItem
  /** 这条行动项的派发史，**newest-first**（服务端 `ORDER BY id DESC`）。 */
  dispatches: readonly MatterItemDispatch[]
  /** 可选的执行器（启用着的 custom agent）。内建跟进 Agent 恒在，不在这张表里。 */
  agents: readonly ReportAgentConfig[]
  now: number
  locale: string
  busy: boolean
  onProfileChange(profile: MatterItemExecProfile): void
  /** 把这份提案的卡提到「需要我」最前 */
  onReview(updateId: number): void
  /** 把这条派发的反问卡提到「需要我」最前 */
  onAnswer(dispatchId: number): void
  /** 事项页的步骤快照，按派发编号索引 */
  runSteps: ReadonlyMap<number, MatterRunStepsEntry>
}): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const mailApi = useMailApi()
  const action = useItemDispatchAction()
  const cancelDispatch = useCancelDispatch()
  const cancelingIds = useDeferredHidden(DISPATCH_CANCEL_SCOPE)
  const [launcherOpen, setLauncherOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [executorId, setExecutorId] = useState<string>(BUILTIN_EXECUTOR)

  // 这条行动项名下的全部会话（`ai_chat_sessions.item_id` 反查，含 headless 执行 run）——
  // 用来给每一轮派发配一条能点进去的会话。
  // 🔴 只在展开执行历史时才查：一屏可能有十几条行动项，挂载即查 = 十几个请求换一个默认折叠的面。
  const sessionsQuery = useQuery({
    queryKey: qk.chat.itemSessions(item.id),
    queryFn: () => mailApi.chat.listAllSessions({ itemId: item.id }),
    enabled: historyOpen && dispatches.length > 0,
    staleTime: 10_000
  })
  // 配对判据 = job：`ai_chat_sessions.agent_job_id` 是 **TEXT**（async_jobs.job_id 存成字符串），
  // 派发行上的是 number —— 比对前统一成字符串，否则永远配不上、跳转钮永远不出现。
  const sessionByJob = useMemo(() => {
    const map = new Map<string, number>()
    for (const session of sessionsQuery.data ?? []) {
      const jobId = session.agent_job_id
      if (typeof jobId === 'string' && jobId.length > 0) map.set(jobId, session.id)
    }
    return map
  }, [sessionsQuery.data])
  const sessionIdFor = (dispatch: MatterItemDispatch): number | null =>
    dispatch.async_job_id == null ? null : (sessionByJob.get(String(dispatch.async_job_id)) ?? null)

  const openSession = (sessionId: number): void => {
    // 既有的「打开这次 run 的执行记录」路径：park sessionId → 去 /sessions，AgentViewLayout
    // 挂载时消费并选中（与例外面的 run 行、设置里的 run 历史同一条）。不另造第二个会话视图。
    requestOpenAgentSession(sessionId)
    void navigate({ to: '/sessions' })
  }

  // 「活跃」判据 = 最新那一行的执行态（服务端保证同时至多一行活跃）。
  const latest = dispatches[0]
  const live = latest !== undefined && isLiveDispatchState(latest.state) ? latest : null
  const canceling = live !== null && cancelingIds.has(String(live.id))
  // 🔴 `failed` 是终态、不再活跃，但仍要**在行上**出徽标：把「上一轮挂了」折进默认折叠的
  // 执行历史里，等于让失败静默 —— 那正是这一批要终结的失效形态。`done` / `canceled`
  // 不喊（没有下一步动作），只留在历史里。
  const headline = live ?? (latest?.state === 'failed' ? latest : null)
  // 刚跑完的一轮在快照里还在：标记要把「完成」演完再回到休息，所以没有徽标时也画
  const runEntry = latest ? runSteps.get(latest.id) : undefined
  const markDispatch = headline ?? (runEntry && latest ? latest : null)
  // 没选过档的行动项按「主动 / 谨慎」设置定档，和服务端派发时的取法一致。
  const settings = useQuery({
    queryKey: qk.assistant.settings(),
    queryFn: getProactiveSettings,
    staleTime: SETTINGS_STALE_MS,
    enabled: launcherOpen && !item.exec_profile
  })
  const profile =
    item.exec_profile ??
    (settings.data && (settings.data.autonomy === 'proactive' ? 'autonomous' : 'propose_only'))
  const pending = action.isPending || busy
  const deps = useItemDeps(matterId).data ?? NO_DEPS
  const blockers = blockersOf(deps, item.id)
  const blockedHint = blockers.length > 0 ? blockedSentence(blockers, t) : null
  const itemEnded = item.status === 'done' || item.status === 'canceled'
  const depsReady =
    blockers.length === 0 &&
    allDepsDone(deps, item.id) &&
    item.owner_kind === 'agent' &&
    live === null &&
    !itemEnded

  const actionFailed = (error: unknown): void =>
    toastMatterFailure(t('matters.dispatch.actionFailed'), error, t)
  const headlineError = [headline?.error?.code, headline?.error?.message].filter(
    (part): part is string => typeof part === 'string' && part !== ''
  )

  return (
    <div data-testid="item-dispatch-block" data-item={item.id} className="mt-2">
      <div className="flex flex-wrap items-center gap-2">
        <ItemOwnerChip matterId={matterId} item={item} blockedHint={blockedHint} />
        <ItemDepsChip blockers={blockers} />
        {depsReady && <ItemDepsReady />}
        {markDispatch !== null && (
          <TaskRowMark
            key={markDispatch.id}
            dispatch={markDispatch}
            entry={runEntry}
            badged={headline !== null}
          />
        )}
        {headline !== null && <MatterDispatchStateBadge state={headline.state} />}
        {/* 失败原因当场说出来（不用展开历史）。 */}
        {headline !== null && headline.state === 'failed' && (
          <span className="text-micro text-fail">
            {headlineError.length > 0
              ? runErrorText(
                  typeof headline.error?.code === 'string' ? headline.error.code : 'E_RUN_ERROR',
                  t
                )
              : ''}
          </span>
        )}
        {canceling && (
          <span data-testid="item-dispatch-canceling" className="text-aux text-ink-fg-3">
            {t('matters.dispatch.canceling')}
          </span>
        )}
        {live !== null && !canceling && (
          <>
            {live.state === 'awaiting_input' && (
              <button
                type="button"
                disabled={pending}
                onClick={() => onAnswer(live.id)}
                className="rounded-[var(--r-ctl)] border border-warn/30 px-2 py-0.5 text-micro text-warn transition-colors duration-fast hover:bg-warn/[0.08] disabled:opacity-50"
              >
                {t('matters.dispatch.answer')}
              </button>
            )}
            {live.state === 'proposed' && live.update_id != null && (
              <button
                type="button"
                onClick={() => onReview(live.update_id as number)}
                className="rounded-[var(--r-ctl)] border border-ink-border px-2 py-0.5 text-micro text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
              >
                {t('matters.dispatch.review')}
              </button>
            )}
            <button
              type="button"
              disabled={pending}
              onClick={() => cancelDispatch(matterId, live.id, item.title)}
              className="rounded-[var(--r-ctl)] px-1.5 py-0.5 text-micro text-ink-fg-3 transition-colors duration-fast hover:text-fail disabled:opacity-50"
            >
              {t('matters.dispatch.cancelDispatch')}
            </button>
          </>
        )}
        {/* 🔴 活跃派发在场时**不给**第二个派发入口：服务端 partial unique 会拒（E_DISPATCH_ACTIVE），
            画一个必然报错的按钮比不画更糟。终态之后（含 failed）可以再派一轮。 */}
        {live === null && (
          <DispatchLauncher
            open={launcherOpen}
            agents={agents}
            executorId={executorId}
            profile={profile}
            pending={pending}
            canDispatch={item.status !== 'done' && item.status !== 'canceled'}
            blockedHint={blockedHint}
            onOpenChange={setLauncherOpen}
            onExecutorChange={setExecutorId}
            onProfileChange={onProfileChange}
            onConfirm={() => {
              action
                .mutateAsync({
                  matterId,
                  itemId: item.id,
                  action: 'dispatch',
                  // 🔴 不传 profile：服务端从 item 的 `exec_profile` 冻结（上面那颗 Select 改的
                  // 就是它）。传一份等于把同一个真值写两遍。
                  executorId: executorId === BUILTIN_EXECUTOR ? null : executorId
                })
                .then(() => setLauncherOpen(false), actionFailed)
            }}
          />
        )}
      </div>

      <ItemDepsSection matterId={matterId} itemId={item.id} deps={deps} />

      {dispatches.length > 0 && (
        <div className="mt-1.5">
          <button
            type="button"
            onClick={() => setHistoryOpen((open) => !open)}
            className="inline-flex items-center gap-1 text-micro text-ink-fg-3 transition-colors duration-fast hover:text-ink-fg-2"
          >
            {historyOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
            {t('matters.dispatch.history', { count: dispatches.length })}
          </button>
          {historyOpen && (
            <ul data-testid="item-dispatch-history" className="mt-1 space-y-1 pl-4">
              {dispatches.map((dispatch) => {
                const sessionId = sessionIdFor(dispatch)
                return (
                  <li key={dispatch.id} className="flex flex-wrap items-center gap-1.5">
                    <MatterDispatchStateBadge state={dispatch.state} />
                    <span className="text-micro text-ink-fg-3">
                      {t('matters.dispatch.attempt', { count: dispatch.attempt_count })}
                    </span>
                    <span className="text-micro text-ink-fg-3">
                      {formatMatterAgo(dispatch.dispatched_at, now, locale)}
                    </span>
                    <span className="text-micro text-ink-fg-3">
                      {executorLabel(dispatch.executor_id, agents, t)}
                    </span>
                    {/* 失败原因原样写在行上 —— 「挂了但不说为什么」是这一批要修的东西。 */}
                    {typeof dispatch.error?.code === 'string' && (
                      <span className="text-micro text-fail">
                        {runErrorText(String(dispatch.error.code), t)}
                      </span>
                    )}
                    {/* 🔴 配不到会话的轮次**不画**这颗钮（还没建会话 / 老库没有 item_id / 会话已删）：
                        点了什么都不发生的入口比没有入口更糟。 */}
                    {sessionId !== null && (
                      <button
                        type="button"
                        data-testid="item-dispatch-session"
                        data-session={sessionId}
                        onClick={() => openSession(sessionId)}
                        className="inline-flex items-center gap-1 rounded-[var(--r-ctl)] px-1.5 py-0.5 text-micro text-ink-fg-3 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
                      >
                        <MessageSquare size={11} />
                        {t('matters.dispatch.openSession')}
                      </button>
                    )}
                  </li>
                )
              })}
              {sessionsQuery.isLoading && (
                <li className="flex items-center gap-1.5 text-aux text-ink-fg-3">
                  <Loader2 size={11} className="animate-spin" />
                  {t('common.loading')}
                </li>
              )}
              {sessionsQuery.isLoadingError && (
                <li role="alert" className="flex items-center gap-1.5 text-aux text-fail">
                  {t('matters.dispatch.sessionsLoadFailed')}
                  <button
                    type="button"
                    disabled={sessionsQuery.isFetching}
                    onClick={() => void sessionsQuery.refetch()}
                    className="rounded-[var(--r-ctl)] px-1.5 py-0.5 text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg disabled:opacity-50"
                  >
                    {t('common.reload')}
                  </button>
                </li>
              )}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

/** 派发入口：折叠时只有一颗按钮；展开后是「执行器 + 执行档 + 派发」三件。 */
function DispatchLauncher({
  open,
  agents,
  executorId,
  profile,
  pending,
  canDispatch,
  blockedHint,
  onOpenChange,
  onExecutorChange,
  onProfileChange,
  onConfirm
}: {
  open: boolean
  agents: readonly ReportAgentConfig[]
  executorId: string
  /** 没选过档、设置又还没读到时是 undefined：只说「按助手设置」，不猜是哪一档。 */
  profile: MatterItemExecProfile | undefined
  pending: boolean
  /** 已完成 / 已取消的行动项不给派发入口（服务端也会拒）。 */
  canDispatch: boolean
  /** 被没完成的前置挡住时的说明（同「交给助手」那一句）；非空时入口不可点，服务端也会拒 */
  blockedHint: string | null
  onOpenChange(open: boolean): void
  onExecutorChange(id: string): void
  onProfileChange(profile: MatterItemExecProfile): void
  onConfirm(): void
}): React.ReactElement | null {
  const { t } = useTranslation()
  const microCls = useCjkMonoSwap('text-micro')
  if (!canDispatch) return null
  if (!open) {
    const start = (
      <button
        type="button"
        data-testid="item-dispatch-start"
        // aria-disabled 而不是原生 disabled：原生禁用的按钮收不到悬停，说明出不来
        aria-disabled={blockedHint !== null || undefined}
        onClick={() => {
          if (blockedHint === null) onOpenChange(true)
        }}
        className="inline-flex items-center gap-1 rounded-[var(--r-ctl)] px-1.5 py-0.5 text-micro text-ink-fg-3 transition-colors duration-fast ease-standard hover:bg-ink-3 hover:text-ink-fg aria-disabled:opacity-50 aria-disabled:hover:bg-transparent aria-disabled:hover:text-ink-fg-3"
      >
        <Bot size={11} />
        {t('matters.dispatch.start')}
      </button>
    )
    return blockedHint === null ? (
      start
    ) : (
      <HoverTip asChild text={blockedHint}>
        {start}
      </HoverTip>
    )
  }
  return (
    <div
      data-testid="item-dispatch-launcher"
      className="flex flex-wrap items-center gap-2 rounded-[var(--r-ctl)] border border-ink-border bg-ink-2/70 px-2 py-1.5"
    >
      <Select value={executorId} onValueChange={onExecutorChange}>
        <SelectTrigger
          aria-label={t('matters.dispatch.executor')}
          className="h-7 w-auto min-w-[9rem] gap-1 text-micro"
        >
          {executorLabel(executorId, agents, t)}
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={BUILTIN_EXECUTOR}>{t('matters.dispatch.builtinExecutor')}</SelectItem>
          {agents.map((agent) => (
            <SelectItem key={agent.id} value={agent.id}>
              {agent.title}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select
        value={profile ?? ''}
        onValueChange={(next) => onProfileChange(next as MatterItemExecProfile)}
      >
        <SelectTrigger
          aria-label={t('matters.dispatch.profile')}
          className={cn('h-7 w-auto min-w-[9rem] gap-1', microCls)}
        >
          {profile
            ? t(`matters.dispatch.profiles.${profile}`)
            : t('matters.dispatch.profileFromSettings')}
        </SelectTrigger>
        <SelectContent>
          {/* 🔴 词表里有三档，这里只渲染两档：`edit_with_approval` 在提案制引擎里与
              `propose_only` 行为暂无差异，摆出来就是假选项（`matterDispatchVocab` 的
              `MATTER_EXEC_PROFILE_OPTIONS` 是那份取舍的单源）。 */}
          {MATTER_EXEC_PROFILE_OPTIONS.map((option) => (
            <SelectItem key={option} value={option}>
              <span className="flex flex-col">
                <span>{t(`matters.dispatch.profiles.${option}`)}</span>
                <span className={cn('text-ink-fg-3', microCls)}>
                  {t(`matters.dispatch.profileHints.${option}`)}
                </span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <button
        type="button"
        disabled={pending || blockedHint !== null}
        onClick={onConfirm}
        className={cn(
          'inline-flex h-7 items-center gap-1 rounded-md bg-[rgb(var(--c-accent))] px-2.5 font-medium',
          microCls,
          'leading-none text-[rgb(var(--c-accent-fg))] transition-opacity duration-fast hover:opacity-90 disabled:opacity-50'
        )}
      >
        <Send size={11} />
        {pending ? t('matters.dispatch.starting') : t('matters.dispatch.confirm')}
      </button>
      <button
        type="button"
        aria-label={t('matters.actions.cancel')}
        onClick={() => onOpenChange(false)}
        className="rounded-[var(--r-ctl)] p-1 text-ink-fg-3 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
      >
        <X size={12} />
      </button>
    </div>
  )
}
