// 「助手正在做」的一条只读行。
//
// 视觉密度照 `notifications/NotificationPanel::NotificationRow`（26px 图标容器 + 标题/时间一行
// + 摘要一行），triage 说明是一等字段：为什么这条在这里，直接写在行上。
//
// 行上没有任何作答入口（阶段 1B 契约 4.6）：四类待办只在「需要我」的牌堆里作答，批准只在
// 会话页的审批卡上作答。行主动作只有两种：派发去事项页，运行去会话页看执行记录。

import { useTranslation } from 'react-i18next'
import type { LucideIcon } from 'lucide-react'

import { AssistantMark, type AssistantState } from '@shared/agent-activity'
import { RunStateBadge } from '@shared/components/agents/custom-agent/RunStateBadge'
import { MatterDispatchStateBadge } from '@shared/components/matters/MatterDispatchStateBadge'
import { DISPATCH_CANCEL_SCOPE } from '@shared/components/matters/useCancelDispatch'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { ageLabel } from '@shared/lib/ageLabel'
import { cn } from '@shared/lib/cn'
import { useDeferredHidden } from '@shared/lib/deferredCommit'

import type { TodayGroupId, TodayItem } from './todayGroups'
import { TODAY_GROUP_TONE, TODAY_SOURCE_ICONS, TODAY_TONE_CLASS } from './todayVocab'

/** 相对时间的适用窗（同 NotificationPanel：过了一天就报绝对日期，「30 天前」没有信息量）。 */
const RELATIVE_WINDOW_MS = 24 * 60 * 60 * 1000

export interface TodayRowHandlers {
  /** 打开事项详情（派发所属的事项）。 */
  onOpenMatter(publicId: string): void
  /** 打开该次 run 的执行记录（headless 会话）。 */
  onOpenRecord(sessionId: number): void
}

/** 行首的助手标记：排队中休息，执行中执行中。其余读态用源图标。 */
function markStateOf(item: TodayItem): AssistantState | null {
  if (item.state === 'queued') return 'resting'
  if (item.state === 'running') return 'running'
  return null
}

export function TodayItemRow({
  item,
  groupId,
  nowMs,
  handlers
}: {
  item: TodayItem
  groupId: TodayGroupId
  /** 由页面统一注入的「此刻」—— 逐行各读一次 `Date.now()` 会让同一屏的相对时间基准不一致，
   *  也过不了 react-hooks/purity。 */
  nowMs: number
  handlers: TodayRowHandlers
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const toneClass = TODAY_TONE_CLASS[TODAY_GROUP_TONE[groupId]]
  const icon = TODAY_SOURCE_ICONS[item.source]
  const markState = markStateOf(item)

  const age = nowMs - item.at
  const time =
    item.at <= 0
      ? ''
      : age < RELATIVE_WINDOW_MS
        ? ageLabel(t, age)
        : new Date(item.at).toLocaleDateString(i18n.language, { month: 'numeric', day: 'numeric' })

  // 事项页那边正在撤销窗口里取消的派发，这里同样显示「正在取消」。
  const cancelingIds = useDeferredHidden(DISPATCH_CANCEL_SCOPE)
  const canceling = item.source === 'dispatch' && cancelingIds.has(String(item.link.dispatchId))

  let primary: (() => void) | null = null
  if (item.source === 'dispatch') {
    const publicId = item.link.matterPublicId
    primary = () => handlers.onOpenMatter(publicId)
  } else if (item.link.sessionId != null) {
    const sessionId = item.link.sessionId
    primary = () => handlers.onOpenRecord(sessionId)
  }

  const face = (
    <>
      {markState === null ? (
        <RowFace icon={icon} iconClass={toneClass.icon} />
      ) : (
        <span className="mt-px grid size-[26px] shrink-0 place-items-center">
          <AssistantMark state={markState} size={16} />
        </span>
      )}
      <RowBody item={item} time={time} canceling={canceling} />
    </>
  )

  return (
    <div data-testid="today-item" data-source={item.source}>
      <div
        className={cn(
          'group relative flex items-start gap-2.5 px-3 py-2.5',
          'border-b border-[var(--hairline)] last:border-b-0',
          'transition-colors duration-fast hover:bg-ink-3'
        )}
      >
        {/* 主区：有落点才是按钮。没有的（无会话的 run）渲染成静态块 ——
            一个按了没反应的按钮比不可点更糟。 */}
        {primary === null ? (
          <span className="flex min-w-0 flex-1 gap-2.5 text-left">{face}</span>
        ) : (
          <button
            type="button"
            data-today-row={item.id}
            onClick={primary}
            className="flex min-w-0 flex-1 gap-2.5 text-left"
          >
            {face}
          </button>
        )}
      </div>
    </div>
  )
}

function RowFace({ icon, iconClass }: { icon: LucideIcon; iconClass: string }): React.ReactElement {
  const Icon = icon
  return (
    <span
      className={cn('mt-px grid size-[26px] shrink-0 place-items-center rounded-lg', iconClass)}
    >
      <Icon size={14} strokeWidth={2} />
    </span>
  )
}

function RowBody({
  item,
  time,
  canceling
}: {
  item: TodayItem
  time: string
  /** 这次派发正在撤销窗口里等待取消。 */
  canceling: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="flex items-baseline justify-between gap-2">
        <span className="truncate text-aux font-medium text-ink-fg">{item.title}</span>
        <span className="flex shrink-0 items-baseline gap-1.5">
          {/* run 的 9 值读态原样透传（RunStateBadge 是穷举 switch + assertNever）——
              `succeeded + paused_handoff` 永远画成「等待审批」而不是「成功完成」。 */}
          {item.source === 'run' && <RunStateBadge state={item.state} />}
          {/* 派发的执行态同理原样透传（`matterDispatchVocab` 的穷举表）——「等你回答」与
              「失败」在这里就必须一眼分得开（warn 琥珀 vs critical 红）。 */}
          {item.source === 'dispatch' &&
            (canceling ? (
              <span className="text-aux text-ink-fg-3">{t('matters.dispatch.canceling')}</span>
            ) : (
              <MatterDispatchStateBadge state={item.state} />
            ))}
          {time.length > 0 && <span className="font-mono text-micro text-ink-fg-3">{time}</span>}
        </span>
      </span>
      {/* 派发行的标题是**行动项**，所以「哪件事」得另占一行（run 的标题本身就是 agent）。 */}
      {item.source === 'dispatch' && item.matterTitle.length > 0 && (
        <span className="mt-0.5 truncate text-micro text-ink-fg-3">{item.matterTitle}</span>
      )}
      {/* triage 说明：一等字段，行上直读；原始码 / 原文只在悬停时给。 */}
      {item.triageLogic.length > 0 &&
        (item.triageDetail ? (
          <HoverTip asChild side="bottom" text={item.triageDetail}>
            <span className="mt-0.5 line-clamp-2 text-meta text-ink-fg-2">{item.triageLogic}</span>
          </HoverTip>
        ) : (
          <span className="mt-0.5 line-clamp-2 text-meta text-ink-fg-2">{item.triageLogic}</span>
        ))}
    </span>
  )
}
