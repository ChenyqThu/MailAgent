// 事项页的主体：任务分组排在一个列表里，同时只展开一条，末尾一个输入框直接加。收集箱用同一个
// 列表，输入框在最上面。任务从这里移到别的事项：行菜单、多选后的操作条、拖到左侧清单上。

import { useMemo, useRef, useState, type Ref } from 'react'
import { useTranslation } from 'react-i18next'

import type { ReportAgentConfig } from '@shared/api/types'
import type {
  MatterItem,
  MatterItemDispatch,
  MatterItemExecProfile,
  MatterResourceListItem,
  MatterStakeholder
} from '@shared/api/types/matter'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { useCursorMenu } from '@shared/components/library/cursorMenu'
import { CollapseChevron } from '@shared/components/ui/collapsible'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { cn } from '@shared/lib/cn'
import { useDeferredHidden } from '@shared/lib/deferredCommit'

import { MatterDecision } from '../assistant/MatterDecision'
import {
  useMatterDecisions,
  type MatterDecisionsHandle,
  type RowDecision
} from '../assistant/useMatterDecisions'
import { NO_DEPS, blockersOf } from '../deps/itemDepsModel'
import { useItemDeps } from '../deps/useItemDeps'
import { MatterMovePicker } from '../move/MatterMovePicker'
import { moveBlockReason } from '../move/moveBlocked'
import { TASK_DROP_INBOX, holdTask, useTaskDrag } from '../move/taskDrag'
import { TaskDragGhost } from '../move/TaskDragGhost'
import { useMoveTasks } from '../move/useMoveTasks'
import type { MatterRunStepsEntry } from '../steps/runSteps'
import { DISPATCH_CANCEL_SCOPE } from '../useCancelDispatch'
import { MatterDecisionRow } from './MatterDecisionRow'
import { MatterTaskAdd } from './MatterTaskAdd'
import { MatterTaskBody } from './MatterTaskBody'
import { MatterTaskRow } from './MatterTaskRow'
import {
  MATTER_TASK_GROUPS,
  groupMatterTasks,
  isTaskEnded,
  isTaskKind,
  justDoneByAssistant,
  type MatterTaskGroup,
  type MatterTaskGroupId,
  type MatterTaskKind
} from './matterTasks'
import { taskMenuItems } from './taskMenuItems'
import { TaskSelectionBar } from './TaskSelectionBar'
import { TASK_ROW_ATTR, focusTask, moveTaskFocus, taskAfter } from './taskFocus'
import { useSettlingTasks } from './useSettlingTasks'
import { useTaskSelection } from './useTaskSelection'
import { useUndoAssistantTask } from './useUndoAssistantTask'
import { TaskResult } from './TaskResult'
import { resultUpdateOf, undoableResultOf, useUndoTaskResult } from './useUndoTaskResult'

const EMPTY_DISPATCHES: readonly MatterItemDispatch[] = []

export interface MatterTaskListProps {
  matterId: string
  /** 收集箱：输入框在最上面，只加行动项 */
  inbox?: boolean
  items: readonly MatterItem[]
  stakeholders: readonly MatterStakeholder[]
  resources: readonly MatterResourceListItem[]
  /** 本事项的全部派发，从新到旧 */
  dispatches: readonly MatterItemDispatch[]
  dispatchesLoading: boolean
  /** 步骤快照，按派发编号索引 */
  runSteps: ReadonlyMap<number, MatterRunStepsEntry>
  agentProfiles: readonly ReportAgentConfig[]
  /** 事项助手关着时不给派发入口：派出去永远不会跑。 */
  dispatchEnabled: boolean
  now: number
  locale: string
  busyItemIds: ReadonlySet<number>
  openItemId: number | null
  onOpenItem(item: MatterItem | null): void
  /** 归档和在废纸篓里的事项不能加，也不能把任务移走 */
  canAdd: boolean
  addInputRef: Ref<HTMLInputElement>
  onAdd(input: { kind: MatterTaskKind; title: string }): Promise<unknown>
  onToggle(item: MatterItem): void
  onEdit(
    item: MatterItem,
    change: { title?: string; description?: string | null }
  ): Promise<unknown>
  onDelete(item: MatterItem): void
  onOpenResource(item: MatterResourceListItem): void
  onSetItemProfile(item: MatterItem, profile: MatterItemExecProfile): void
  /** 打开这份提案的审阅弹窗 */
  onOpenReview(updateId: number): void
  decisionsRef: Ref<MatterDecisionsHandle>
}

