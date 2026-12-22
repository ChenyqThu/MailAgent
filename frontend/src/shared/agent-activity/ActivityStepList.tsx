// 步骤流：每步一个状态图标；进行中的步骤带一行工作说明，最近有动静的那一步的说明有流光。
// 完成后清单按发牌的错开间隔淡出，收成一行摘要，产出卡片依次出场；摘要可以点开再看一遍步骤。
//
// 流光只有一处：焦点步骤由快照派生（latestRunningStep，并带最短停留；外面算好了可经 focusStepId 传入），
// 再经 useShimmerClaim 在全页范围内认领，所以多个清单同时存在时也只有一处在闪。
// 减少动效：说明静态加粗，写明「第 n / N 步」，环不转，不认领流光。
// 组件不持有运行状态，只持有焦点、折叠展开这些显示层状态。步骤标题、工作说明、工具结果等一律按纯文本渲染。

import { useEffect, useId, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronDown, Eye } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { ShimmerText } from '@shared/components/ShimmerText'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

import { latestRunningStep, pickFocusStepId, stepIconState } from './activity'
import { useShimmerClaim } from './claims'
import { useSharedMotion } from './motion-env'
import { OutputCard } from './OutputCard'
import { StepIcon } from './StepIcon'
import { SwapLine, type SwapTone } from './SwapLine'
import { ToolCallList, ToolToggle } from './ToolCalls'
import type {
  ActivityRun,
  ActivityStep,
  ActivityStepListProps,
  ActivityToolCall,
  StepIconState
} from './types'

/**
 * 焦点步骤：当前焦点结束或停下时立即换，否则至少停留 focusDwell 才跟到另一步的最新动静。
 * 立即换的部分在渲染期间派生（不读时钟），停留计时在 effect 和定时器里。
 */
function useFocusStepId(run: ActivityRun, dwellMs: number): string | null {
  const [focusId, setFocusId] = useState<string | null>(() => pickFocusStepId(run, null, 0, 0))
  const since = useRef(0)

  const next = pickFocusStepId(run, focusId, 0, dwellMs)
  if (next !== focusId) setFocusId(next)

  useEffect(() => {
    since.current = performance.now()
  }, [focusId])

  useEffect(() => {
    const candidate = latestRunningStep(run)
    if (!candidate || candidate.id === focusId) return
    const wait = Math.max(0, dwellMs - (performance.now() - since.current))
    const id = window.setTimeout(() => setFocusId(candidate.id), wait)
    return () => window.clearTimeout(id)
  }, [run, focusId, dwellMs])

  return focusId
}

const ACTIVE_STATUSES: ReadonlySet<ActivityStep['status']> = new Set([
  'running',
  'needs-me',
  'stalled',
  'stopped',
  'failed'
])

function lineToneOf(status: ActivityStep['status']): SwapTone {
  return status === 'stalled'
    ? 'warn'
    : status === 'stopped' || status === 'failed'
      ? 'fail'
      : status === 'needs-me'
        ? 'strong'
        : 'default'
}

/** 步骤上可以「实时观看」的调用：取最近一个带 live 的 */
function liveCallOf(step: ActivityStep): ActivityToolCall | undefined {
  return [...step.calls].reverse().find((c) => c.live !== undefined)
}

interface StepRowProps {
  step: ActivityStep
  run: ActivityRun
  index: number
  total: number
  /** 流光焦点 */
  focus: boolean
  claimKey: string
  onGoAnswer?: ActivityStepListProps['onGoAnswer']
  onWatchLive?: ActivityStepListProps['onWatchLive']
  renderStepExtra?: ActivityStepListProps['renderStepExtra']
}

