// 运行面板：任务头部 + 共享步骤流（@shared/agent-activity 的 ActivityStepList）。
//
// 完成这一段的编排（一气呵成，清单、摘要、产出卡片在步骤流里）：
//   1. 最后一步的图标变形成勾，停一拍（脚本里最后一步完成到 run-done 之间的间隔）；
//   2. run-done：助手标记换成勾，头部那句换成「已完成 · 3 份产出」，清单的行按 40 ms 错开淡出；
//   3. 清单离场后，一行摘要「5 步 · 3 分钟 · 3 份产出」淡入，外框用 layout 弹簧一次落到最终高度，
//      产出卡片在摘要出现后按 deal 依次出场；
//   4. 摘要可以点开，再看一遍步骤。
// 外框是一个独立的绝对定位层（layout 动画），内容不是它的子节点，所以文字不会被拉伸。
// 原型自己的两块示意（「去回答」展开的决策卡预览、「看它在做什么」的浮层）经 renderStepExtra 挂在步骤下面。
//
// 减少动效：清单 120 ms 淡出，摘要和产出卡片一次显示，外框直接到位。

import { useCallback, useEffect, useState } from 'react'
import { LayoutGroup, motion } from 'motion/react'

import {
  ActivityStepList,
  AssistantMark,
  SwapLine,
  type ActivityStep
} from '@shared/agent-activity'
import { cn } from '@shared/lib/cn'

import type { RunOutput } from '../../fixtures'
import { useKnobs, useLabMotion } from '../../lab'
import { AnswerPeek } from './AnswerPeek'
import { LivePeek } from './LivePeek'
import type { RunSimulation } from './sim/useRunSimulation'
import { useRunView } from './sim/view'
import { knobs } from './tokens'

export interface RunPanelProps {
  sim: RunSimulation
  /** 点产出卡片；不传则卡片不可点 */
  onOpenOutput?: (output: RunOutput) => void
  /** 画外框和头部（缺省 true）。嵌进任务行展开区时传 false：只留清单、摘要和产出 */
  chrome?: boolean
  /** 点步骤上的「去回答」：给了就交给外部（「今天」页把牌堆里那张卡调到最前），不展开示意预览 */
  onGoAnswer?: (decisionId: string) => void
  className?: string
}

export function RunPanel({
  sim,
  onOpenOutput,
  chrome = true,
  onGoAnswer,
  className
}: RunPanelProps): React.JSX.Element {
  const m = useLabMotion()
  const k = useKnobs(knobs)
  const { snapshot: snap } = sim
  const { run, phase, variant } = snap
  const view = useRunView(snap, k.doneHold)
  const script = variant.script

  // 「去回答」展开预览的那一步；「看它在做什么」浮层开在哪一步
  const [answerFor, setAnswerFor] = useState<string | null>(null)
  const [liveFor, setLiveFor] = useState<string | null>(null)
  const closeLive = useCallback(() => setLiveFor(null), [])
  // 那一步不再能实时观看（完成、受阻、重置）时浮层跟着收起
  const liveStep = run.steps.find((s) => s.id === liveFor)
  const liveOpen =
    !!liveStep &&
    (liveStep.status === 'running' ||
      liveStep.status === 'needs-me' ||
      liveStep.status === 'stalled') &&
    liveStep.calls.some((c) => c.live !== undefined)
  useEffect(() => {
    if (liveFor !== null && !liveOpen) setLiveFor(null)
  }, [liveFor, liveOpen])

  const renderStepExtra = (step: ActivityStep): React.ReactNode[] => {
    const extra: React.ReactNode[] = []
    if (step.status === 'needs-me' && answerFor === step.id && step.decisionId) {
      extra.push(<AnswerPeek key="answer" decisionId={step.decisionId} onAnswered={sim.answer} />)
    }
    if (liveOpen && liveFor === step.id) {
      const call = [...step.calls].reverse().find((c) => c.live !== undefined)
      extra.push(
        <LivePeek
          key="live"
          tool={call?.label ?? ''}
          work={step.work ?? ''}
          stepId={step.id}
          onClose={closeLive}
        />
      )
    }
    return extra
  }

  const frameT = m.reduced ? m.instant : m.spring('layout')

  return (
    <LayoutGroup>
      <section
        data-run-panel=""
        data-phase={phase}
        data-run-paused={snap.paused ? 'true' : 'false'}
        data-focus-id={snap.focusId ?? ''}
        className={cn('relative', chrome && 'run-surface rounded-[var(--r-card)]', className)}
      >
        {/* 外框：独立的一层，高度变化时用 layout 弹簧一次过渡 */}
        {chrome ? (
          <motion.div
            layout
            aria-hidden
            transition={frameT}
            className="run-frame absolute inset-0"
            style={{ borderRadius: 12 }}
          />
        ) : null}

        {chrome ? (
        <motion.header
          layout="position"
          transition={frameT}
          className="relative flex items-center gap-3 px-3.5 pb-1.5 pt-3"
        >
          <AssistantMark state={view.mark} size={32} count={view.markCount} />
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-aux font-medium text-ink-fg">{script.title}</h3>
            <SwapLine text={view.line} tone={view.tone} />
          </div>
          <div className="shrink-0 text-right">
            <SwapLine
              align="right"
              textClassName="text-micro tabular-nums"
              text={snap.started ? `已完成 ${view.doneCount} / ${view.total} 步` : `共 ${view.total} 步`}
            />
          </div>
        </motion.header>
        ) : null}

        <ActivityStepList
          run={run}
          claimKey={script.id}
          focusStepId={snap.focusId}
          className={chrome ? 'px-3.5 pb-3 pt-1' : 'px-1'}
          onOpenOutput={onOpenOutput}
          onGoAnswer={(decisionId, stepId) => {
            if (onGoAnswer) onGoAnswer(decisionId)
            else setAnswerFor((v) => (v === stepId ? null : stepId))
          }}
          onWatchLive={(stepId) => setLiveFor((v) => (v === stepId ? null : stepId))}
          renderStepExtra={renderStepExtra}
        />
      </section>
    </LayoutGroup>
  )
}
