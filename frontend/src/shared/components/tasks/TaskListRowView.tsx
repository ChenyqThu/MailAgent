// 任务页列表里的一行（react-window 的行组件）：组头、任务，或者 PlainTaskRow 的那几种。

import type { RowComponentProps } from 'react-window'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'

import { AssistantMark } from '@shared/agent-activity'
import { latestRunningStep } from '@shared/agent-activity/activity'
import type { MatterTask } from '@shared/api/matters'
import { ClockIcon, Loader2 } from '@shared/components/icons'
import type { PopmenuItem } from '@shared/components/ui/Popmenu'
import { agoText, useTextCtx } from '@shared/decisions/deckText'
import { KIND_ICON } from '@shared/decisions/kindIcon'
import { cn } from '@shared/lib/cn'
import { matterTitle } from '@shared/lib/matterTitle'

import { MatterTaskRowLine } from '../matters/detail/MatterTaskRow'
import { undoableResultOf, useUndoTaskResult } from '../matters/detail/useUndoTaskResult'
import { useTaskTitleDraft } from '../matters/detail/useTaskTitleDraft'
import { TASK_DROP_ATTR } from '../matters/move/taskDrag'
import type { MatterRunStepsEntry } from '../matters/steps/runSteps'
import { laterUntilText } from './laterText'
import { PlainTaskRow } from './PlainTaskRow'
import { groupDropId } from './taskDrop'
import { TaskGroupHead } from './TaskGroupHead'
import type { TaskEntry, TaskGroup, TaskListRow } from './taskRows'
import type { TaskKey } from './tasksStore'

export type TaskItemEntry = Extract<TaskEntry, { kind: 'task' }>

export interface TaskRowActions {
  open(entry: TaskEntry): void
  openInNewTab(entry: TaskItemEntry): void
  toggleGroup(id: string): void
  toggleDone(entry: TaskItemEntry): void
  rename(item: MatterTask, title: string): Promise<unknown>
  review(matterId: string, updateId: number): void
  menuItems(entry: TaskItemEntry): readonly PopmenuItem[]
  openMenu(
    event: { clientX: number; clientY: number; preventDefault(): void },
    entry: TaskItemEntry
  ): void
  hold(event: React.PointerEvent, item: MatterTask): void
  selectItem(item: MatterTask, range: boolean): void
  /** 不能移到别的事项的原因 */
  moveBlocked(item: MatterTask): string | null
}

export interface TaskRowProps {
  rows: readonly TaskListRow[]
  current: TaskKey | null
  now: number
  locale: string
  steps: ReadonlyMap<number, MatterRunStepsEntry>
  busyItemIds: ReadonlySet<number>
  cancelingIds: ReadonlySet<string>
  settlingIds: ReadonlyMap<number, unknown>
  draggingIds: readonly number[] | null
  selection: ReadonlySet<number> | null
  rename: { id: number; count: number }
  actions: TaskRowActions
}

export function TaskListRowView({
  index,
  style,
  ariaAttributes,
  rows,
  ...props
}: RowComponentProps<TaskRowProps>): React.ReactElement {
  const row = rows[index]!
  const drop = { [TASK_DROP_ATTR]: groupDropId(row.group) ?? undefined }
  if (row.kind === 'head') {
    return (
      <div style={style} {...ariaAttributes} {...drop} className="px-1.5">
        <TaskGroupHead
          group={row.group}
          collapsed={row.collapsed}
          onToggle={() => props.actions.toggleGroup(row.group.id)}
        />
      </div>
    )
  }
  const { entry, group } = row
  return (
    <div
      style={style}
      {...ariaAttributes}
      {...drop}
      data-task-entry={entry.key}
      className={cn('px-1.5', props.draggingIds?.some((id) => id === entry.key) && 'opacity-40')}
    >
      {entry.kind === 'task' ? (
        // 虚拟列表按位置复用行：换了任务就是另一行，编辑到一半的标题不能串过去
        <TaskItemRow key={entry.key} entry={entry} group={group} {...props} />
      ) : (
        <OtherRow entry={entry} group={group} {...props} />
      )}
    </div>
  )
}

function placeOf(entry: TaskEntry, group: TaskGroup, t: TFunction): string | undefined {
  if (group.label.by === 'matter' || entry.matter === null) return undefined
  return matterTitle(entry.matter.title, entry.matter.builtin, t)
}

type EntryRowProps = Omit<TaskRowProps, 'rows'> & { group: TaskGroup }

