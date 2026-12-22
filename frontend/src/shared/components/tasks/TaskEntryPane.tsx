// 右边那一块按选中的是什么分：任务、对不上任务的决策卡、放到稍后的建议、正在加的一条。

import { useTranslation } from 'react-i18next'

import type { DecisionDeckStore, DeckState } from '@shared/decisions/types'

import { DecisionCard, TaskDetail } from './TaskDetail'
import type { TaskItemWrites } from '../matters/detail/useTaskItemWrites'
import { MatterLink } from './MatterLink'
import { TaskLaterDetail } from './TaskLaterDetail'
import { TaskPane, TaskPaneMeta, TaskPaneTitle } from './TaskPane'
import type { TaskEntry } from './taskRows'
import { TaskSourceLabel } from './TaskSourceLabel'

export function TaskEntryPane({
  entry,
  store,
  state,
  assistantAvailable,
  now,
  locale,
  writes,
  moveBlocked,
  onMove,
  onLeave,
  onBack
}: {
  entry: TaskEntry
  store: DecisionDeckStore | null
  state: DeckState | null
  assistantAvailable: boolean
  now: number
  locale: string
  writes: TaskItemWrites
  moveBlocked: string | null
  onMove(anchor: Element | null): void
  onLeave(): void
  onBack(): void
}): React.ReactElement {
  const { t } = useTranslation()
  if (entry.kind === 'task') {
    return (
      <TaskDetail
        key={entry.key}
        entry={entry}
        store={store}
        state={state}
        assistantAvailable={assistantAvailable}
        now={now}
        locale={locale}
        writes={writes}
        moveBlocked={moveBlocked}
        onMove={onMove}
        onLeave={onLeave}
        onBack={onBack}
      />
    )
  }
  const place = entry.matter?.publicId ? <MatterLink matter={entry.matter} /> : null
  return (
    <TaskPane key={entry.key} onBack={onBack}>
      <TaskPaneTitle>{entry.title}</TaskPaneTitle>
      <TaskPaneMeta>
        {entry.kind === 'adding' ? (
          t('tasks.adding')
        ) : (
          <>
            {entry.kind === 'card' && !entry.decision.card.dto?.start ? (
              <span>{entry.decision.card.source.via}</span>
            ) : (
              <TaskSourceLabel source={entry.source} />
            )}
            {place}
          </>
        )}
      </TaskPaneMeta>
      {entry.kind === 'card' && store && state ? (
        <DecisionCard
          store={store}
          state={state}
          decision={entry.decision}
          titled
          onLeave={onLeave}
        />
      ) : null}
      {entry.kind === 'later' ? (
        <div className="mt-5 max-w-[680px]">
          <TaskLaterDetail
            suggestion={entry.suggestion}
            assistantAvailable={assistantAvailable}
            now={now}
            locale={locale}
          />
        </div>
      ) : null}
    </TaskPane>
  )
}