export function MatterTaskList({
  matterId,
  inbox = false,
  items,
  stakeholders,
  resources,
  dispatches,
  dispatchesLoading,
  runSteps,
  agentProfiles,
  dispatchEnabled,
  now,
  locale,
  busyItemIds,
  openItemId,
  onOpenItem,
  canAdd,
  addInputRef,
  onAdd,
  onToggle,
  onEdit,
  onDelete,
  onOpenResource,
  onSetItemProfile,
  onOpenReview,
  decisionsRef
}: MatterTaskListProps): React.ReactElement {
  const { t } = useTranslation()
  const [doneOpen, setDoneOpen] = useState(false)
  const cancelingIds = useDeferredHidden(DISPATCH_CANCEL_SCOPE)
  const undoAdd = useUndoAssistantTask(matterId)
  const undoResult = useUndoTaskResult(matterId)
  // query-optional: 读不到就不标「受阻塞」，能不能开始由服务端判断
  const deps = useItemDeps(matterId).data ?? NO_DEPS
  const dispatchesByItem = useMemo(() => {
    const byItem = new Map<number, MatterItemDispatch[]>()
    for (const dispatch of dispatches) {
      const bucket = byItem.get(dispatch.item_id)
      if (bucket) bucket.push(dispatch)
      else byItem.set(dispatch.item_id, [dispatch])
    }
    return byItem
  }, [dispatches])
  const stakeholdersById = useMemo(
    () => new Map(stakeholders.map((stakeholder) => [stakeholder.id, stakeholder])),
    [stakeholders]
  )
  const resourcesById = useMemo(
    () => new Map(resources.map((item) => [item.resource.id, item])),
    [resources]
  )
  const taskItems = useMemo(
    () => items.filter((item) => item.deleted_at === null && isTaskKind(item.kind)),
    [items]
  )
  const decisions = useMatterDecisions({
    matterId,
    items: taskItems,
    dispatches,
    dispatchesLoading,
    openItemId,
    onOpenItem,
    onOpenReview,
    ref: decisionsRef
  })
  const decisionByItem = new Map(
    decisions.rows.flatMap(({ key, decision }) =>
      typeof key === 'number' ? [[key, decision] as const] : []
    )
  )
  const decidingKey = [...decisionByItem.keys()].join(' ')
  const groups = useMemo(
    () =>
      groupMatterTasks(items, {
        latestDispatch: new Map(
          [...dispatchesByItem].map(([itemId, rows]) => [itemId, rows[0] as MatterItemDispatch])
        ),
        blockedItemIds: new Set(
          deps.filter((dep) => dep.depends_on_status !== 'done').map((dep) => dep.item_id)
        ),
        decidingItemIds: new Set(decidingKey === '' ? [] : decidingKey.split(' ').map(Number)),
        now
      }),
    [decidingKey, deps, dispatchesByItem, items, now]
  )

  const { settling, settle } = useSettlingTasks()
  const toggle = (item: MatterItem, group: MatterTaskGroupId): void => {
    onToggle(item)
    settle(item.id, group)
  }
  const shown = settling.size === 0 ? groups : keepInPlace(groups, settling, items)

  // 等着决定的排在前面，最急的在最上；其余按事项里的先后。
  const mineItems = shown.find((group) => group.id === 'mine')?.items ?? []
  const mineById = new Map(mineItems.map((item) => [item.id, item]))
  const isOrganize = ({ decision }: (typeof decisions.rows)[number]): boolean =>
    decision.card.dto?.start?.suggestion_kind === 'organize'
  const mineRows: (MatterItem | RowDecision)[] = [
    // 收集箱里「把这几件归到一起」的提议放在最上面。
    ...decisions.rows.filter(isOrganize).map(({ decision }) => decision),
    ...decisions.rows
      .filter((row) => !isOrganize(row))
      .flatMap(({ key, decision }) =>
        typeof key === 'number' ? (mineById.get(key) ?? []) : decision
      ),
    ...mineItems.filter((item) => !decisionByItem.has(item.id))
  ]
  const active = shown.filter((group) => group.id !== 'done' && group.id !== 'mine')
  const done = shown.find((group) => group.id === 'done')
  const justDone =
    done?.items.filter((item) =>
      justDoneByAssistant(item, dispatchesByItem.get(item.id)?.[0], now)
    ) ?? []
  const doneOpened = doneOpen || (done?.items.some((item) => item.id === openItemId) ?? false)
  const doneShown = doneOpened ? (done?.items ?? []) : justDone

  const reasonOf = (item: MatterItem): string | null => {
    const reason = moveBlockReason(item, dispatchesByItem.get(item.id)?.[0])
    return reason === null ? null : t(`matters.move.blocked.${reason}`)
  }
  const shownItems = [
    ...mineRows.filter((entry): entry is MatterItem => !('card' in entry)),
    ...active.flatMap((group) => group.items),
    ...doneShown
  ]
  const movable = canAdd ? shownItems.filter((item) => reasonOf(item) === null) : []

  const {
    ids: selection,
    selected,
    start: startSelecting,
    select,
    clear: clearSelection
  } = useTaskSelection(movable, () => {
    if (openItemId !== null || decisions.openCardId !== null) decisions.close()
  })

  const [picking, setPicking] = useState<{ ids: readonly number[]; title: string } | null>(null)
  const pickAnchor = useRef<HTMLElement | null>(null)
  const { move, pending: moving } = useMoveTasks((ids) => {
    const next = taskAfter(ids)
    const focused = document.activeElement
    const left =
      focused === null || focused === document.body || focused.closest('[data-task-list]') !== null
    if (next !== null && left) focusTask(next)
    clearSelection()
  })
  const openPicker = (items: readonly MatterItem[], anchor: Element | null): void => {
    if (items.length === 0) return
    pickAnchor.current = anchor as HTMLElement | null
    setPicking({ ids: items.map((item) => item.id), title: items[0]!.title })
  }
  const rowTitle = (item: MatterItem): Element | null =>
    document.querySelector(`[data-task-list] [${TASK_ROW_ATTR}="${item.id}"]`)

  const [rename, setRename] = useState({ id: 0, count: 0 })
  const rowMenu = useCursorMenu<{ title: string; items: PopmenuItem[] }>()
  const menuItems = (item: MatterItem, group: MatterTaskGroupId): PopmenuItem[] => {
    const blocked = reasonOf(item)
    return taskMenuItems(t, {
      item,
      busy: busyItemIds.has(item.id),
      move: canAdd
        ? {
            blocked,
            pending: moving,
            canSelect: movable.length > 0,
            onMove: () => openPicker([item], rowTitle(item)),
            onSelect: () => startSelecting(blocked === null ? [item.id] : [])
          }
        : null,
      onToggle: () => toggle(item, group),
      onRename: () => setRename(({ count }) => ({ id: item.id, count: count + 1 })),
      onDelete: () => onDelete(item)
    })
  }
  const draggingIds = useTaskDrag((state) => state.ids)
  const hold = (item: MatterItem, event: React.PointerEvent): void => {
    if (!canAdd) return
    // 按住的是选中的一条，就把选中的都带上。
    const group = selected.some((row) => row.id === item.id) ? selected : [item]
    const ids = group.map((row) => row.id)
    holdTask(event, {
      ids,
      title: item.title,
      blocked: reasonOf(item),
      from: inbox ? TASK_DROP_INBOX : matterId,
      onDrop: (target) =>
        move({
          from: [{ matterId, ids }],
          title: item.title,
          to: target === TASK_DROP_INBOX ? { kind: 'inbox' } : { kind: 'matter', publicId: target }
        })
    })
  }

  const row = (item: MatterItem, group: MatterTaskGroupId): React.ReactElement => {
    const history = dispatchesByItem.get(item.id) ?? EMPTY_DISPATCHES
    const latest = history[0]
    const open = item.id === openItemId
    const decision = decisionByItem.get(item.id)
    const resultId = undoableResultOf(latest)
    const updateId = resultUpdateOf(latest)
    const blocked = reasonOf(item)
    const resource =
      item.source_resource_id === null ? undefined : resourcesById.get(item.source_resource_id)
    return (
      <MatterTaskRow
        key={item.id}
        item={item}
        latest={latest}
        entry={latest && runSteps.get(latest.id)}
        waitingOn={
          item.waiting_on_stakeholder_id === null
            ? undefined
            : stakeholdersById.get(item.waiting_on_stakeholder_id)
        }
        blockers={blockersOf(deps, item.id)}
        now={now}
        locale={locale}
        open={open}
        busy={busyItemIds.has(item.id)}
        canceling={latest !== undefined && cancelingIds.has(String(latest.id))}
        settling={settling.has(item.id)}
        source={
          resource &&
          (resource.resource.provider === 'msteams'
            ? t('matters.tasks.source.teams')
            : t(`matters.context.kind.${resource.resource.kind}`))
        }
        since={
          group !== 'mine'
            ? null
            : (decision?.card.source.sinceMs ??
              (latest?.state === 'failed' ? latest.ended_at : null) ??
              item.created_at)
        }
        dragging={draggingIds?.includes(item.id) ?? false}
        selection={
          selection === null
            ? null
            : { checked: selection.has(item.id) && blocked === null, blocked }
        }
        menuItems={() => menuItems(item, group)}
        renameRequest={rename.id === item.id ? rename.count : 0}
        onMenu={(event) =>
          rowMenu.openAt(event, { title: item.title, items: menuItems(item, group) })
        }
        onHold={(event) => hold(item, event)}
        onSelect={(range) => select(item, range)}
        onToggleOpen={() => onOpenItem(open ? null : item)}
        onToggleDone={() => toggle(item, group)}
        onUndoResult={resultId === null ? undefined : () => undoResult.undo(item, resultId)}
        onRename={(title) => onEdit(item, { title })}
        onReview={onOpenReview}
        result={
          latest && updateId !== null ? (
            <TaskResult
              key={updateId}
              matterId={matterId}
              item={item}
              dispatch={latest}
              updateId={updateId}
              busy={busyItemIds.has(item.id)}
              resources={resources}
              onOpenResource={onOpenResource}
              taskOpener={(id) => {
                const target = taskItems.find((row) => row.id === id)
                return target && (() => onOpenItem(target))
              }}
            />
          ) : null
        }
        decision={
          decision && decisions.store && decisions.state
            ? {
                kind: decision.card.kind,
                answered: decision.entry === null,
                node: (
                  <MatterDecision
                    store={decisions.store}
                    state={decisions.state}
                    decision={decision}
                    titled={false}
                    onClose={decisions.close}
                  />
                )
              }
            : null
        }
      >
        {(startRename) => (
          <MatterTaskBody
            matterId={matterId}
            item={item}
            source={resource}
            now={now}
            locale={locale}
            busy={busyItemIds.has(item.id) || undoAdd.pending}
            deciding={decision !== undefined}
            onStartRename={startRename}
            onDescribe={(description) => onEdit(item, { description })}
            onDelete={() => onDelete(item)}
            onUndoAdd={
              item.undo_suggestion_id == null || isTaskEnded(item)
                ? undefined
                : () => undoAdd.undo(item)
            }
            onOpenResource={onOpenResource}
            onMove={canAdd ? () => openPicker([item], rowTitle(item)) : undefined}
            moveBlocked={blocked}
            execution={
              // 只有行动项能交给助手，其余两种在服务端没有执行这回事。
              item.kind === 'action' && (dispatchEnabled || history.length > 0)
                ? {
                    dispatches: history,
                    agents: agentProfiles,
                    deps,
                    onProfileChange: (profile) => onSetItemProfile(item, profile)
                  }
                : null
            }
          />
        )}
      </MatterTaskRow>
    )
  }

  const selectMany =
    canAdd && selection === null && movable.length > 1 ? (
      <button
        type="button"
        onClick={() => startSelecting([])}
        className="ml-auto rounded-[var(--r-ctl)] px-1 text-ink-fg-3 transition-colors duration-fast ease-standard hover:text-ink-fg-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
      >
        {t('matters.move.select')}
      </button>
    ) : null

  return (
    <section
      data-task-list=""
      aria-label={t('matters.tasks.label')}
      onKeyDown={(event) => {
        if (event.defaultPrevented) return
        const onRow = (event.target as Element).closest('[data-task-row]') !== null
        if (onRow && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          event.preventDefault()
          moveTaskFocus(event.key === 'ArrowDown' ? 1 : -1)
        } else if (onRow && event.key === 'Escape') {
          // 一次退一层：先收起，再把焦点还给事项清单的 J / K。
          event.stopPropagation()
          if (openItemId !== null || decisions.openCardId !== null) decisions.close()
          else (event.target as HTMLElement).blur()
        }
      }}
    >
      {canAdd && inbox ? (
        <MatterTaskAdd matterId={matterId} inputRef={addInputRef} inbox onAdd={onAdd} />
      ) : null}
      {decisions.failed ? (
        <QueryErrorState
          className="mt-5"
          title={t('matters.error.decisionsTitle')}
          onRetry={decisions.retry}
        />
      ) : null}
      {mineRows.length > 0 ? (
        <div data-task-group="mine">
          <GroupHeading label={t('matters.tasks.groups.mine')} count={mineRows.length} strong>
            {selectMany}
          </GroupHeading>
          <ul>
            {mineRows.map((entry) =>
              'card' in entry
                ? decisions.store &&
                  decisions.state && (
                    <MatterDecisionRow
                      key={entry.card.id}
                      decision={entry}
                      store={decisions.store}
                      state={decisions.state}
                      now={now}
                      open={decisions.openCardId === entry.card.id}
                      onToggle={() => decisions.toggleCard(entry.card)}
                      onClose={decisions.close}
                    />
                  )
                : row(entry, 'mine')
            )}
          </ul>
        </div>
      ) : null}
      {active.map((group, index) => (
        <div key={group.id} data-task-group={group.id}>
          <GroupHeading label={t(`matters.tasks.groups.${group.id}`)} count={group.items.length}>
            {mineRows.length === 0 && index === 0 ? selectMany : null}
          </GroupHeading>
          <ul>{group.items.map((item) => row(item, group.id))}</ul>
        </div>
      ))}
      {mineRows.length === 0 && active.length === 0 && done === undefined ? (
        inbox ? (
          <p className="px-2.5 pb-10 pt-[88px] text-center text-body text-ink-fg-2">
            {t('matters.inbox.empty')}
          </p>
        ) : (
          <p className="px-2.5 pb-1 pt-4 text-body text-ink-fg-2">{t('matters.tasks.empty')}</p>
        )
      ) : null}
      {canAdd && !inbox ? (
        <div className="mt-1">
          <MatterTaskAdd matterId={matterId} inputRef={addInputRef} onAdd={onAdd} />
        </div>
      ) : null}
      {done ? (
        <div data-task-group="done">
          <h2 className="px-1.5 pb-1 pt-4">
            <button
              type="button"
              aria-expanded={doneOpened}
              onClick={() => {
                if (doneOpened && openItemId !== null) onOpenItem(null)
                setDoneOpen(!doneOpened)
              }}
              className="inline-flex h-6 items-center gap-1.5 rounded-[var(--r-ctl)] px-1 text-aux text-ink-fg-3 transition-colors duration-fast ease-standard hover:text-ink-fg-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
            >
              {t('matters.tasks.groups.done')}
              <span className="tabular-nums">{done.items.length}</span>
              <CollapseChevron expanded={doneOpened} size={11} />
            </button>
          </h2>
          {doneShown.length > 0 ? <ul>{doneShown.map((item) => row(item, 'done'))}</ul> : null}
        </div>
      ) : null}
      {selection !== null ? (
        <div className="pointer-events-none sticky bottom-[18px] z-20 mt-3 flex justify-center">
          <TaskSelectionBar
            count={selected.length}
            moving={moving}
            onMove={(anchor) => openPicker(selected, anchor)}
            onCancel={clearSelection}
          />
        </div>
      ) : null}
      <MatterMovePicker
        open={picking !== null}
        anchorRef={pickAnchor}
        fromMatterId={matterId}
        fromInbox={inbox}
        suggestedTitle={picking?.title ?? ''}
        onPick={(to) => {
          if (picking) move({ from: [{ matterId, ids: picking.ids }], title: picking.title, to })
          setPicking(null)
          pickAnchor.current?.focus({ preventScroll: true })
        }}
        onClose={() => setPicking(null)}
      />
      <span {...rowMenu.anchorProps} />
      {rowMenu.payload ? (
        <Popmenu
          open
          onClose={rowMenu.close}
          ariaLabel={rowMenu.payload.title}
          portal
          align="start"
          width={240}
          triggerRef={rowMenu.anchorRef}
          items={rowMenu.payload.items}
        />
      ) : null}
      <TaskDragGhost />
    </section>
  )
}