function TaskItemRow({
  entry,
  group,
  current,
  now,
  locale,
  steps,
  busyItemIds,
  cancelingIds,
  settlingIds,
  draggingIds,
  selection,
  rename,
  actions
}: EntryRowProps & { entry: TaskItemEntry }): React.ReactElement {
  const { t } = useTranslation()
  const { item, decision } = entry
  const latest = item.latest_dispatch ?? undefined
  const live = latest?.state === 'running' || latest?.state === 'queued'
  const run = live ? steps.get(latest.id) : undefined
  const busy = busyItemIds.has(item.id)
  const title = useTaskTitleDraft(
    item.title,
    busy,
    rename.id === item.id ? rename.count : 0,
    (next) => actions.rename(item, next)
  )
  const resultId = undoableResultOf(latest)
  const undoResult = useUndoTaskResult(item.matter_public_id)
  const blocked = actions.moveBlocked(item)
  const asking = decision !== undefined && decision.entry !== null
  const status =
    latest?.state === 'running'
      ? ((run && latestRunningStep(run.run)?.title) ?? t('matters.tasks.who.agentBusy'))
      : asking
        ? t('matters.tasks.who.agentAsks')
        : decision
          ? undefined
          : item.blocked
            ? t('tasks.blocked')
            : item.kind === 'action' && (item.status === 'open' || item.status === 'in_progress')
              ? t(`matters.item.status.${item.status}`)
              : undefined
  return (
    <MatterTaskRowLine
      item={item}
      latest={latest}
      entry={run}
      waitingOn={item.waiting_on_name === null ? undefined : { display_name: item.waiting_on_name }}
      blockers={[]}
      now={now}
      locale={locale}
      busy={busy}
      canceling={latest !== undefined && cancelingIds.has(String(latest.id))}
      settling={settlingIds.has(item.id)}
      source={group.label.by === 'source' ? undefined : t(`tasks.source.${entry.source}`)}
      since={
        entry.state !== 'mine'
          ? null
          : (decision?.card.source.sinceMs ??
            (latest?.state === 'failed' ? latest.ended_at : null) ??
            item.created_at)
      }
      dragging={draggingIds?.includes(item.id) ?? false}
      selection={
        selection === null ? null : { checked: selection.has(item.id) && blocked === null, blocked }
      }
      menuItems={() => actions.menuItems(entry)}
      onMenu={(event) => actions.openMenu(event, entry)}
      onHold={(event) => actions.hold(event, item)}
      onSelect={(range) => actions.selectItem(item, range)}
      onActivate={() => actions.open(entry)}
      onOpenInNewTab={() => actions.openInNewTab(entry)}
      onToggleDone={() => actions.toggleDone(entry)}
      onUndoResult={resultId === null ? undefined : () => undoResult.undo(item, resultId)}
      onReview={(updateId) => actions.review(item.matter_public_id, updateId)}
      decision={decision ? { kind: decision.card.kind, answered: decision.entry === null } : null}
      title={title}
      current={current === item.id}
      place={placeOf(entry, group, t)}
      status={status}
    />
  )
}

function OtherRow({
  entry,
  group,
  current,
  now,
  locale,
  actions
}: EntryRowProps & {
  entry: Exclude<TaskEntry, { kind: 'task' }>
}): React.ReactElement {
  const { t } = useTranslation()
  const ctx = useTextCtx()
  const line = (...parts: (string | undefined)[]): string => parts.filter(Boolean).join(' · ')
  const place = placeOf(entry, group, t)
  const shared = {
    rowKey: entry.key,
    title: entry.title,
    current: current === entry.key,
    onActivate: () => actions.open(entry)
  }
  if (entry.kind === 'adding') {
    return (
      <PlainTaskRow
        {...shared}
        icon={<Loader2 size={14} className="animate-spin" aria-hidden />}
        line={line(place, t('tasks.adding'))}
      />
    )
  }
  if (entry.kind === 'later') {
    const { new_matter_title: newMatter, later_until_ms: until } = entry.suggestion
    return (
      <PlainTaskRow
        {...shared}
        icon={<ClockIcon size={16} active={false} />}
        line={line(
          place ?? newMatter ?? undefined,
          group.label.by === 'source' ? undefined : t(`tasks.source.${entry.source}`)
        )}
        end={until === null ? null : laterUntilText(until, now, locale)}
      />
    )
  }
  const { card } = entry.decision
  const Icon = KIND_ICON[card.kind]
  return (
    <PlainTaskRow
      {...shared}
      icon={<Icon size={16} aria-hidden />}
      line={line(place, card.dto?.start ? t('matters.tasks.suggested') : card.source.via)}
      end={
        <>
          {agoText(ctx, card.source.sinceMs, now)}
          <span aria-hidden className="grid size-5 place-items-center">
            <AssistantMark state="waiting" size={20} autoRest />
          </span>
        </>
      }
    />
  )
}
