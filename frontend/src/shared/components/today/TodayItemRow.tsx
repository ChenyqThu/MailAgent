// 「正在做」的一行：谁在做、做的是什么、走到哪一步、用了多久。没做成的写原因。
//
// 四类待办只在「需要我」的牌堆里作答，批准只在会话页的审批卡上作答，行上都没有入口（阶段 1B
// 契约 4.6）。点一行只有两种去处：派发去任务页，运行去会话页看执行记录。没做成的行右边有
// 「再运行一次」和「忽略」，由 TodayDoing 传进来。

import { useTranslation } from 'react-i18next'

import type { AssistantState } from '@shared/agent-activity'
import { AssistantMark, MarkIndicator } from '@shared/agent-activity/AssistantMark'
import { latestRunningStep } from '@shared/agent-activity/activity'
import type { AgentAvatarConfig } from '@shared/api/types'
import { AgentAvatar } from '@shared/components/agents/AgentAvatar'
import { useMatterRunSteps } from '@shared/components/matters/steps/useMatterRunSteps'
import { DISPATCH_CANCEL_SCOPE } from '@shared/components/matters/useCancelDispatch'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { formatDuration } from '@shared/format'
import { useNowTick } from '@shared/hooks/useNowTick'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { ageLabel } from '@shared/lib/ageLabel'
import { cn } from '@shared/lib/cn'
import { useDeferredHidden } from '@shared/lib/deferredCommit'

import type { TodayDispatchItem, TodayItem } from './todayGroups'

/** 相对时间的适用窗（同 NotificationPanel：过了一天就报绝对日期，「30 天前」没有信息量）。 */
const RELATIVE_WINDOW_MS = 24 * 60 * 60 * 1000

export interface TodayRowHandlers {
  /** 打开这条任务。 */
  onOpenTask(itemId: number): void
  /** 打开该次 run 的执行记录（headless 会话）。 */
  onOpenRecord(sessionId: number): void
}

interface RowProps<T extends TodayItem = TodayItem> {
  item: T
  /** 由页面统一注入的「此刻」—— 逐行各读一次 `Date.now()` 会让同一屏的相对时间基准不一致，
   *  也过不了 react-hooks/purity。 */
  nowMs: number
  avatarOf(agentId: string): AgentAvatarConfig | null
  handlers: TodayRowHandlers
  /** 行尾的按钮，和行按钮是兄弟。 */
  actions?: React.ReactNode
}

export function TodayItemRow({ item, ...props }: RowProps): React.ReactElement {
  const { t } = useTranslation()
  if (item.source === 'dispatch') return <DispatchRow item={item} {...props} />
  return (
    <RowShell
      item={item}
      {...props}
      line={
        item.state === 'failed'
          ? [item.triageLogic || t('today.doing.failed')]
          : [t(`today.doing.${stateWord(item)}`), item.triageLogic]
      }
      startedAt={item.at}
    />
  )
}

function DispatchRow({ item, ...props }: RowProps<TodayDispatchItem>): React.ReactElement {
  const { t } = useTranslation()
  // 事项页那边正在撤销窗口里取消的派发，这里同样显示「正在停下」。
  const canceling = useDeferredHidden(DISPATCH_CANCEL_SCOPE).has(String(item.link.dispatchId))
  // query-optional: 读不到就不写到了哪一步，行上仍有状态
  const { data: entries } = useMatterRunSteps(item.link.matterPublicId, item.state !== 'failed')
  const entry = entries?.find(({ dispatchId }) => dispatchId === item.link.dispatchId)
  const step = entry ? latestRunningStep(entry.run)?.title : undefined
  const status = canceling
    ? t('matters.dispatch.canceling')
    : item.state === 'failed'
      ? item.triageLogic || t('today.doing.failed')
      : item.state === 'queued' && entry?.waitingOn === 'same_matter'
        ? t('assistant.task.waitingSameMatter')
        : (step ?? t(`today.doing.${stateWord(item)}`))
  return (
    <RowShell
      item={item}
      {...props}
      line={[status, item.matterTitle]}
      startedAt={entry?.run.startedAt || item.at}
    />
  )
}

