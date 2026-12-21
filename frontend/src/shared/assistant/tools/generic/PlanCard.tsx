import { useId, useState } from 'react'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'
import { Ban, CheckCircle2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'

import { cn } from '@shared/lib/cn'
import { StepIcon, type StepIconState } from '@shared/agent-activity'
import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import type { PlanStepStatus, PlanUpdateValue } from '../../plan'
import { useInsideProcessTimeline } from './processTimelineContext'

const STATUS_STYLES: Record<PlanStepStatus, string> = {
  pending: 'border-ink-border-soft bg-ink-2 text-ink-fg-3',
  in_progress: 'border-coral/30 bg-coral/10 text-coral',
  done: 'border-ok/30 bg-ok/10 text-ok',
  blocked: 'border-fail/30 bg-fail/10 text-fail',
  unavailable: 'border-warn/30 bg-warn/10 text-warn'
}

const STATUSES = new Set<PlanStepStatus>([
  'pending',
  'in_progress',
  'done',
  'blocked',
  'unavailable'
])

/** 步骤图标走共享 `StepIcon`：同一步的状态变化是同一组形状的变形，减少动效时直接切换、环不转。
 *  `unavailable` 没有对应的步骤图标态，保留原图标。 */
const STEP_ICON_STATE: Record<Exclude<PlanStepStatus, 'unavailable'>, StepIconState> = {
  pending: 'todo',
  in_progress: 'running',
  done: 'done',
  blocked: 'failed'
}

function iconFor(status: PlanStepStatus): React.ReactNode {
  if (status === 'unavailable') return <Ban size={14} />
  return <StepIcon state={STEP_ICON_STATE[status]} className="h-3.5 w-3.5" />
}

/** 轨道段是静态色：进行中那一步的图标已经在转，轨道再脉动就是第二处循环。 */
function railSegmentClass(status: PlanStepStatus): string {
  if (status === 'done') return 'bg-ok/50'
  if (status === 'in_progress') return 'bg-coral/60'
  if (status === 'blocked') return 'bg-fail/50'
  if (status === 'unavailable') return 'bg-warn/50'
  return 'bg-ink-border-soft'
}

function asPlan(value: unknown): PlanUpdateValue | null {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (typeof record.goal !== 'string' || !Array.isArray(record.steps)) return null
  const steps: PlanUpdateValue['steps'] = []
  for (const candidate of record.steps) {
    if (candidate == null || typeof candidate !== 'object' || Array.isArray(candidate)) return null
    const step = candidate as Record<string, unknown>
    if (
      typeof step.id !== 'string' ||
      typeof step.title !== 'string' ||
      typeof step.status !== 'string' ||
      !STATUSES.has(step.status as PlanStepStatus)
    ) {
      return null
    }
    steps.push({
      id: step.id,
      title: step.title,
      status: step.status as PlanStepStatus,
      ...(typeof step.note === 'string' && step.note ? { note: step.note } : {})
    })
  }
  return { goal: record.goal, steps }
}

/** Read-only plan artifact. Superseded updates folded into a process timeline render as a
 *  compact 1-line trace row; the latest top-level `plan_update` renders the live progress card. */
export function PlanCard({ args, result }: ToolCallMessagePartProps): React.JSX.Element {
  const { t } = useTranslation()
  const microCls = useCjkMonoSwap('text-micro')
  const insideTimeline = useInsideProcessTimeline()
  const [showFolded, setShowFolded] = useState(false)
  const foldedRegionId = useId()
  const plan = asPlan(result) ?? asPlan(args)

  if (plan === null) {
    return (
      <section className="my-1.5 rounded-lg border border-ink-border-soft bg-ink-2 px-3 py-2.5">
        <p className="text-aux font-medium text-ink-fg">{t('chat.planCard.title')}</p>
        <p className="mt-1 text-meta text-ink-fg-3">{t('chat.planCard.invalid')}</p>
      </section>
    )
  }

  const doneCount = plan.steps.filter((s) => s.status === 'done').length
  const totalCount = plan.steps.length

  if (insideTimeline) {
    return (
      <div
        data-testid="plan-card-compact"
        className="flex min-w-0 items-center gap-2 py-0.5 text-aux text-ink-fg-2"
      >
        <CheckCircle2 size={13} className="shrink-0 text-ok" />
        <span className="shrink-0">
          {t('chat.planCard.updatedStep', { done: doneCount, total: totalCount })}
        </span>
        {plan.goal ? (
          <span className="min-w-0 truncate text-ink-fg-3" title={plan.goal}>
            {plan.goal}
          </span>
        ) : null}
      </div>
    )
  }

  let completedPrefixCount = 0
  for (const step of plan.steps) {
    if (step.status === 'done') {
      completedPrefixCount += 1
    } else {
      break
    }
  }
  const foldedCount = completedPrefixCount > 2 ? completedPrefixCount - 2 : 0
  const foldedSteps = foldedCount > 0 ? plan.steps.slice(0, foldedCount) : []
  const visibleSteps = foldedCount > 0 ? plan.steps.slice(foldedCount) : plan.steps

  const renderStepItems = (
    steps: PlanUpdateValue['steps'],
    roundFirstTop: boolean,
    roundLastBottom: boolean
  ): React.ReactNode =>
    steps.map((step, index) => {
      const isFirst = roundFirstTop && index === 0
      const isLast = roundLastBottom && index === steps.length - 1
      return (
        <li
          key={step.id}
          className="relative flex min-w-0 items-start gap-2 pb-2.5 pl-5 last:pb-0"
        >
          <span
            aria-hidden="true"
            className={cn(
              'absolute bottom-0 left-1.5 top-0 w-0.5',
              isFirst && 'top-1 rounded-t-full',
              isLast && 'bottom-1 rounded-b-full',
              railSegmentClass(step.status)
            )}
          />
          <span
            className={cn(
              'mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5',
              microCls,
              STATUS_STYLES[step.status]
            )}
            aria-label={t(`chat.planCard.status.${step.status}`)}
          >
            {iconFor(step.status)}
            {t(`chat.planCard.status.${step.status}`)}
          </span>
          <div className="min-w-0">
            <p className="text-aux font-medium text-ink-fg">{step.title}</p>
            {step.note ? <p className="mt-0.5 text-meta text-ink-fg-3">{step.note}</p> : null}
          </div>
        </li>
      )
    })

  return (
    <section
      className="my-1.5 rounded-lg border border-ink-border-soft bg-ink-2 px-3 py-2.5"
      aria-label={t('chat.planCard.title')}
    >
      <p className="text-micro font-medium uppercase tracking-wide text-ink-fg-3">
        {t('chat.planCard.title')}
      </p>
      <h4 className="mt-1 text-sm font-semibold text-ink-fg">{plan.goal}</h4>
      {foldedCount > 0 ? (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setShowFolded((open) => !open)}
            aria-expanded={showFolded}
            aria-controls={foldedRegionId}
            className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-meta text-ink-fg-3 transition-colors duration-fast hover:bg-ink-3/60 hover:text-ink-fg-1"
          >
            <CollapseChevron expanded={showFolded} size={12} />
            <span>{t('chat.planCard.completedFolded', { count: foldedCount })}</span>
          </button>
          <CollapsibleRegion expanded={showFolded} id={foldedRegionId} bodyClassName="pt-1.5">
            <ol>{renderStepItems(foldedSteps, true, false)}</ol>
          </CollapsibleRegion>
        </div>
      ) : null}
      <ol className={foldedCount > 0 ? 'mt-2' : 'mt-2.5'}>
        {renderStepItems(visibleSteps, foldedCount === 0, true)}
      </ol>
    </section>
  )
}
