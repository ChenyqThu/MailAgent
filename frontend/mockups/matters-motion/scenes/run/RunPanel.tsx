// 运行面板：任务头部 + 步骤清单 + 完成后的摘要与产出卡片。
//
// 完成这一段的编排（一气呵成）：
//   1. 最后一步的图标变形成勾，停一拍（脚本里最后一步完成到 run-done 之间的间隔）；
//   2. run-done：助手标记换成勾，头部那句换成「已完成 · 3 份产出」，清单的行按 40 ms 错开淡出；
//   3. 清单离场后，一行摘要「5 步 · 3 分钟 · 3 份产出」淡入，外框用 layout 弹簧一次落到最终高度，
//      产出卡片在摘要出现后按 deal 依次出场；
//   4. 摘要可以点开，再看一遍步骤。
// 外框是一个独立的绝对定位层（layout 动画），内容不是它的子节点，所以文字不会被拉伸。
//
// 减少动效：清单 120 ms 淡出，摘要和产出卡片一次显示，外框直接到位。

import { useEffect, useState } from 'react'
import { AnimatePresence, LayoutGroup, motion } from 'motion/react'
import { ChevronDown } from 'lucide-react'

import { cn } from '@shared/lib/cn'

import type { RunOutput } from '../../fixtures'
import { useKnobs, useLabMotion } from '../../lab'
import { AssistantMark } from '../../parts/AssistantMark'
import { StepIcon } from '../../parts/StepIcon'
import { OutputCard } from './OutputCard'
import { StepList } from './StepList'
import { SwapLine } from './SwapLine'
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
  const { run, phase, variant, epoch } = snap
  const view = useRunView(snap, k.doneHold)
  const script = variant.script
  const done = phase === 'done'

  // 完成后：清单是否被手动展开；清单是否已经离场过一次（摘要和产出卡片在它之后出现）
  const [expandedByUser, setExpandedByUser] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  useEffect(() => {
    setExpandedByUser(false)
    setCollapsed(false)
  }, [epoch])

  const showSteps = !done || expandedByUser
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

        <motion.div
          layout="position"
          transition={frameT}
          className={cn('relative', chrome ? 'px-3.5 pb-3 pt-1' : 'px-1')}
        >
          {done && collapsed ? (
            <SummaryRow
              text={run.summary ?? ''}
              open={expandedByUser}
              onToggle={() => setExpandedByUser((v) => !v)}
            />
          ) : null}

          <AnimatePresence
            initial={false}
            onExitComplete={() => {
              // 清单离场之后：摘要出现，产出卡片出场
              if (done) setCollapsed(true)
            }}
          >
            {showSteps ? (
              <StepList
                key="steps"
                steps={run.steps}
                defs={script.steps}
                focusId={snap.focusId}
                runKey={script.id}
                failure={variant.failure === 'error'}
                onAnswered={sim.answer}
                onGoAnswer={onGoAnswer}
              />
            ) : null}
          </AnimatePresence>

          {done && collapsed ? (
            <div
              data-output-grid=""
              className="mt-2.5 grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-2"
            >
              {run.outputs.map((o, i) => (
                <OutputCard
                  key={o.id}
                  output={o}
                  index={i}
                  lead={k.outputLead}
                  onOpen={onOpenOutput}
                />
              ))}
            </div>
          ) : null}
        </motion.div>
      </section>
    </LayoutGroup>
  )
}

function SummaryRow({
  text,
  open,
  onToggle
}: {
  text: string
  open: boolean
  onToggle: () => void
}): React.JSX.Element {
  const m = useLabMotion()
  return (
    <motion.button
      type="button"
      data-run-summary=""
      aria-expanded={open}
      onClick={onToggle}
      className="flex h-8 w-full items-center gap-2.5 rounded-[var(--r-ctl)] px-1 text-left transition-colors hover:bg-ink-fg/5"
      initial={{ opacity: 0, y: m.reduced ? 0 : 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={m.reduced ? m.fade : m.spring('swap')}
    >
      <StepIcon state="done" />
      <span className="min-w-0 flex-1 truncate text-meta text-ink-fg">{text}</span>
      <span className="flex shrink-0 items-center gap-1 text-micro text-ink-fg-3">
        {open ? '收起步骤' : '展开步骤'}
        <motion.span
          className="inline-grid"
          initial={false}
          animate={{ rotate: open ? 180 : 0 }}
          transition={m.reduced ? m.instant : m.spring('swap')}
        >
          <ChevronDown size={12} />
        </motion.span>
      </span>
    </motion.button>
  )
}