function StepRow({
  step,
  run,
  index,
  total,
  focus,
  claimKey,
  onGoAnswer,
  onWatchLive,
  renderStepExtra
}: StepRowProps): React.JSX.Element {
  const { t } = useTranslation()
  const m = useSharedMotion()
  const microCls = useCjkMonoSwap('text-micro')
  const metaCls = useCjkMonoSwap('text-meta')
  const lineMinH = useCjkMonoSwap('min-h-4', 'min-h-5')
  const toolsId = useId()
  const [toolsOpen, setToolsOpen] = useState(false)
  const [lineMounted, setLineMounted] = useState(false)

  const active = ACTIVE_STATUSES.has(step.status)
  // 工作说明那一行：步骤结束后先淡出再卸载。不用 AnimatePresence——它会把旧的一帧（带着流光）留在页面上，
  // 和新焦点的流光同时存在；这里的一行始终是「活」的，step 一变流光立刻撤掉。
  if (active && !lineMounted) setLineMounted(true)
  const mountLine = active || lineMounted
  const shimmerOn = useShimmerClaim(
    `${claimKey}:${step.id}`,
    focus && step.status === 'running' && !m.reduced
  )
  const reducedFocus = m.reduced && focus && step.status === 'running'
  const liveCall =
    active && step.status !== 'stopped' && step.status !== 'failed' ? liveCallOf(step) : undefined
  const liveKind = liveCall?.live
  const { decisionId } = step
  const outputTitle = run.outputs.find((o) => o.id === step.outputIds[0])?.title
  const lineText = step.note ?? step.work ?? ''

  return (
    <motion.li
      layout="position"
      transition={{ layout: m.reduced ? m.instant : m.spring('layout') }}
      // 清单收起：每一行淡出，按发牌的错开间隔依次（最多 5 项，其余同时）
      exit={{
        opacity: 0,
        // 淡出用 120 ms 的 fade，不用 morph：清单离场要快，外框才能紧接着落位
        transition: m.reduced ? m.fade : { ...m.fade, delay: m.ms(m.dealDelay(index) ?? 0) / 1000 }
      }}
      data-step-id={step.id}
      data-step-status={step.status}
      data-focus={focus ? 'true' : 'false'}
      className="relative py-1.5"
    >
      <div className="flex items-start gap-2.5">
        <span className="flex h-6 shrink-0 items-center">
          <StepIcon state={stepIconState(step.status)} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-h-6 items-center gap-2">
            <span
              className={cn(
                'truncate transition-colors',
                metaCls,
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
              <span className={cn('min-w-0 truncate text-ink-fg-3', microCls)}>
                {t('agentActivity.stepOutput', { title: outputTitle })}
              </span>
            ) : null}
            <span className="ml-auto flex shrink-0 items-center gap-1">
              {reducedFocus ? (
                <span
                  data-step-counter=""
                  className={cn('mr-1 tabular-nums text-ink-fg-2', microCls)}
                >
                  {t('agentActivity.stepCounter', { index: index + 1, total })}
                </span>
              ) : null}
              {liveCall && liveKind && onWatchLive ? (
                <button
                  type="button"
                  data-live-peek-trigger=""
                  onClick={() => onWatchLive(step.id, liveCall.id, liveKind)}
                  className={cn(
                    'flex h-6 items-center gap-1 rounded-[var(--r-ctl)] px-1.5 text-ink-fg-2 transition-colors hover:bg-ink-fg/5 hover:text-ink-fg',
                    microCls
                  )}
                >
                  <Eye size={12} aria-hidden />
                  {t('agentActivity.watchLive')}
                </button>
              ) : null}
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
                <RunningLine work={step.work ?? ''} shimmer={shimmerOn} strong={reducedFocus} />
              ) : step.status === 'needs-me' ? (
                <div className={cn('flex items-center gap-2', lineMinH)}>
                  <SwapLine
                    text={t('agentActivity.waitingLine')}
                    tone="strong"
                    className="min-w-0"
                  />
                  {onGoAnswer && decisionId ? (
                    <button
                      type="button"
                      data-go-answer=""
                      onClick={() => onGoAnswer(decisionId, step.id)}
                      className={cn(
                        'shrink-0 rounded-[var(--r-ctl)] px-1 font-medium text-coral hover:bg-coral/10',
                        metaCls
                      )}
                    >
                      {t('agentActivity.goAnswer')}
                    </button>
                  ) : null}
                </div>
              ) : (
                <SwapLine text={lineText} tone={lineToneOf(step.status)} />
              )}
            </motion.div>
          ) : null}

          <AnimatePresence initial={false}>{renderStepExtra?.(step)}</AnimatePresence>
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
            <ToolCallList id={toolsId} calls={step.calls} />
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
  const m = useSharedMotion()
  const metaCls = useCjkMonoSwap('text-meta')
  const lineMinH = useCjkMonoSwap('min-h-4', 'min-h-5')
  const tr = m.reduced ? m.fade : m.spring('swap')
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
    <span className={cn('relative grid min-w-0 overflow-hidden', lineMinH, metaCls)}>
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
          transition={tr}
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
        transition={tr}
      >
        <span
          data-work-text=""
          data-shimmer={shimmer ? 'on' : 'off'}
          className={cn(
            shimmer
              ? 'inline-block max-w-full font-medium'
              : strong
                ? 'inline-block max-w-full truncate font-semibold text-ink-fg'
                : 'inline-block max-w-full truncate text-ink-fg-2'
          )}
        >
          {shimmer ? <ShimmerText text={work} periodMs={m.ms(m.tokens.shimmer.period)} /> : work}
        </span>
      </motion.span>
    </span>
  )
}

