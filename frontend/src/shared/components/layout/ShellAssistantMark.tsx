// 外壳上的助手标记（阶段 1B 契约 7.2「外壳一处」，位置按 Q3 的默认值放在标题栏铃铛左边）。
//
// 状态：有待决卡为「等我」并带数字；否则有排队中或执行中的派发为「执行中」；否则休息。
// 读取中、读失败（还没有任何一次成功的数据）按休息显示：这里只是提示，不报错。
// 16 号标记本身不画计数胶囊（mark-geometry 的 capH 为 0），数字放在标记右边。
// 循环由 AssistantMark 自己认领（共享层契约 2.4）：事项页任务行的标记执行中时它变静帧。
// 事项功能关闭时不显示，判据和侧栏「事项」格相同（useMattersEnabled）。

import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { AssistantMark, MarkLabel, type AssistantState } from '@shared/agent-activity'
import { useMattersEnabled, useRunningItemDispatches } from '@shared/components/matters/hooks'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useDecisionQueue } from '@shared/decisions/useDecisionQueue'
import { cn } from '@shared/lib/cn'

/** 和「今天」页同一个查询键（qk.decisions.list({})），共用缓存 */
const ALL_DECISIONS = {}

function ShellAssistantMarkButton(): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const decisions = useDecisionQueue(ALL_DECISIONS)
  // query-optional: 只决定标记画「执行中」还是休息，读不到按休息
  const running = useRunningItemDispatches()
  const waitingCount = decisions.cards.length
  const state: AssistantState =
    waitingCount > 0 ? 'waiting' : (running.data?.items.length ?? 0) > 0 ? 'running' : 'resting'
  const label =
    state === 'waiting'
      ? t('titleBar.assistantMark.waiting', { count: waitingCount })
      : t(`titleBar.assistantMark.${state}`)

  return (
    <HoverTip asChild side="bottom" text={label}>
      <button
        type="button"
        onClick={() => void navigate({ to: '/today' })}
        aria-label={label}
        data-shell-assistant-mark=""
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        className={cn(
          'flex items-center gap-1 px-1.5 py-1 rounded',
          'hover:bg-ink-3 active:bg-ink-4 transition-colors duration-fast'
        )}
      >
        <AssistantMark state={state} size={16} />
        {state === 'waiting' ? (
          // 数字只给看：按钮的无障碍名称已经带了数字，不重复播报
          <span aria-hidden className="tabular-nums">
            <MarkLabel
              text={waitingCount > 99 ? '99+' : String(waitingCount)}
              size={16}
              tone="strong"
            />
          </span>
        ) : null}
      </button>
    </HoverTip>
  )
}

export function ShellAssistantMark(): React.ReactElement | null {
  const mattersEnabled = useMattersEnabled()
  if (!mattersEnabled) return null
  return <ShellAssistantMarkButton />
}