function stateWord(item: TodayItem): 'queued' | 'running' {
  return item.state === 'queued' ? 'queued' : 'running'
}

function markStateOf(item: TodayItem): AssistantState {
  if (item.state === 'running') return 'running'
  return item.state === 'failed' ? 'error' : 'resting'
}

function RowShell({
  item,
  nowMs,
  avatarOf,
  handlers,
  actions,
  line,
  startedAt
}: RowProps & {
  /** 第二行，空的部分不写 */
  line: readonly string[]
  startedAt: number
}): React.ReactElement {
  const smallCls = useCjkMonoSwap('text-meta')
  const second = <span className="line-clamp-2">{line.filter(Boolean).join(' · ')}</span>
  const face = (
    <>
      <RowMark item={item} avatarOf={avatarOf} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-body text-ink-fg">{item.title}</span>
        <span className={cn('text-ink-fg-3', smallCls)}>
          {item.triageDetail ? (
            <HoverTip asChild side="bottom" text={item.triageDetail}>
              {second}
            </HoverTip>
          ) : (
            second
          )}
        </span>
      </span>
      <span className={cn('shrink-0 tabular-nums text-ink-fg-3', smallCls)}>
        {item.state === 'running' ? (
          <Elapsed sinceMs={startedAt} />
        ) : (
          <When atMs={item.at} nowMs={nowMs} />
        )}
      </span>
    </>
  )

  let open: (() => void) | null = null
  if (item.source === 'dispatch') {
    const { itemId } = item.link
    open = () => handlers.onOpenTask(itemId)
  } else if (item.link.sessionId !== null) {
    const { sessionId } = item.link
    open = () => handlers.onOpenRecord(sessionId)
  }

  const box = 'flex min-w-0 flex-1 items-center gap-3 py-[7px] pl-2.5 text-left'
  return (
    <div
      data-testid="today-item"
      data-source={item.source}
      data-state={item.state}
      className={cn(
        '-mx-2.5 flex items-center gap-1 rounded-[var(--r-card)]',
        actions ? 'pr-1' : 'pr-2.5',
        open !== null && 'transition-colors duration-fast hover:bg-ink-fg/[0.04]'
      )}
    >
      {/* 有落点才是按钮。没有的（无会话的 run）渲染成静态块 —— 一个按了没反应的按钮比不可点更糟。 */}
      {open === null ? (
        <div className={box}>{face}</div>
      ) : (
        <button
          type="button"
          data-today-row={item.id}
          onClick={open}
          className={cn(
            box,
            'rounded-[var(--r-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70'
          )}
        >
          {face}
        </button>
      )}
      {actions ? <span className="flex shrink-0 items-center">{actions}</span> : null}
    </div>
  )
}

/** 谁在做：主助手用助手自己的样子，自定义智能体用它的头像。 */
function RowMark({ item, avatarOf }: Pick<RowProps, 'item' | 'avatarOf'>): React.ReactElement {
  const state = markStateOf(item)
  if (item.agentId === null) {
    return <AssistantMark state={state} size={20} className="shrink-0" />
  }
  return (
    <span className="relative size-5 shrink-0">
      <AgentAvatar agentId={item.agentId} config={avatarOf(item.agentId)} size={20} />
      <MarkIndicator state={state} size={20} />
    </span>
  )
}

/** 每秒走字，只有这一小块重绘。 */
function Elapsed({ sinceMs }: { sinceMs: number }): React.ReactElement {
  const { i18n } = useTranslation()
  const now = useNowTick(1000)
  return (
    <span data-testid="today-elapsed">
      {formatDuration(Math.max(0, Math.floor((now - sinceMs) / 1000)), i18n.language)}
    </span>
  )
}

function When({ atMs, nowMs }: { atMs: number; nowMs: number }): React.ReactElement | null {
  const { t, i18n } = useTranslation()
  if (atMs <= 0) return null
  const age = Math.max(0, nowMs - atMs)
  return (
    <>
      {age < RELATIVE_WINDOW_MS
        ? ageLabel(t, age)
        : new Date(atMs).toLocaleDateString(i18n.language, { month: 'numeric', day: 'numeric' })}
    </>
  )
}
