import { useId, useState } from 'react'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'
import { Ban } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { StepIcon, type StepIconState } from '@shared/agent-activity'
import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { StatusText, type StatusTextTone } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'
import type { PlanStepStatus, PlanUpdateValue } from '../../plan'
import { CardHead } from '../_cardShell'
import { useInsideProcessTimeline } from './processTimelineContext'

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
  if (status === 'unavailable') return <Ban size={14} className="text-ink-fg-3" />
  return <StepIcon state={STEP_ICON_STATE[status]} className="h-3.5 w-3.5" />
}

/** 平常的状态是中性色，走不下去的那一步才上色。 */
const STATUS_TONE: Partial<Record<PlanStepStatus, StatusTextTone>> = {
  blocked: 'fail',
  unavailable: 'warn'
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
  const insideTimeline = useInsideProcessTimeline()
  const [showFolded, setShowFolded] = useState(false)
  const foldedRegionId = useId()
  const plan = asPlan(result) ?? asPlan(args)

  if (plan === null) {
    return (
      <Surface className="my-2">
        <CardHead title={t('chat.planCard.title')} />
        <p className="text-aux text-ink-fg-3">{t('chat.planCard.invalid')}</p>
      </Surface>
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
        <StepIcon state="done" className="h-3.5 w-3.5" />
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

  const renderStepItems = (steps: PlanUpdateValue['steps']): React.ReactNode =>
    steps.map((step) => (
      <li key={step.id} className="flex min-w-0 items-start gap-2.5 py-1">
        <span className="mt-[3px] inline-flex shrink-0">{iconFor(step.status)}</span>
        <div className="min-w-0 flex-1">
          <p className="text-body text-ink-fg">{step.title}</p>
          {step.note ? <p className="text-aux text-ink-fg-2">{step.note}</p> : null}
        </div>
        <StatusText tone={STATUS_TONE[step.status]} icon={null} className="mt-px shrink-0">
          {t(`chat.planCard.status.${step.status}`)}
        </StatusText>
      </li>
    ))

  return (
    <Surface role="group" className="my-2" aria-label={t('chat.planCard.title')}>
      <CardHead
        title={t('chat.planCard.title')}
        status={
          <span className="shrink-0 text-aux tabular-nums text-ink-fg-2">
            {doneCount}/{totalCount}
          </span>
        }
      />
      {plan.goal ? <p className="mb-1.5 text-aux text-ink-fg-2">{plan.goal}</p> : null}
      {foldedCount > 0 ? (
        <div className="mb-0.5">
          <button
            type="button"
            onClick={() => setShowFolded((open) => !open)}
            aria-expanded={showFolded}
            aria-controls={foldedRegionId}
            className="inline-flex items-center gap-2.5 rounded-[var(--r-tag)] py-1 text-aux text-ink-fg-2 transition-colors duration-fast hover:text-ink-fg"
          >
            <CollapseChevron expanded={showFolded} size={14} />
            <span>{t('chat.planCard.completedFolded', { count: foldedCount })}</span>
          </button>
          <CollapsibleRegion expanded={showFolded} id={foldedRegionId}>
            <ol>{renderStepItems(foldedSteps)}</ol>
          </CollapsibleRegion>
        </div>
      ) : null}
      <ol>{renderStepItems(visibleSteps)}</ol>
    </Surface>
  )
}