function GroupHeading({
  label,
  count,
  strong = false,
  children
}: {
  label: string
  count: number
  strong?: boolean
  /** 标题行右端的操作 */
  children?: React.ReactNode
}): React.ReactElement {
  return (
    <div className="flex items-center px-2.5 pb-1 pt-4 text-aux text-ink-fg-3">
      <h2 className="flex items-center gap-1.5">
        {label}
        <span className={cn('tabular-nums', strong && 'text-coral')}>{count}</span>
      </h2>
      {children}
    </div>
  )
}

/** 把刚勾选的几条放回原来那一组，位置按事项里的先后。 */
function keepInPlace(
  groups: readonly MatterTaskGroup[],
  settling: ReadonlyMap<number, MatterTaskGroupId>,
  items: readonly MatterItem[]
): MatterTaskGroup[] {
  const order = new Map(items.map((item, index) => [item.id, index]))
  const placed = new Map<MatterTaskGroupId, MatterItem[]>()
  for (const group of groups) {
    for (const item of group.items) {
      const id = settling.get(item.id) ?? group.id
      placed.set(id, [...(placed.get(id) ?? []), item])
    }
  }
  return MATTER_TASK_GROUPS.flatMap((id) => {
    const rows = placed.get(id)
    if (!rows) return []
    if (id !== 'done') rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
    return [{ id, items: rows }]
  })
}
