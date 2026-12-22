// 任务行下面的助手步骤：在做的时候一直显示，跑完后收成一行摘要，停在半路的给出下一步。
//
// 计划目标、步骤标题、备注、工作说明都来自模型，只当纯文本渲染（阶段 1B 契约 S5）。

import { useCallback, useState } from 'react'
import { AnimatePresence } from 'motion/react'

import { ActivityStepList } from '@shared/agent-activity'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

import { DispatchEndNotice } from '../assistant/DispatchEndNotice'
import { LiveActivityPeek } from '../assistant/LiveActivityPeek'
import { watchLive } from '../assistant/liveWatch'
import type { MatterRunStepsEntry } from '../steps/runSteps'

export function MatterTaskSteps({ entry }: { entry: MatterRunStepsEntry }): React.ReactElement {
  const metaCls = useCjkMonoSwap('text-meta')
  const [peekStepId, setPeekStepId] = useState<string | null>(null)
  const closePeek = useCallback(() => setPeekStepId(null), [])
  return (
    <div data-testid="matter-task-steps" data-dispatch={entry.dispatchId}>
      {entry.planGoal ? (
        <p data-plan-goal="" className={cn('break-words text-ink-fg-2', metaCls)}>
          {entry.planGoal}
        </p>
      ) : null}
      <ActivityStepList
        run={entry.run}
        claimKey={`matter-run:${entry.dispatchId}`}
        className="mt-1"
        onWatchLive={(stepId, _callId, kind) => {
          if (watchLive(kind) !== 'peek') return
          setPeekStepId((current) => (current === stepId ? null : stepId))
        }}
        renderStepExtra={(step) =>
          peekStepId === step.id ? <LiveActivityPeek key="live-peek" onClose={closePeek} /> : null
        }
      />
      <AnimatePresence initial={false}>
        {entry.endClass ? (
          <DispatchEndNotice
            key={`${entry.dispatchId}:${entry.endClass}`}
            entry={entry}
            endClass={entry.endClass}
          />
        ) : null}
      </AnimatePresence>
    </div>
  )
}
