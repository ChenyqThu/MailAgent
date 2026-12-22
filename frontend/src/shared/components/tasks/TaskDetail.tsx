// 右边的任务详情：标题、从哪来、等你决定的内容、助手的步骤、说明和操作，底部一句话框。
//
// 换任务时先用清单里已有的字段画出来，派发历史、依赖和来源资料读到了再补，不整块换成骨架。

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { CalendarDays, Link2, Mail, MessagesSquare, PenLine, type LucideIcon } from 'lucide-react'

import type { DecisionDeckStore, DeckState } from '@shared/decisions/types'
import { Button } from '@shared/components/ui/button'

import { MatterDecision } from '../matters/assistant/MatterDecision'
import type { RowDecision } from '../matters/assistant/useMatterDecisions'
import { NO_DEPS } from '../matters/deps/itemDepsModel'
import { useItemDeps } from '../matters/deps/useItemDeps'
import { MatterTaskBody } from '../matters/detail/MatterTaskBody'
import { TaskTitleInput, TaskWho } from '../matters/detail/MatterTaskRow'
import { MatterTaskSteps } from '../matters/detail/MatterTaskSteps'
import { isTaskEnded } from '../matters/detail/matterTasks'
import type { TaskItemWrites } from '../matters/detail/useTaskItemWrites'
import { useTaskTitleDraft } from '../matters/detail/useTaskTitleDraft'
import { useUndoAssistantTask } from '../matters/detail/useUndoAssistantTask'
import { useMatterAgentProfiles, useMatterItemDispatches, useMattersApi } from '../matters/hooks'
import { matterDetailQueryOptions } from '../matters/matterDetailQuery'
import { matterResourceTitle } from '../matters/matterResource'
import { useMatterRunSteps } from '../matters/steps/useMatterRunSteps'
import { MatterLink } from './MatterLink'
import { sayToAssistant } from './sayToAssistant'
import { TaskPane, TaskPaneMeta, TaskPaneTitle } from './TaskPane'
import { TaskSayBox } from './TaskSayBox'
import type { TaskEntry, TaskSource } from './taskRows'
import { useMatterSources } from './useMatterSources'

const DAY_MS = 86_400_000

const SOURCE_ICONS: Record<TaskSource, LucideIcon> = {
  email: Mail,
  teams: MessagesSquare,
  calendar: CalendarDays,
  manual: PenLine,
  other: Link2
}

export interface TaskDetailProps {
  entry: Extract<TaskEntry, { kind: 'task' }>
  store: DecisionDeckStore | null
  state: DeckState | null
  assistantAvailable: boolean
  now: number
  locale: string
  writes: TaskItemWrites
  onMove(anchor: Element | null): void
  moveBlocked: string | null
  /** 从决定区里按 Esc 出来 */
  onLeave(): void
  onBack(): void
}

