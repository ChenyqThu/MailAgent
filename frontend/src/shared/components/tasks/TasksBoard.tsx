// 任务页的主体：左边列表，右边详情。列表里有什么、怎么分组在 taskRows.ts；选中、筛选、分组在
// tasksStore.ts，离开再回来不变。

import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { MatterTask, MatterTaskList } from '@shared/api/matters'
import type { MatterItemDispatch } from '@shared/api/types/matter'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { ListChecksIcon, PlusIcon } from '@shared/components/icons'
import { useCursorMenu } from '@shared/components/library/cursorMenu'
import { Button } from '@shared/components/ui/button'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { answerUndoNotice } from '@shared/decisions/selectors'
import { pickNeighbor } from '@shared/hooks/useListContinuity'
import { useMediaQuery } from '@shared/hooks/useMediaQuery'
import { useNowTick } from '@shared/hooks/useNowTick'
import { isEditableTarget } from '@shared/hooks/useShortcut'
import { cn } from '@shared/lib/cn'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { hideChatModal, useAIChatPanel } from '@shared/state/ai-chat-panel'
import { useDomainCollapsed, useDomainWidth, useNavShell } from '@shared/state/nav-shell'
import { closeObjectTab, getObjectTab } from '@shared/state/tab-workspace-bridge'
import { toastError } from '@shared/state/toast'

import { focusDecision } from '../matters/assistant/decisionRegion'
import { decisionLines } from '../matters/assistant/matterDecisionRows'
import { useMatterDecisions } from '../matters/assistant/useMatterDecisions'
import { taskMenuItems } from '../matters/detail/taskMenuItems'
import { TASK_ROW_ATTR, taskAfter } from '../matters/detail/taskFocus'
import { TaskSelectionBar } from '../matters/detail/TaskSelectionBar'
import { useSettlingTasks } from '../matters/detail/useSettlingTasks'
import { useTaskItemWrites } from '../matters/detail/useTaskItemWrites'
import { useTaskSelection } from '../matters/detail/useTaskSelection'
import { focusWhenVisible } from '../matters/focusWhenVisible'
import { MatterDetailSkeleton } from '../matters/MatterSkeleton'
import { moveBlockReason } from '../matters/move/moveBlocked'
import { MatterMovePicker } from '../matters/move/MatterMovePicker'
import { TASK_DROP_INBOX, holdTask, useTaskDrag } from '../matters/move/taskDrag'
import { TaskDragGhost } from '../matters/move/TaskDragGhost'
import { useMoveTasks, type MoveDestination, type MoveRequest } from '../matters/move/useMoveTasks'
import { DISPATCH_CANCEL_SCOPE } from '../matters/useCancelDispatch'
import { MATTER_WIDE_QUERY } from '../matters/useMatterChatColumn'
import { adjacentMatterId, matterKeysYield } from '../matters/useMatterShortcuts'
import { TaskEntryPane } from './TaskEntryPane'
import { findTaskPane, inTaskPane, useTaskShortcuts } from './taskKeys'
import type { TaskRowActions } from './TaskListRowView'
import { TaskListPane } from './TaskListPane'
import { TaskReview } from './TaskReview'
import { buildTaskEntries, groupTaskEntries, matchesFilter, taskListRows } from './taskRows'
import { useTasksView, type TaskKey } from './tasksStore'
import { useQuickAdd } from './useQuickAdd'
import { useRunningSteps } from './useRunningSteps'
import { useTaskTabs } from './useTaskTabs'

/** 和下面的 `max-[880px]` 是同一个断点：再窄就只露列表或详情之一。 */
const STACKED_QUERY = '(max-width: 880px)'

const NO_TASKS: MatterTask[] = []

const findRow = (key: TaskKey): HTMLElement | null =>
  Array.from(document.querySelectorAll<HTMLElement>(`[data-task-rows] [${TASK_ROW_ATTR}]`)).find(
    (row) => row.getAttribute(TASK_ROW_ATTR) === String(key)
  ) ?? null

