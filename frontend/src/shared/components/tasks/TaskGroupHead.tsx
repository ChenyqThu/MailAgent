import { useTranslation } from 'react-i18next'

import { CollapseChevron } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import { matterTitle } from '@shared/lib/matterTitle'

import { TASK_DROP_OVER_CLASS, useTaskDrag } from '../matters/move/taskDrag'
import { MatterLink } from './MatterLink'
import { groupDropId } from './taskDrop'
import type { TaskGroup } from './taskRows'

export function TaskGroupHead({
  group,
  collapsed,
  onToggle
}: {
  group: TaskGroup
  collapsed: boolean
  onToggle(): void
}): React.ReactElement {
  const { t } = useTranslation()
  const { label, entries } = group
  const drop = groupDropId(group)
  const over = useTaskDrag((state) => drop !== null && state.over === drop)
  const matter = label.by === 'matter' ? label.matter : null
  const name =
    label.by === 'state'
      ? t(`tasks.groups.${label.state}`)
      : label.by === 'source'
        ? t(`tasks.source.${label.source}`)
        : matter
          ? matterTitle(matter.title, matter.builtin, t)
          : t('tasks.noMatter')
  const count = (
    <span
      className={cn(
        'shrink-0 tabular-nums',
        label.by === 'state' && label.state === 'mine' && 'text-coral'
      )}
    >
      {entries.length}
    </span>
  )
  const chevron = (
    <CollapseChevron
      expanded={!collapsed}
      size={11}
      className={cn(
        !collapsed &&
          'opacity-0 transition-opacity duration-fast group-hover/head:opacity-100 group-focus-within/head:opacity-100'
      )}
    />
  )
  return (
    <h2
      data-task-group={group.id}
      className={cn(
        'group/head flex h-full items-end rounded-[var(--r-ctl)] px-2.5 pb-1 text-aux text-ink-fg-3',
        over && TASK_DROP_OVER_CLASS
      )}
    >
      {matter?.publicId ? (
        <span className="flex h-6 min-w-0 items-center gap-1.5">
          <MatterLink matter={matter} className="truncate" />
          {count}
          <HoverTip asChild text={t('matters.groupHead.toggle')}>
            {/* eslint-disable-next-line mailagent/no-raw-control -- 收起状态在 tasksStore 里，Disclosure 不能受控 */}
            <button
              type="button"
              aria-expanded={!collapsed}
              aria-label={t('common.labelValue', {
                label: t('matters.groupHead.toggle'),
                value: name
              })}
              onClick={onToggle}
              className="grid size-6 place-items-center rounded-[var(--r-ctl)] hover:text-ink-fg-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
            >
              {chevron}
            </button>
          </HoverTip>
        </span>
      ) : (
        // eslint-disable-next-line mailagent/no-raw-control -- 收起状态在 tasksStore 里，Disclosure 不能受控
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={onToggle}
          className="flex h-6 min-w-0 items-center gap-1.5 rounded-[var(--r-ctl)] transition-colors duration-fast ease-standard hover:text-ink-fg-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
        >
          <span className="truncate">{name}</span>
          {count}
          {chevron}
        </button>
      )}
    </h2>
  )
}
