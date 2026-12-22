// 左边那一列：输入框、筛选和分组，下面是虚拟列表。选中哪一条、滚到哪都在 tasksStore 里。

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from 'lucide-react'
import { List, type ListImperativeAPI } from 'react-window'

import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { SegmentedControl } from '@shared/components/ui/segmented'

import { MatterListSkeleton } from '../matters/MatterSkeleton'
import { TaskAddInput } from './TaskAddInput'
import { TaskListRowView, type TaskRowActions, type TaskRowProps } from './TaskListRowView'
import type { TaskGroup, TaskListRow } from './taskRows'
import {
  taskListScroll,
  useTasksView,
  type NewTaskOwner,
  type TaskFilter,
  type TaskGrouping
} from './tasksStore'

const FILTERS: readonly TaskFilter[] = ['all', 'mine', 'assistant']
const GROUPINGS: readonly TaskGrouping[] = ['state', 'matter', 'source']
const HEAD_HEIGHT = 36
const ENTRY_HEIGHT = 54
/** 量到真实高度之前的回落视口 */
const DEFAULT_VIEWPORT_HEIGHT = 720

export function TaskListPane({
  inputRef,
  assistantAvailable,
  onAdd,
  groups,
  rowProps,
  loading,
  notice,
  empty,
  footer,
  onSelectMany
}: {
  inputRef: Ref<HTMLInputElement>
  assistantAvailable: boolean
  onAdd(title: string, owner: NewTaskOwner): Promise<void>
  /** 筛选之后的全部分组，收起的也在 */
  groups: readonly TaskGroup[]
  rowProps: Omit<TaskRowProps, 'actions'> & { actions: TaskRowActions }
  loading: boolean
  /** 列表上方的说明：决定没读出来、数据可能过期 */
  notice: ReactNode
  /** 一条都没有时写什么 */
  empty: ReactNode
  footer: ReactNode
  /** 没有能选的时候不传 */
  onSelectMany: (() => void) | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  const filter = useTasksView((state) => state.filter)
  const setFilter = useTasksView((state) => state.setFilter)
  const { rows } = rowProps
  const listRef = useRef<ListImperativeAPI>(null)
  useReveal(listRef, rows, groups)

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-2 px-3 pb-1 pt-3">
        <TaskAddInput inputRef={inputRef} assistantAvailable={assistantAvailable} onAdd={onAdd} />
        <div className="flex items-center justify-between gap-2">
          <SegmentedControl
            value={filter}
            onChange={setFilter}
            options={FILTERS.map((id) => ({ value: id, label: t(`tasks.filter.${id}`) }))}
            ariaLabel={t('tasks.filter.label')}
          />
          <GroupingMenu onSelectMany={onSelectMany} />
        </div>
      </div>
      {notice}
      <div className="min-h-0 flex-1" data-task-rows="">
        {rows.length > 0 ? (
          <List
            listRef={listRef}
            rowComponent={TaskListRowView}
            rowCount={rows.length}
            rowHeight={rowHeight}
            rowProps={rowProps}
            overscanCount={6}
            defaultHeight={DEFAULT_VIEWPORT_HEIGHT}
            className="scrollbar-thin"
            style={{ height: '100%' }}
            aria-label={t('matters.tasks.label')}
            onScroll={(event) => {
              taskListScroll.top = event.currentTarget.scrollTop
            }}
          />
        ) : loading ? (
          <MatterListSkeleton />
        ) : (
          empty
        )}
      </div>
      {footer}
    </div>
  )
}

function rowHeight(index: number, { rows }: TaskRowProps): number {
  return rows[index]?.kind === 'head' ? HEAD_HEIGHT : ENTRY_HEIGHT
}

/** 回来时滚到离开时的位置；换了选中的一条，就把它滚进来，收起的组先展开。 */
function useReveal(
  listRef: React.RefObject<ListImperativeAPI | null>,
  rows: readonly TaskListRow[],
  groups: readonly TaskGroup[]
): void {
  const reveal = useTasksView((state) => state.reveal)
  const shown = rows.length > 0
  const restored = useRef(false)
  useLayoutEffect(() => {
    const element = listRef.current?.element
    if (!shown || !element || restored.current) return
    restored.current = true
    element.scrollTo({ top: taskListScroll.top })
  }, [listRef, shown])
  useEffect(() => {
    if (reveal === null || !shown) return
    const index = rows.findIndex((row) => row.kind === 'entry' && row.entry.key === reveal)
    if (index >= 0) {
      listRef.current?.scrollToRow({ index, align: 'auto' })
      useTasksView.setState({ reveal: null })
      return
    }
    const group = groups.find(({ entries }) => entries.some((entry) => entry.key === reveal))
    if (group) useTasksView.getState().expandGroup(group.id)
  }, [groups, listRef, reveal, rows, shown])
}

function GroupingMenu({
  onSelectMany
}: {
  onSelectMany: (() => void) | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  const grouping = useTasksView((state) => state.grouping)
  const setGrouping = useTasksView((state) => state.setGrouping)
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const items: PopmenuItem[] = [
    ...GROUPINGS.map((id) => ({
      kind: 'radio' as const,
      id,
      label: t(`tasks.grouping.${id}`),
      checked: grouping === id,
      closeOnSelect: true,
      onSelect: () => setGrouping(id)
    })),
    { kind: 'separator', id: 'separator' },
    {
      kind: 'action',
      id: 'select-many',
      label: t('matters.move.select'),
      disabled: onSelectMany === undefined,
      onSelect: () => onSelectMany?.()
    }
  ]
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('common.labelValue', {
          label: t('tasks.grouping.label'),
          value: t(`tasks.grouping.${grouping}`)
        })}
        onClick={() => setOpen(!open)}
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--r-ctl)] px-2 text-aux text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06] hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
      >
        {t(`tasks.grouping.${grouping}`)}
        <ChevronDown size={14} aria-hidden />
      </button>
      <Popmenu
        open={open}
        onClose={() => setOpen(false)}
        ariaLabel={t('tasks.grouping.label')}
        portal
        align="end"
        width={200}
        triggerRef={triggerRef}
        items={items}
      />
    </>
  )
}
