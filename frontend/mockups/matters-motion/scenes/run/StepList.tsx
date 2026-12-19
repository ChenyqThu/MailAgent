// 步骤清单：每步一个状态图标；进行中的步骤带一行工作说明，最近有输出的那一步的说明有流光。
//
// 流光只有一处：焦点步骤由引擎判定（snapshot.focusId），再经 useShimmerClaim 在全页范围内认领，
// 所以多个清单同时存在时也只有一处在闪。减少动效：说明静态加粗，写明「第 n / N 步」，环不转。

import { useEffect, useId, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'

import { cn } from '@shared/lib/cn'

import type { RunStepDef, RunStepState, RunStepStatus } from '../../fixtures'
import { useLabMotion } from '../../lab'
import { StepIcon, type StepIconState } from '../../parts/StepIcon'
import { AnswerPeek } from './AnswerPeek'
import { LivePeek } from './LivePeek'
import { useShimmerClaim } from './sim/shimmer'
import { SwapLine } from './SwapLine'
import { ToolCallList, ToolToggle } from './ToolCalls'

export interface StepRowProps {
  step: RunStepState
  def: RunStepDef
  index: number
  total: number
  /** 引擎判定的流光焦点 */
  focus: boolean
  /** 流光认领的前缀：同一次运行用同一个，例如运行脚本 id */
  runKey: string
  /** 出错变体：被阻塞的这一步显示失败，最后一次工具调用的结果用失败色 */
  failure?: boolean
  /** 点「已回答」 */
  onAnswered?: () => void
  /** 点「去回答」：给了就交给外部（例如把牌堆里那张卡调到最前），不再展开示意预览 */
  onGoAnswer?: (decisionId: string) => void
  /** 进入列表时的序号，用来错开（最多 5 项） */
  enterIndex?: number
}

export function stepIconState(status: RunStepStatus, failure?: boolean): StepIconState {
  switch (status) {
    case 'pending':
      return 'todo'
    case 'running':
      return 'running'
    case 'needs-me':
      return 'waiting'
    case 'stalled':
      return 'stuck'
    case 'blocked':
      return failure ? 'failed' : 'stopped'
    case 'done':
      return 'done'
  }
}

const LIVE_TOOLS = new Set(['Browser Use', 'Computer Use'])

export function StepRow({
  step,
  def,
  index,
  total,
  focus,
  runKey,
  failure,
  onAnswered,
  onGoAnswer
}: StepRowProps): React.JSX.Element {
  const m = useLabMotion()
  const toolsId = useId()
  const [toolsOpen, setToolsOpen] = useState(false)
  const [answerOpen, setAnswerOpen] = useState(false)
  const [lineMounted, setLineMounted] = useState(false)

  const active =
    step.status === 'running' ||
    step.status === 'needs-me' ||
    step.status === 'stalled' ||
    step.status === 'blocked'
  // 工作说明那一行：步骤结束后先淡出再卸载。不用 AnimatePresence——它会把旧的一帧（带着流光）留在页面上，
  // 和新焦点的流光同时存在；这里的一行始终是「活」的，step 一变流光立刻撤掉。
  useEffect(() => {
    if (active) setLineMounted(true)
  }, [active])
  const mountLine = active || lineMounted
  const shimmerOn = useShimmerClaim(`${runKey}:${step.id}`, focus && step.status === 'running' && !m.reduced)
  const reducedFocus = m.reduced && focus && step.status === 'running'
  const lastCall = step.calls[step.calls.length - 1]
  const failedCallId = step.status === 'blocked' && failure ? lastCall?.id : undefined
  const live = LIVE_TOOLS.has(def.tool) && active && step.status !== 'blocked'
  const outputTitle = step.outputs[0]?.title

  const lineTone =
    step.status === 'stalled'
      ? 'warn'
      : step.status === 'blocked'
        ? 'fail'
        : step.status === 'needs-me'
          ? 'strong'
          : 'default'

  return (
    <motion.li
      layout="position"
      transition={{ layout: m.reduced ? m.instant : m.spring('layout') }}
      // 清单收起：每一行淡出，按发牌的错开间隔依次（最多 5 项，其余同时）
      exit={{
        opacity: 0,
        // 淡出用 120 ms 的 fade，不用 morph：清单离场要快，外框才能紧接着落位
        transition: m.reduced
          ? m.fade
          : { ...(m.fade as object), delay: (m.dealDelay(index) ?? 0) / 1000 / m.speed }
      }}
      data-step-id={step.id}
      data-step-status={step.status}
      data-focus={focus ? 'true' : 'false'}
      className="relative py-1.5"
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-[2px]">
          <StepIcon state={stepIconState(step.status, failure)} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-h-5 items-center gap-2">
            <span
              className={cn(
                'truncate text-meta transition-colors',
                step.status === 'pending'
                  ? 'text-ink-fg-3'
                  : step.status === 'done'
                    ? 'text-ink-fg-2'
                    : 'text-ink-fg'
              )}
            >
              {step.title}
            </span>
            {step.status === 'done' && outputTitle ? (
              <span className="min-w-0 truncate text-micro text-ink-fg-3">产出 · {outputTitle}</span>
            ) : null}
            <span className="ml-auto flex shrink-0 items-center gap-1">
              {reducedFocus ? (
                <span
                  data-step-counter=""
                  className="mr-1 text-micro tabular-nums text-ink-fg-2"
                >
                  第 {index + 1} / {total} 步
                </span>
              ) : null}
              {live ? <LivePeek tool={def.tool} work={step.work} /> : null}
              <ToolToggle
                calls={step.calls}
                open={toolsOpen}
                onToggle={() => setToolsOpen((v) => !v)}
                controlsId={toolsId}
              />
            </span>
          </div>

          {mountLine ? (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: active ? 1 : 0 }}
              transition={m.reduced ? m.fade : m.spring('swap')}
              onAnimationComplete={() => {
                if (!active) setLineMounted(false)
              }}
            >
              {step.status === 'running' ? (
                <RunningLine work={step.work} shimmer={shimmerOn} strong={reducedFocus} />
              ) : step.status === 'needs-me' ? (
                <div className="flex min-h-4 items-center gap-2">
                  <SwapLine text="停在这里，等我回答" tone="strong" className="min-w-0" />
                  <button
                    type="button"
                    data-go-answer=""
                    aria-expanded={answerOpen}
                    onClick={() => {
                      if (onGoAnswer && step.decisionId) onGoAnswer(step.decisionId)
                      else setAnswerOpen((v) => !v)
                    }}
                    className="shrink-0 rounded-[var(--r-ctl)] px-1 text-meta font-medium text-coral hover:bg-coral/10"
                  >
                    去回答
                  </button>
                </div>
              ) : (
                <SwapLine text={step.note ?? step.work} tone={lineTone} />
              )}
            </motion.div>
          ) : null}

          <AnimatePresence initial={false}>
            {step.status === 'needs-me' && answerOpen && step.decisionId && onAnswered ? (
              <AnswerPeek key="answer" decisionId={step.decisionId} onAnswered={onAnswered} />
            ) : null}
          </AnimatePresence>
        </div>
      </div>

      <AnimatePresence initial={false} mode="popLayout">
        {toolsOpen && step.calls.length > 0 ? (
          <motion.div
            key="tools"
            className="pl-[26px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={m.reduced ? m.fade : m.spring('swap')}
          >
            <ToolCallList id={toolsId} calls={step.calls} failedCallId={failedCallId} />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.li>
  )
}

/**
 * 进行中的工作说明。换句：旧句上移淡出、新句上移淡入（swap 弹簧）。
 * 旧句是单独一份静态文字（没有流光）：流光只在「现在这一句」上，换句瞬间也不会有两处。
 */
function RunningLine({
  work,
  shimmer,
  strong
}: {
  work: string
  shimmer: boolean
  strong: boolean
}): React.JSX.Element {
  const m = useLabMotion()
  const t = m.reduced ? m.fade : m.spring('swap')
  const dy = m.reduced ? 0 : 6
  const [leaving, setLeaving] = useState<{ id: number; text: string } | null>(null)
  const prev = useRef(work)
  const seq = useRef(0)
  useEffect(() => {
    if (prev.current === work) return
    setLeaving({ id: ++seq.current, text: prev.current })
    prev.current = work
  }, [work])
  return (
    <span className="relative grid min-h-4 min-w-0 overflow-hidden text-meta">
      {leaving ? (
        <motion.span
          key={leaving.id}
          aria-hidden
          className={cn(
            'col-start-1 row-start-1 block truncate',
            strong ? 'font-semibold text-ink-fg' : 'text-ink-fg-1'
          )}
          initial={{ opacity: 1, y: 0 }}
          animate={{ opacity: 0, y: -dy }}
          transition={t}
          onAnimationComplete={() => setLeaving((l) => (l && l.id === leaving.id ? null : l))}
        >
          {leaving.text}
        </motion.span>
      ) : null}
      <motion.span
        key={work}
        className="col-start-1 row-start-1 block min-w-0"
        initial={{ opacity: 0, y: dy }}
        animate={{ opacity: 1, y: 0 }}
        transition={t}
      >
        <span
          data-work-text=""
          data-shimmer={shimmer ? 'on' : 'off'}
          className={cn(
            'truncate',
            shimmer
              ? 'run-shimmer font-medium'
              : strong
                ? 'inline-block max-w-full font-semibold text-ink-fg'
                : 'inline-block max-w-full text-ink-fg-2'
          )}
        >
          {work}
        </span>
      </motion.span>
    </span>
  )
}

export interface StepListProps {
  steps: readonly RunStepState[]
  defs: readonly RunStepDef[]
  focusId: string | null
  runKey: string
  failure?: boolean
  onAnswered?: () => void
  /** 见 StepRowProps.onGoAnswer */
  onGoAnswer?: (decisionId: string) => void
  className?: string
}

export function StepList({
  steps,
  defs,
  focusId,
  runKey,
  failure,
  onAnswered,
  onGoAnswer,
  className
}: StepListProps): React.JSX.Element {
  const m = useLabMotion()
  return (
    <motion.ul
      data-step-list=""
      className={cn('relative', className)}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 1 }}
      transition={m.reduced ? m.fade : m.spring('swap')}
    >
      {steps.map((s, i) => (
        <StepRow
          key={s.id}
          step={s}
          def={defs.find((d) => d.id === s.id) ?? defs[i]!}
          index={i}
          total={steps.length}
          focus={focusId === s.id}
          runKey={runKey}
          failure={failure}
          onAnswered={onAnswered}
          onGoAnswer={onGoAnswer}
        />
      ))}
    </motion.ul>
  )
}
