// 事项页的开头：标题、当前状态，一行小字段（目标、完成标志、截止、在等谁），和打开右侧面板的入口。
// 调用方按事项给 key：这里每个控件都有自己的编辑态，留着就会写进下一条事项。

import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type {
  Matter,
  MatterGoalCheck,
  MatterMutationResult,
  MatterPatchInput,
  MatterStakeholder
} from '@shared/api/types/matter'
import { CollapseChevron } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import { formatMatterDay } from '@shared/lib/matterDerive'

import { MatterDatePicker } from '../MatterDatePicker'
import type { MatterPanel } from '../matterWorkspaceStore'
import { MATTER_TONE_TEXT_CLASS, matterDueTone } from '../matterVocab'
import {
  MATTER_FACT_CLASS,
  MATTER_FACT_LABEL_CLASS,
  MatterWaitingBar
} from './MatterDetailControls'
import { MatterGoalChecks } from './MatterGoalChecks'
import { MatterStateLine } from './MatterStateLine'
import { MatterTitleEditor } from './MatterTitleEditor'

export interface MatterPanelEntry {
  id: MatterPanel
  /** null = 没有数量可报，或还没读出来 */
  count: number | null
  /** 有待确认的资料建议 */
  suggested?: boolean
  failed?: boolean
}

