// 「需要我」里对不上任务的一件：整件事项的提案、提醒、助手的建议。行首是类型图标，不能勾选。

import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import { AssistantMark } from '@shared/agent-activity'
import { KIND_ICON } from '@shared/decisions/kindIcon'
import { agoText, useTextCtx } from '@shared/decisions/deckText'
import type { DecisionDeckStore, DeckState } from '@shared/decisions/types'
import { CollapsibleRegion } from '@shared/components/ui/collapsible'
import { cn } from '@shared/lib/cn'

import { MatterDecision } from '../assistant/MatterDecision'
import { decisionLines } from '../assistant/matterDecisionRows'
import type { RowDecision } from '../assistant/useMatterDecisions'
import { TASK_ROW_ATTR } from './taskFocus'

export function MatterDecisionRow({
  decision,
  store,
  state,
  now,
  open,
  onToggle,
  onClose
}: {
  decision: RowDecision
  store: DecisionDeckStore
  state: DeckState
  now: number
  open: boolean
  onToggle(): void
  onClose(): void
}): React.ReactElement {
  const { t } = useTranslation()
  const ctx = useTextCtx()
  const bodyId = useId()
  const { card, entry } = decision
  const Icon = KIND_ICON[card.kind]
  const kind = card.dto?.start?.source_kind
  // 整理提议说的是收集箱里的几条任务，没有单独的来源。
  const start =
    kind && kind !== 'quick_add' && card.dto?.start?.suggestion_kind !== 'organize' ? kind : null
  return (
    <li
      data-open={open || undefined}
      className={cn(
        'rounded-[var(--r-card)] transition-[background-color,margin] duration-fast ease-standard',
        open && 'my-1 bg-[var(--surface-card)]'
      )}
    >
      <div
        // 整行都能点；键盘和读屏走标题那颗按钮。
        onClick={(event) => {
          if (!(event.target as Element).closest('button')) onToggle()
        }}
        className={cn(
          'flex cursor-default items-center gap-[5px] rounded-[var(--r-card)] pl-[5px] pr-2.5',
          'transition-colors duration-fast ease-standard',
          !open && 'hover:bg-ink-fg/[0.04]'
        )}
      >
        <span className="grid size-7 shrink-0 place-items-center text-ink-fg-2">
          <Icon size={16} aria-hidden />
        </span>
        <div className="min-w-0 flex-1 py-[7px]">
          <button
            type="button"
            {...{ [TASK_ROW_ATTR]: card.id }}
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={onToggle}
            className="block w-full rounded-[var(--r-ctl)] text-left text-body leading-5 text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
          >
            <span className={cn('break-words', open ? 'block' : 'line-clamp-2')}>
              {decisionLines(card).lead}
            </span>
          </button>
          <p className="truncate text-aux text-coral">
            {start ? (
              <>
                <span className="text-ink-fg-3">{t(`matters.tasks.source.${start}`)} · </span>
                {t('matters.tasks.suggested')}
              </>
            ) : (
              card.source.via
            )}
          </p>
        </div>
        <span className="flex shrink-0 items-center gap-2.5 text-meta tabular-nums text-ink-fg-3">
          {agoText(ctx, card.source.sinceMs, now)}
          <span aria-hidden className="grid size-5 place-items-center">
            <AssistantMark state="waiting" size={20} autoRest />
          </span>
        </span>
      </div>
      <CollapsibleRegion expanded={open || entry === null} id={bodyId} unmountOnExit>
        <MatterDecision store={store} state={state} decision={decision} titled onClose={onClose} />
      </CollapsibleRegion>
    </li>
  )
}
