// 任务域 peek：任务页列表的只读投影，按状态分组，筛选跟着任务页走。点一条就去任务页打开它。
// 不建牌堆，也不放勾选和菜单：浮层随指针离开就卸载，装不住正在进行的操作。

import { useMemo } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import {
  decisionItemId,
  decisionLines
} from '@shared/components/matters/assistant/matterDecisionRows'
import {
  buildTaskEntries,
  groupTaskEntries,
  matchesFilter
} from '@shared/components/tasks/taskRows'
import { DONE_GROUP, useTasksView } from '@shared/components/tasks/tasksStore'
import { useMatterTasks } from '@shared/components/tasks/useMatterTasks'
import { useDecisionQueue } from '@shared/decisions/useDecisionQueue'
import { useNowTick } from '@shared/hooks/useNowTick'
import { cn } from '@shared/lib/cn'
import { matterTitle } from '@shared/lib/matterTitle'
import { navigateToDomain } from '@shared/navigation/domain-location'

import { PeekEmpty, PeekError, PeekHeader, PeekSkeleton, type PeekListProps } from './PeekChrome'

export default function TasksPeekList({ onNavigate }: PeekListProps): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const now = useNowTick()
  const filter = useTasksView((state) => state.filter)
  const selected = useTasksView((state) => state.selected)
  const query = useMatterTasks()
  const { cards } = useDecisionQueue({}, 'matter')
  const groups = useMemo(() => {
    const tasks = query.data?.items ?? []
    const known = new Set(tasks.map((task) => task.id))
    const dispatches = tasks.flatMap((task) => (task.latest_dispatch ? [task.latest_dispatch] : []))
    const entries = buildTaskEntries({
      tasks,
      decisions: cards.map((card) => {
        const itemId = decisionItemId(card, dispatches)
        return {
          key: itemId !== null && known.has(itemId) ? itemId : card.id,
          decision: { card, entry: null, answered: null }
        }
      }),
      later: query.data?.later ?? [],
      adding: [],
      settling: new Map(),
      cardTitle: ({ card }) => decisionLines(card).lead,
      now
    })
    return groupTaskEntries(
      entries.filter((entry) => matchesFilter(entry, filter)),
      'state'
    ).filter((group) => group.id !== DONE_GROUP)
  }, [cards, filter, now, query.data])

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-nav-peek-list="tasks">
      <PeekHeader title={t('tasks.nav')} />
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto pb-2">
        {query.isPending ? (
          <PeekSkeleton />
        ) : query.isError && query.data === undefined ? (
          <PeekError text={t('tasks.error.title')} onReload={() => void query.refetch()} />
        ) : groups.length === 0 ? (
          <PeekEmpty text={t(filter === 'all' ? 'tasks.empty.title' : `tasks.empty.${filter}`)} />
        ) : (
          groups.map((group) => (
            <section key={group.id}>
              <h3 className="px-4 pb-1 pt-3 text-aux text-ink-fg-3">
                {group.label.by === 'state' ? t(`tasks.groups.${group.label.state}`) : null}{' '}
                <span
                  className={cn(
                    'tabular-nums',
                    group.label.by === 'state' && group.label.state === 'mine' && 'text-coral'
                  )}
                >
                  {group.entries.length}
                </span>
              </h3>
              <ul className="px-1.5">
                {group.entries.map((entry) => (
                  <li key={entry.key}>
                    {/* eslint-disable-next-line mailagent/no-raw-control -- 浮层里的行没有分隔线，留白也比 ListRow 窄 */}
                    <button
                      type="button"
                      aria-current={entry.key === selected || undefined}
                      onClick={() => {
                        useTasksView.getState().open(entry.key)
                        navigateToDomain(navigate, 'tasks')
                        onNavigate()
                      }}
                      className={cn(
                        'block w-full rounded-[var(--r-card)] px-2.5 py-[7px] text-left transition-colors duration-fast ease-standard focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70',
                        entry.key === selected
                          ? '[background-image:var(--sel-wash)]'
                          : 'hover:bg-ink-fg/[0.04]'
                      )}
                    >
                      <span className="block truncate text-body leading-5 text-ink-fg">
                        {entry.title}
                      </span>
                      <span className="block truncate text-aux text-ink-fg-3">
                        {[
                          entry.matter && matterTitle(entry.matter.title, entry.matter.builtin, t),
                          t(`tasks.source.${entry.source}`)
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  )
}