function StepListUl({
  run,
  claimKey,
  focusId,
  onGoAnswer,
  onWatchLive,
  renderStepExtra
}: {
  run: ActivityRun
  claimKey: string
  focusId: string | null
  onGoAnswer?: ActivityStepListProps['onGoAnswer']
  onWatchLive?: ActivityStepListProps['onWatchLive']
  renderStepExtra?: ActivityStepListProps['renderStepExtra']
}): React.JSX.Element {
  const m = useSharedMotion()
  return (
    <motion.ul
      data-step-list=""
      className="relative"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 1 }}
      transition={m.reduced ? m.fade : m.spring('swap')}
    >
      {run.steps.map((s, i) => (
        <StepRow
          key={s.id}
          step={s}
          run={run}
          index={i}
          total={run.steps.length}
          focus={focusId === s.id}
          claimKey={claimKey}
          onGoAnswer={onGoAnswer}
          onWatchLive={onWatchLive}
          renderStepExtra={renderStepExtra}
        />
      ))}
    </motion.ul>
  )
}

function SummaryRow({
  text,
  icon,
  open,
  onToggle
}: {
  text: string
  icon: StepIconState
  open: boolean
  onToggle: () => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const m = useSharedMotion()
  const microCls = useCjkMonoSwap('text-micro')
  const metaCls = useCjkMonoSwap('text-meta')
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
      <StepIcon state={icon} />
      <span className={cn('min-w-0 flex-1 truncate text-ink-fg', metaCls)}>{text}</span>
      <span className={cn('flex shrink-0 items-center gap-1 text-ink-fg-3', microCls)}>
        {open ? t('agentActivity.collapseSteps') : t('agentActivity.expandSteps')}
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

export function ActivityStepList({
  run,
  claimKey,
  onGoAnswer,
  onWatchLive,
  onOpenOutput,
  collapseWhenDone = true,
  renderStepExtra,
  focusStepId,
  className
}: ActivityStepListProps): React.JSX.Element {
  const m = useSharedMotion()
  const derivedFocusId = useFocusStepId(run, m.ms(m.run.focusDwell))
  const focusId = focusStepId === undefined ? derivedFocusId : focusStepId
  const done = run.phase === 'done'
  // 没有总结就没有可收成的一行，完成后清单保持展开
  const collapsing = collapseWhenDone && !!run.summary

  // 完成后：清单是否被手动展开；清单是否已经离场（摘要和产出卡片在它之后出现）。
  // 挂载时已经是完成态（例如从后端取回的历史运行）没有离场动画，直接算离场完成。
  const [expandedByUser, setExpandedByUser] = useState(false)
  const [collapsed, setCollapsed] = useState(done)
  const [seenRunId, setSeenRunId] = useState(run.id)
  if (seenRunId !== run.id) {
    setSeenRunId(run.id)
    setExpandedByUser(false)
    setCollapsed(done)
  } else if (!done && (expandedByUser || collapsed)) {
    setExpandedByUser(false)
    setCollapsed(false)
  }

  const showSteps = !done || !collapsing || expandedByUser
  const showOutputs = done && (!collapsing || collapsed)
  const frameT = m.reduced ? m.instant : m.spring('layout')

  return (
    <motion.div
      layout="position"
      transition={frameT}
      data-activity-steps=""
      data-phase={run.phase}
      className={cn('relative', className)}
    >
      {done && collapsing && collapsed ? (
        <SummaryRow
          text={run.summary ?? ''}
          icon={run.summaryIcon ?? 'done'}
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
          <StepListUl
            key="steps"
            run={run}
            claimKey={claimKey}
            focusId={focusId}
            onGoAnswer={onGoAnswer}
            onWatchLive={onWatchLive}
            renderStepExtra={renderStepExtra}
          />
        ) : null}
      </AnimatePresence>

      {showOutputs ? (
        <div
          data-output-grid=""
          className="mt-2.5 grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-2"
        >
          {run.outputs.map((o, i) => (
            <OutputCard
              key={o.id}
              output={o}
              index={i}
              lead={m.run.outputLead}
              onOpen={onOpenOutput}
            />
          ))}
        </div>
      ) : null}
    </motion.div>
  )
}