export function MatterHeader({
  matter,
  now,
  stakeholders,
  isSaving,
  goalCheckAdding,
  waitingEditing,
  onWaitingEditingChange,
  onSave,
  onDue,
  onWaitingSave,
  onGoalChecksAdd,
  onGoalChecksToggle,
  onGoalCheckRemove,
  onRegenerate,
  regenerating,
  panels,
  activePanel,
  onPanel,
  onWriteGoal
}: {
  matter: Matter
  now: number
  stakeholders: readonly MatterStakeholder[]
  isSaving(field: keyof MatterPatchInput): boolean
  goalCheckAdding: boolean
  waitingEditing: boolean
  onWaitingEditingChange(editing: boolean): void
  onSave(input: MatterPatchInput, onSaved?: (result: MatterMutationResult) => void): void
  onDue(due: number | null): void
  onWaitingSave(context: Record<string, unknown> | null, onSaved?: () => void): void
  onGoalChecksAdd(goalChecks: MatterGoalCheck[], onSaved: () => void): void
  onGoalChecksToggle(goalChecks: MatterGoalCheck[]): void
  onGoalCheckRemove(remaining: MatterGoalCheck[]): void
  onRegenerate?: () => void
  regenerating: boolean
  panels: readonly MatterPanelEntry[]
  activePanel: MatterPanel | null
  onPanel(panel: MatterPanel): void
  /** 目标还空着时的入口：打开「助手该知道什么」并直接进编辑 */
  onWriteGoal(): void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const [checksOpen, setChecksOpen] = useState(false)
  const [dueOpen, setDueOpen] = useState(false)
  const dueRef = useRef<HTMLButtonElement>(null)
  const goal = matter.goal.trim()
  const checks = matter.goal_checks ?? []
  const checksDone = checks.filter((check) => check.done).length
  const dueTone = matterDueTone(matter.due_at, now)

  return (
    <header>
      <div className="group/title flex min-h-7 items-center gap-1.5">
        <MatterTitleEditor
          matterId={matter.public_id}
          title={matter.title}
          saving={isSaving('title')}
          onSave={(title, onSaved) => onSave({ title }, onSaved)}
        />
      </div>
      <div className="mt-0.5">
        <MatterStateLine
          matter={matter}
          saving={isSaving('current_summary')}
          now={now}
          onSummarySave={(current_summary, onSaved) => onSave({ current_summary }, onSaved)}
          onRegenerate={onRegenerate}
          regenerating={regenerating}
        />
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-5 gap-y-0.5">
        <button
          type="button"
          onClick={() => (goal ? onPanel('brief') : onWriteGoal())}
          className={MATTER_FACT_CLASS}
        >
          {goal ? (
            <>
              <span className={MATTER_FACT_LABEL_CLASS}>{t('matters.state.goalLabel')}</span>
              <span className="line-clamp-2 min-w-0">{goal}</span>
            </>
          ) : (
            <span className="text-ink-fg-3">{t('matters.page.goalAdd')}</span>
          )}
        </button>
        <button
          type="button"
          aria-expanded={checksOpen}
          onClick={() => setChecksOpen(!checksOpen)}
          className={cn(MATTER_FACT_CLASS, 'tabular-nums')}
        >
          {checks.length === 0 ? (
            <span className="text-ink-fg-3">{t('matters.page.checksAdd')}</span>
          ) : (
            <>
              <span className={MATTER_FACT_LABEL_CLASS}>{t('matters.state.goalChecks')}</span>
              <span className={cn(checksDone === checks.length && 'text-ok')}>
                {checksDone}/{checks.length}
              </span>
              <CollapseChevron expanded={checksOpen} size={11} className="self-center" />
            </>
          )}
        </button>
        {matter.due_at !== null ? (
          <span className="relative inline-flex">
            <button
              ref={dueRef}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={dueOpen}
              disabled={isSaving('due_at')}
              onClick={() => setDueOpen(!dueOpen)}
              className={cn(MATTER_FACT_CLASS, 'whitespace-nowrap tabular-nums')}
            >
              <span className={MATTER_FACT_LABEL_CLASS}>{t('matters.page.dueLabel')}</span>
              <span
                className={
                  dueTone === null || dueTone === 'neutral'
                    ? undefined
                    : MATTER_TONE_TEXT_CLASS[dueTone]
                }
              >
                {formatMatterDay(matter.due_at, now, i18n.language)}
              </span>
            </button>
            <MatterDatePicker
              open={dueOpen}
              onClose={() => setDueOpen(false)}
              value={matter.due_at}
              now={now}
              triggerRef={dueRef}
              ariaLabel={t('matters.datePicker.label')}
              portal
              onSelect={(next) => {
                if (next !== matter.due_at) onDue(next)
                setDueOpen(false)
              }}
            />
          </span>
        ) : null}
        <MatterWaitingBar
          waitingContext={matter.waiting_context}
          stakeholders={stakeholders}
          saving={isSaving('waiting_context')}
          editing={waitingEditing}
          onEditingChange={onWaitingEditingChange}
          onSave={onWaitingSave}
        />
      </div>
      {checksOpen ? (
        <div className="mt-2">
          <MatterGoalChecks
            goalChecks={checks}
            saving={goalCheckAdding}
            onAdd={onGoalChecksAdd}
            onToggle={onGoalChecksToggle}
            onRemove={onGoalCheckRemove}
          />
        </div>
      ) : null}
      <nav
        aria-label={t('matters.page.panels.label')}
        className="-mx-2 mt-3 flex flex-wrap gap-0.5"
      >
        {panels.map(({ id, count, suggested, failed }) => {
          const active = id === activePanel
          const note = failed
            ? t('matters.context.loadIncomplete')
            : suggested
              ? t('matters.page.suggested')
              : null
          const entry = (
            <button
              type="button"
              data-panel-entry={id}
              aria-pressed={active}
              onClick={() => onPanel(id)}
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-[var(--r-ctl)] px-2 text-aux transition-colors duration-fast ease-standard focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
                active
                  ? 'bg-ink-fg/[0.07] text-ink-fg'
                  : 'text-ink-fg-2 hover:bg-ink-fg/[0.05] hover:text-ink-fg'
              )}
            >
              {t(`matters.page.panels.${id}`)}
              {count !== null && count > 0 ? (
                <span className="tabular-nums text-ink-fg-3">{count}</span>
              ) : null}
              {note ? (
                <span
                  role="img"
                  aria-label={note}
                  className={cn('size-1.5 rounded-full', failed ? 'bg-warn' : 'bg-ai')}
                />
              ) : null}
            </button>
          )
          return note ? (
            <HoverTip key={id} asChild text={note}>
              {entry}
            </HoverTip>
          ) : (
            <span key={id} className="contents">
              {entry}
            </span>
          )
        })}
      </nav>
    </header>
  )
}