export function TasksBoard({
  list,
  onRefetch,
  notice,
  assistantAvailable
}: {
  /** 还没读到时为 undefined */
  list: MatterTaskList | undefined
  /** 重取一次，给出取回来的；没取到时为 undefined */
  onRefetch(): Promise<MatterTaskList | undefined>
  /** 列表上方的说明 */
  notice: React.ReactNode
  assistantAvailable: boolean
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const locale = i18n.language || 'zh-CN'
  const now = useNowTick()
  const stacked = useMediaQuery(STACKED_QUERY)
  const wide = useMediaQuery(MATTER_WIDE_QUERY)
  const listCollapsed = useDomainCollapsed('tasks')
  const listWidth = useDomainWidth('tasks')
  const filter = useTasksView((state) => state.filter)
  const grouping = useTasksView((state) => state.grouping)
  const collapsed = useTasksView((state) => state.collapsed)
  const selected = useTasksView((state) => state.selected)
  const paneOpen = useTasksView((state) => state.paneOpen)
  const {
    select: selectKey,
    step: stepTo,
    open: openKey,
    closePane,
    toggleGroup
  } = useTasksView.getState()
  const inputRef = useRef<HTMLInputElement>(null)

  const loading = list === undefined
  const { adding, add, settle: settleAdded } = useQuickAdd()
  const all = list?.items ?? NO_TASKS
  const tasks = useMemo(() => {
    const pending = new Set(adding.map((row) => row.itemId))
    return pending.size === 0 ? all : all.filter((task) => !pending.has(task.id))
  }, [adding, all])
  const dispatches = useMemo(
    () =>
      tasks.flatMap((task): MatterItemDispatch[] =>
        task.latest_dispatch ? [task.latest_dispatch] : []
      ),
    [tasks]
  )
  const steps = useRunningSteps(tasks, assistantAvailable)
  const writes = useTaskItemWrites()
  const cancelingIds = useDeferredHidden(DISPATCH_CANCEL_SCOPE)
  const [review, setReview] = useState<{ matterId: string; updateId: number } | null>(null)
  const decisions = useMatterDecisions({
    matterId: null,
    items: tasks,
    dispatches,
    dispatchesLoading: loading,
    openItemId: typeof selected === 'number' ? selected : null,
    onOpenItem: (item) => {
      if (item) selectKey(item.id, { auto: true })
    },
    onOpenReview: (updateId, { dto }) => {
      const matterId = dto?.answer_via.matter_public_id ?? dto?.matter?.public_id
      if (matterId) setReview({ matterId, updateId })
    },
    pane: {
      cardId: typeof selected === 'string' ? selected : null,
      onOpenCard: (cardId) => selectKey(cardId, { auto: true })
    }
  })

  const seen = useTaskTabs(list)
  const { settling, settle } = useSettlingTasks()
  const entries = buildTaskEntries({
    tasks,
    decisions: decisions.rows,
    later: list?.later ?? [],
    adding,
    settling,
    cardTitle: ({ card }) => decisionLines(card).lead,
    now
  })
  const groups = groupTaskEntries(
    entries.filter((entry) => matchesFilter(entry, filter)),
    grouping
  )
  const rows = taskListRows(groups, collapsed, now)
  const shown = rows.flatMap((row) => (row.kind === 'entry' ? [row.entry] : []))
  const keys = shown.map((entry) => entry.key)
  const current = entries.find((entry) => entry.key === selected)

  // 正在加的那条写完、清单里也有了，就换成真正的那一条。
  useEffect(() => {
    const landed = new Set(all.map((task) => task.id))
    const done = adding.filter((row) => row.written && landed.has(row.itemId!))
    if (done.length === 0) return
    const { selected: at } = useTasksView.getState()
    const mine = done.find((row) => row.key === at)
    if (mine) selectKey(mine.itemId)
    settleAdded(landed)
  }, [adding, all, selectKey, settleAdded])

  // 选中的一条没了（做了决定、被删掉、在别处处理了），接着看它旁边的那一条。只是被筛掉或收起来
  // 的不算，详情留着。
  const requested = useTasksView((state) => state.requested)
  const lastKeys = useRef<readonly TaskKey[]>(keys)
  // 它的标签可能先一步关掉，那时已经没有选中的了。
  const lastShown = useRef<TaskKey | null>(null)
  useEffect(() => {
    const at = useTasksView.getState().selected
    if (at !== null && entries.some((entry) => entry.key === at)) {
      if (keys.includes(at)) lastKeys.current = keys
      lastShown.current = at
      return
    }
    // 刚加完、下一次渲染就会列出来的那条不算没了
    if (all.some((task) => task.id === at)) return
    if (loading || !decisions.ready) return
    // 停在一个从没列出来过的任务标签上（上次开着的、重新打开的）：先核对它还在不在。
    if (typeof at === 'number' && !seen.current.has(at) && getObjectTab('task', at)) {
      if (requested !== at) useTasksView.getState().request(at)
      return
    }
    const gone = at ?? lastShown.current
    const next =
      (gone === null || keys.includes(gone) ? null : pickNeighbor(lastKeys.current, keys, gone)) ??
      keys[0] ??
      null
    if (next !== at) selectKey(next, { auto: true })
    if (next === null) closePane()
  })
  const currentTitle = current?.title ?? ''
  useEffect(() => useTasksView.setState({ selectedTitle: currentTitle }), [currentTitle])

  // 别的页面点名要看的任务。
  const refetching = useRef<number | null>(null)
  useEffect(() => {
    if (requested === null) refetching.current = null
    if (requested === null || loading) return
    const { request, setFilter } = useTasksView.getState()
    const target = entries.find((entry) => entry.key === requested)
    if (target) {
      request(null)
      if (!matchesFilter(target, filter)) setFilter('all')
      openKey(requested, { title: target.title, newTab: true })
    } else if (refetching.current !== requested) {
      // 手里的清单可能是它出现之前取的，再取一次才算数。
      refetching.current = requested
      void onRefetch().then((latest) => {
        if (useTasksView.getState().requested !== requested) return
        if (latest?.items.some((task) => task.id === requested)) return
        request(null)
        if (latest) closeObjectTab('task', requested, { reopenable: false })
        if (useTasksView.getState().selected === requested) selectKey(null, { auto: true })
        toastError(t('tasks.notFound'), t('tasks.notFoundHint'))
      })
    }
  })

  // ── 移动、多选、拖 ──────────────────────────────────────────────────────
  const blockedReason = (item: MatterTask): string | null => {
    const reason = moveBlockReason(item, item.latest_dispatch ?? undefined)
    return reason === null ? null : t(`matters.move.blocked.${reason}`)
  }
  const movable = shown.flatMap((entry) =>
    entry.kind === 'task' && blockedReason(entry.item) === null ? [entry.item] : []
  )
  const selection = useTaskSelection(movable, () => undefined)
  const { move, pending: moving } = useMoveTasks((ids) => {
    const next = taskAfter(ids)
    if (next !== null && document.activeElement?.closest('[data-task-rows]')) {
      focusWhenVisible(() => findRow(next))
    }
    selection.clear()
  })
  const [picking, setPicking] = useState<readonly MatterTask[] | null>(null)
  const pickAnchor = useRef<HTMLElement | null>(null)
  const openPicker = (items: readonly MatterTask[], anchor: Element | null): void => {
    if (items.length === 0) return
    pickAnchor.current = anchor as HTMLElement | null
    setPicking(items)
  }
  const moveTo = (items: readonly MatterTask[], title: string, to: MoveDestination): void => {
    const from = splitByMatter(items, to)
    if (from.length > 0) move({ from, title, to })
  }

  // ── 行 ─────────────────────────────────────────────────────────────────
  const [rename, setRename] = useState({ id: 0, count: 0 })
  const rowMenu = useCursorMenu<{ title: string; items: readonly PopmenuItem[] }>()
  const toggleDone: TaskRowActions['toggleDone'] = ({ item, state }) => {
    writes.toggle(item.matter_public_id, item)
    settle(item.id, state)
  }
  const menuItems: TaskRowActions['menuItems'] = (entry) => {
    const { item } = entry
    const blocked = blockedReason(item)
    const newTab: PopmenuItem = {
      kind: 'action',
      id: 'new-tab',
      label: t('tabs.openInNewTab'),
      onSelect: () => actions.openInNewTab(entry)
    }
    const rest = taskMenuItems(t, {
      item,
      busy: writes.busyItemIds.has(item.id),
      move: {
        blocked,
        pending: moving,
        canSelect: movable.length > 0,
        onMove: () => openPicker([item], findRow(item.id)),
        onSelect: () => selection.start(blocked === null ? [item.id] : [])
      },
      onToggle: () => toggleDone(entry),
      onRename: () => setRename(({ count }) => ({ id: item.id, count: count + 1 })),
      onDelete: () => writes.remove(item.matter_public_id, item)
    })
    return [newTab, ...rest]
  }
  const actions: TaskRowActions = {
    open: ({ key, title }) => openKey(key, { title }),
    openInNewTab: ({ key, title }) => openKey(key, { title, newTab: true }),
    toggleGroup,
    toggleDone,
    rename: (item, title) => writes.edit(item.matter_public_id, item, { title }),
    review: (matterId, updateId) => setReview({ matterId, updateId }),
    menuItems,
    openMenu: (event, entry) =>
      rowMenu.openAt(event, { title: entry.title, items: menuItems(entry) }),
    hold: (event, item) => {
      // 只有按事项分组时，列表里才有能放的地方。
      if (grouping !== 'matter') return
      const items = selection.selected.some((row) => row.id === item.id)
        ? selection.selected
        : [item]
      holdTask(event, {
        ids: items.map((row) => row.id),
        title: item.title,
        blocked: blockedReason(item),
        from: item.matter_builtin === 'inbox' ? TASK_DROP_INBOX : item.matter_public_id,
        onDrop: (target) =>
          moveTo(
            items,
            item.title,
            target === TASK_DROP_INBOX ? { kind: 'inbox' } : { kind: 'matter', publicId: target }
          )
      })
    },
    selectItem: selection.select,
    moveBlocked: blockedReason
  }

  // ── 键盘 ────────────────────────────────────────────────────────────────
  const paneShown = !stacked || paneOpen
  const focusRow = (key: TaskKey | null): void => {
    if (key !== null) focusWhenVisible(() => findRow(key))
  }
  const enterPane = (): void => {
    const cardId =
      current?.kind === 'card' || current?.kind === 'task' ? current.decision?.card.id : undefined
    focusWhenVisible(() => {
      if (cardId !== undefined && focusDecision(cardId)) {
        return document.activeElement as HTMLElement
      }
      return findTaskPane()
    })
  }
  const leavePane = (): void => {
    closePane()
    focusRow(selected)
  }
  const focusAdd = (): void => {
    closePane()
    useNavShell.getState().setCollapsed('tasks', false)
    focusWhenVisible(() => inputRef.current)
  }
  useRegisterPaletteCommands(
    'tasks',
    [
      {
        id: 'add',
        label: t('shortcutHelp.binding.tasksAdd'),
        keywords: ['new task add', '新建 添加 任务'],
        icon: PlusIcon,
        shortcut: 'tasksAdd',
        run: focusAdd
      }
    ],
    { title: t('palette.context.tasks'), level: 'page' }
  )
  useTaskShortcuts({
    onMove: (offset) => {
      const next = adjacentMatterId(keys, selected, offset, lastKeys.current)
      if (next === null) return
      stepTo(next, entries.find((entry) => entry.key === next)?.title)
      if (stacked && paneOpen) focusWhenVisible(findTaskPane)
      else focusRow(next)
    },
    onEnter: () => {
      if (selection.ids !== null || !current) return false
      const focused = document.activeElement?.getAttribute(TASK_ROW_ATTR)
      const key = keys.find((row) => String(row) === focused) ?? current.key
      openKey(key, { title: entries.find((entry) => entry.key === key)?.title })
      if (key === current.key) enterPane()
      else focusWhenVisible(findTaskPane)
      return true
    },
    onAdd: focusAdd,
    onUndo: () => {
      const { store, state } = decisions
      if (!store || !state) return false
      const open =
        answerUndoNotice(state, store.actions) !== null ||
        state.pending.some(({ phase }) => phase === 'window')
      if (open) store.undo({ via: 'key' })
      return open
    }
  })
  const onEscape = useRef<(event: KeyboardEvent) => void>(() => undefined)
  useEffect(() => {
    // 一次退一层：浮着的对话、详情、列表里的焦点。
    onEscape.current = (event) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      if (matterKeysYield(event.target) || isEditableTarget(event.target)) return
      const focused = document.activeElement
      if (!wide && useAIChatPanel.getState().visible) hideChatModal()
      else if (inTaskPane(focused) || (stacked && paneOpen)) leavePane()
      else if (focused?.closest('[data-task-rows]')) (focused as HTMLElement).blur()
      else return
      event.preventDefault()
    }
  })
  useEffect(() => {
    const listener = (event: KeyboardEvent): void => onEscape.current(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  const draggingIds = useTaskDrag((state) => state.ids)
  const nothing = !loading && decisions.ready && entries.length === 0
  const emptyHint = (
    <EmptyState
      fill
      icon={<ListChecksIcon size={22} active={false} />}
      title={t('tasks.empty.title')}
      hint={t('tasks.empty.hint')}
    />
  )

  return (
    <div className="grid h-full min-h-0 grid-cols-[var(--app-second-w,336px)_minmax(420px,1fr)] max-[880px]:grid-cols-1">
      <div
        className={cn(
          'nav-second-col relative flex-col border-r border-[var(--hairline)]',
          paneOpen && 'max-[880px]:hidden'
        )}
        data-nav-second
        data-collapsed={!stacked && listCollapsed ? 'true' : 'false'}
        // 单列时占满：`.nav-second-col` 的宽写在 utilities 之后，只有内联压得过它
        style={stacked ? { width: '100%' } : undefined}
      >
        <div
          className="nav-second-col-inner min-h-0 flex-1 flex-col"
          // 收起和展开的过渡期间内容不跟着变窄
          style={{ width: stacked ? '100%' : listWidth }}
        >
          <TaskListPane
            inputRef={inputRef}
            assistantAvailable={assistantAvailable}
            onAdd={(title, owner) => {
              const { setFilter } = useTasksView.getState()
              if (filter === (owner === 'agent' ? 'mine' : 'assistant')) setFilter('all')
              return add(title, owner)
            }}
            groups={groups}
            rowProps={{
              rows,
              current: selected,
              now,
              locale,
              steps,
              busyItemIds: writes.busyItemIds,
              cancelingIds,
              settlingIds: settling,
              draggingIds,
              selection: selection.ids,
              rename,
              actions
            }}
            loading={loading || !decisions.ready}
            notice={
              <>
                {notice}
                {decisions.failed ? (
                  <div
                    role="alert"
                    className="flex items-center gap-2 py-1 pl-4 pr-3 text-aux text-ink-fg-2"
                  >
                    <span className="min-w-0 flex-1">{t('matters.error.decisionsTitle')}</span>
                    <Button variant="ghost" size="sm" onClick={decisions.retry}>
                      {t('common.reload')}
                    </Button>
                  </div>
                ) : null}
              </>
            }
            empty={
              !nothing ? (
                <p className="px-5 py-12 text-center text-aux text-ink-fg-2">
                  {t(filter === 'all' ? 'tasks.empty.title' : `tasks.empty.${filter}`)}
                </p>
              ) : stacked ? (
                emptyHint
              ) : null
            }
            footer={
              list?.truncated ? (
                <p className="border-t border-[var(--hairline)] px-4 py-2 text-aux text-ink-fg-3">
                  {t('tasks.truncated')}
                </p>
              ) : null
            }
            selecting={selection.ids !== null}
            onSelectMany={
              selection.ids === null && movable.length > 1 ? () => selection.start([]) : undefined
            }
          />
          {selection.ids !== null ? (
            <div className="pointer-events-none absolute inset-x-0 bottom-[18px] z-20 flex justify-center">
              <TaskSelectionBar
                count={selection.selected.length}
                moving={moving}
                onMove={(anchor) => openPicker(selection.selected, anchor)}
                onCancel={selection.clear}
              />
            </div>
          ) : null}
        </div>
      </div>
      <div className={cn('min-h-0 min-w-0', !paneOpen && 'max-[880px]:hidden')}>
        {!paneShown ? null : current ? (
          <TaskEntryPane
            entry={current}
            store={decisions.store}
            state={decisions.state}
            assistantAvailable={assistantAvailable}
            now={now}
            locale={locale}
            writes={writes}
            moveBlocked={current.kind === 'task' ? blockedReason(current.item) : null}
            onMove={(anchor) => {
              if (current.kind === 'task') openPicker([current.item], anchor)
            }}
            onLeave={leavePane}
            onBack={leavePane}
          />
        ) : nothing ? (
          <div className="flex h-full flex-col">{emptyHint}</div>
        ) : (
          <MatterDetailSkeleton />
        )}
      </div>

      <MatterMovePicker
        open={picking !== null}
        anchorRef={pickAnchor}
        fromMatterId={sameMatter(picking) ?? ''}
        fromInbox={picking?.every((item) => item.matter_builtin === 'inbox') ?? false}
        suggestedTitle={picking?.[0]?.title ?? ''}
        onPick={(to) => {
          if (picking) moveTo(picking, picking[0]!.title, to)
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
      {review ? (
        <TaskReview
          key={review.updateId}
          matterId={review.matterId}
          updateId={review.updateId}
          onClose={() => setReview(null)}
        />
      ) : null}
    </div>
  )
}

/** 都在同一件事项里时返回它的编号。 */
function sameMatter(items: readonly MatterTask[] | null): string | null {
  const ids = new Set(items?.map((item) => item.matter_public_id))
  return ids.size === 1 ? [...ids][0]! : null
}

/** 按现在所在的事项分开，已经在目的地的去掉。 */
function splitByMatter(items: readonly MatterTask[], to: MoveDestination): MoveRequest['from'] {
  const from = new Map<string, number[]>()
  for (const { id, matter_public_id: matterId, matter_builtin: builtin } of items) {
    if (
      to.kind === 'matter' ? matterId === to.publicId : to.kind === 'inbox' && builtin === 'inbox'
    ) {
      continue
    }
    from.set(matterId, [...(from.get(matterId) ?? []), id])
  }
  return [...from].map(([matterId, ids]) => ({ matterId, ids }))
}