/** 调用方按任务编号给 key。 */
export function TaskDetail({
  entry,
  store,
  state,
  assistantAvailable,
  now,
  locale,
  writes,
  onMove,
  moveBlocked,
  onLeave,
  onBack
}: TaskDetailProps): React.ReactElement {
  const { t } = useTranslation()
  const { item, decision } = entry
  const matterId = item.matter_public_id
  const api = useMattersApi()
  // query-optional: 只用来打开来源资料，读不到就只写来源的种类
  const matter = useQuery(matterDetailQueryOptions(api, matterId)).data?.matter
  const { resources, open: openResource, drawer } = useMatterSources(matterId, matter?.version)
  // query-optional: 读不到就只有清单里带的最近一次派发
  const all = useMatterItemDispatches(matterId, item.kind === 'action').data
  const latest = item.latest_dispatch ?? undefined
  const history = useMemo(
    () => all?.filter((dispatch) => dispatch.item_id === item.id) ?? (latest ? [latest] : []),
    [all, item.id, latest]
  )
  // query-optional: 读不到就不显示步骤，状态照样在
  const runs = useMatterRunSteps(matterId, latest !== undefined).data
  const run = runs?.find((row) => row.dispatchId === latest?.id)
  // query-optional: 能不能开始由服务端判断
  const deps = useItemDeps(matterId).data ?? NO_DEPS
  // query-optional: 读不到就只有默认的那一个执行者
  const agents = useMatterAgentProfiles(assistantAvailable).data ?? []
  const undoAdd = useUndoAssistantTask(matterId)
  const busy = writes.busyItemIds.has(item.id)
  const title = useTaskTitleDraft(item.title, busy, 0, (next) =>
    writes.edit(matterId, item, { title: next })
  )

  const source =
    item.source_resource_id === null
      ? undefined
      : resources.find((row) => row.resource.id === item.source_resource_id)
  const SourceIcon = SOURCE_ICONS[entry.source]
  const live = latest?.state === 'queued' || latest?.state === 'running'
  const waitingOn =
    item.waiting_on_name === null || isTaskEnded(item) || live ? null : item.waiting_on_name

  return (
    <TaskPane onBack={onBack} footer={assistantAvailable ? <TaskSayBox task={item} /> : null}>
      {title.draft !== null ? (
        <TaskTitleInput
          title={title}
          busy={busy}
          className="-mx-2 h-8 w-[calc(100%+16px)] px-2 text-subj font-semibold"
        />
      ) : (
        <TaskPaneTitle>
          <span
            // 键盘和读屏走下面的「编辑标题」。拖选标题文字时不进编辑。
            onClick={() => {
              if (!window.getSelection()?.toString()) title.start()
            }}
            className="cursor-text"
          >
            {item.title}
          </span>
        </TaskPaneTitle>
      )}
      <TaskPaneMeta>
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <SourceIcon size={14} aria-hidden className="shrink-0" />
          {source ? (
            <button
              type="button"
              onClick={() => openResource(source)}
              className="min-w-0 truncate rounded-[var(--r-ctl)] underline-offset-2 hover:text-ink-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
            >
              {matterResourceTitle(source.resource, t)}
            </button>
          ) : (
            t(`tasks.source.${entry.source}`)
          )}
        </span>
        {entry.matter ? (
          <MatterLink matter={entry.matter} itemId={item.id} className="truncate" />
        ) : null}
        <span className="inline-flex shrink-0 items-center gap-1.5">
          <TaskWho item={item} latest={latest} entry={run} waitingOn={undefined} decision={null} />
          {t(item.owner_kind === 'agent' || live ? 'tasks.who.agent' : 'tasks.who.me')}
        </span>
      </TaskPaneMeta>

      {waitingOn !== null ? (
        <WaitingLine
          name={waitingOn}
          days={Math.floor((now - item.updated_at) / DAY_MS)}
          onWrite={
            assistantAvailable
              ? () =>
                  sayToAssistant(
                    item,
                    t('tasks.waiting.prompt', { name: waitingOn, title: item.title })
                  )
              : undefined
          }
        />
      ) : null}
      {decision && store && state ? (
        <DecisionCard store={store} state={state} decision={decision} onLeave={onLeave} />
      ) : null}
      {run ? (
        <section className="mt-6">
          <h2 className="mb-1.5 text-aux text-ink-fg-3">{t('tasks.detail.steps')}</h2>
          <MatterTaskSteps entry={run} />
        </section>
      ) : null}
      <div className="mt-6">
        <MatterTaskBody
          matterId={matterId}
          item={item}
          source={undefined}
          now={now}
          locale={locale}
          busy={busy || undoAdd.pending}
          deciding={decision !== undefined}
          onStartRename={title.start}
          onDescribe={(description) => writes.edit(matterId, item, { description })}
          onDelete={() => writes.remove(matterId, item)}
          onUndoAdd={
            item.undo_suggestion_id == null || isTaskEnded(item)
              ? undefined
              : () => undoAdd.undo(item)
          }
          onOpenResource={openResource}
          onMove={() => onMove(document.querySelector('[data-task-title]'))}
          moveBlocked={moveBlocked}
          execution={
            // 只有行动项能交给助手，其余两种在服务端没有执行这回事。
            item.kind === 'action' && (assistantAvailable || history.length > 0)
              ? {
                  dispatches: history,
                  agents,
                  deps,
                  onProfileChange: (profile) => writes.setProfile(matterId, item, profile)
                }
              : null
          }
        />
      </div>
      {drawer}
    </TaskPane>
  )
}

export function DecisionCard({
  store,
  state,
  decision,
  titled = false,
  onLeave
}: {
  store: DecisionDeckStore
  state: DeckState
  decision: RowDecision
  titled?: boolean
  onLeave(): void
}): React.ReactElement {
  return (
    <div className="mt-5 max-w-[680px] rounded-[var(--r-card)] bg-[var(--surface-card)]">
      <MatterDecision
        store={store}
        state={state}
        decision={decision}
        titled={titled}
        onClose={onLeave}
        className="rounded-[var(--r-card)] px-5 py-4"
      />
    </div>
  )
}

function WaitingLine({
  name,
  days,
  onWrite
}: {
  name: string
  /** 任务最近一次改动到现在；等的起点没有单独记 */
  days: number
  /** 助手关着时没有 */
  onWrite: (() => void) | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-2 text-body text-ink-fg">
      <span>
        {days > 0
          ? t('tasks.waiting.days', { name, count: days })
          : t('matters.item.waitingOn', { name })}
      </span>
      {onWrite ? (
        <Button type="button" size="sm" variant="secondary" onClick={onWrite}>
          {t('tasks.waiting.write')}
        </Button>
      ) : null}
    </div>
  )
}
