// 一条任务展开后的内容：说明、清单、时间和来源、前置任务、执行历史，最后一排操作。

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { StepIcon } from '@shared/agent-activity'
import type { ReportAgentConfig } from '@shared/api/types'
import type {
  MatterItem,
  MatterItemDispatch,
  MatterItemExecProfile,
  MatterResourceListItem
} from '@shared/api/types/matter'
import { LinkIcon } from '@shared/components/icons'
import { TranslatedBody } from '@shared/components/email/TranslatedBody'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useDraft } from '@shared/hooks/useDraft'
import { useKeymapPresence } from '@shared/hooks/useKeymapShortcut'
import { cn } from '@shared/lib/cn'
import { formatMatterAgo, formatMatterDate } from '@shared/lib/matterDerive'
import { recomputeObjectTabLock } from '@shared/state/tab-workspace-bridge'
import { taskDescriptionDraftKey } from '@shared/state/task-drafts'

import { ItemDepsSection } from '../deps/ItemDepsSection'
import {
  MAX_DEPS_PER_ITEM,
  NO_DEPS,
  allDepsDone,
  blockedSentence,
  blockersOf,
  depsOf,
  type ItemDep
} from '../deps/itemDepsModel'
import { isEscapeKey, isSubmitKey } from '../matterKeys'
import { TaskActions, type TaskAction } from './TaskActions'
import { TaskHandoffPanel } from './TaskHandoffPanel'
import { TaskHistory } from './TaskHistory'
import { useTaskHandoff } from './useTaskHandoff'
import { undoableResultOf, useUndoTaskResult } from './useUndoTaskResult'

/** 交给助手要用到的；只有行动项有。 */
export interface TaskExecution {
  /** 从新到旧 */
  dispatches: readonly MatterItemDispatch[]
  agents: readonly ReportAgentConfig[]
  /** 本事项全部活着的依赖 */
  deps: readonly ItemDep[]
  onProfileChange(profile: MatterItemExecProfile): void
}

/** 任务说明那一行里的文字动作，字号和颜色跟着这一行。 */
function FactAction({
  label,
  disabled,
  onClick,
  children
}: {
  /** 读屏名字；不传就念按钮上的字 */
  label?: string
  disabled: boolean
  onClick(): void
  children: string
}): React.ReactElement {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="rounded-[var(--r-ctl)] underline-offset-2 hover:text-ink-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-50"
    >
      {children}
    </button>
  )
}

export function MatterTaskBody({
  matterId,
  item,
  source,
  now,
  locale,
  busy,
  deciding,
  onStartRename,
  onDescribe,
  onDelete,
  onUndoAdd,
  onOpenResource,
  onMove,
  moveBlocked,
  execution
}: {
  matterId: string
  item: MatterItem
  source: MatterResourceListItem | undefined
  now: number
  locale: string
  busy: boolean
  /** 上面有等你决定的内容 */
  deciding: boolean
  onStartRename(): void
  /** 写入失败时 reject，编辑框据此留着。失败提示由调用方给。 */
  onDescribe(description: string | null): Promise<unknown>
  onDelete(): void
  /** 助手没有先问、自己加进来的任务才有 */
  onUndoAdd: (() => void) | undefined
  onOpenResource(item: MatterResourceListItem): void
  /** 归档和废纸篓里的事项不给 */
  onMove: (() => void) | undefined
  /** 不能移到别的事项的原因 */
  moveBlocked: string | null
  /** 没有「交给助手」这回事时为 null */
  execution: TaskExecution | null
}): React.ReactElement {
  const { t } = useTranslation()
  const { draft: kept, save, clear } = useDraft<string>(taskDescriptionDraftKey(item.id))
  const [draft, setDraft] = useState<string | null>(() => kept ?? null)
  // 恢复出来的编辑态不抢焦点。
  const [focusOnEdit, setFocusOnEdit] = useState(false)
  useEffect(() => {
    if (draft !== null) save(draft)
    recomputeObjectTabLock('task', item.id)
  }, [draft, item.id, save])
  useKeymapPresence(['mattersSubmit'], draft !== null)

  const close = (): void => {
    clear()
    setDraft(null)
  }
  const saveDescription = (): void => {
    if (draft === null || busy) return
    const next = draft.trim() || null
    if (next === (item.description ?? null)) close()
    else onDescribe(next).then(close, () => undefined)
  }

  const [panel, setPanel] = useState<'handoff' | 'deps' | null>(null)
  const handoff = useTaskHandoff(matterId, item, execution?.dispatches[0])
  const undoResult = useUndoTaskResult(matterId)
  const resultId = undoableResultOf(execution?.dispatches[0])
  const deps = execution?.deps ?? NO_DEPS
  const blockers = blockersOf(deps, item.id)
  const pending = busy || handoff.pending
  const ready =
    execution !== null &&
    handoff.canHandOff &&
    item.owner_kind === 'agent' &&
    allDepsDone(deps, item.id)
  const toggle = (id: 'handoff' | 'deps') => () =>
    setPanel((current) => (current === id ? null : id))

  const facts = [
    // 有一轮在进行时，行上已经写了到哪一步
    item.status === 'in_progress' && !handoff.live ? t('matters.item.status.in_progress') : null,
    item.due_at !== null && item.status !== 'done'
      ? t('matters.page.due', { date: formatMatterDate(item.due_at, locale) })
      : null,
    item.status === 'done' && item.completed_at !== null
      ? t('matters.item.completedAt', { time: formatMatterAgo(item.completed_at, now, locale) })
      : null,
    ready ? t('assistant.task.deps.ready') : null,
    item.found_by === 'triage'
      ? t(
          item.created_by_kind === 'system'
            ? 'matters.assistant.owner.addedByAssistant'
            : 'matters.assistant.owner.foundTriage'
        )
      : item.found_by === 'quick_add'
        ? t('matters.assistant.owner.foundQuickAdd')
        : null
  ].filter((fact): fact is string => fact !== null)

  const actions: TaskAction[] = [
    execution && handoff.canHandOff
      ? {
          id: 'hand-off',
          label: t(handoff.again ? 'matters.dispatch.restart' : 'matters.dispatch.start'),
          run: toggle('handoff'),
          keep: true,
          disabled: pending,
          blocked: blockers.length > 0 ? blockedSentence(blockers, t) : null,
          expanded: panel === 'handoff'
        }
      : null,
    execution && handoff.stop
      ? { id: 'stop', label: t('matters.dispatch.stop'), run: handoff.stop, keep: true }
      : null,
    execution && handoff.takeBack
      ? {
          id: 'take-back',
          label: t('matters.assistant.owner.toMine'),
          run: handoff.takeBack,
          keep: true,
          disabled: pending
        }
      : null,
    {
      id: 'rename',
      label: t('matters.item.editTitle'),
      run: onStartRename,
      disabled: busy
    },
    draft === null
      ? {
          id: 'describe',
          label: t(
            item.description ? 'matters.tasks.descriptionEdit' : 'matters.tasks.descriptionAdd'
          ),
          run: () => {
            setFocusOnEdit(true)
            setDraft(item.description ?? '')
          },
          disabled: busy
        }
      : null,
    execution && depsOf(deps, item.id).length < MAX_DEPS_PER_ITEM
      ? {
          id: 'add-dep',
          label: t('assistant.task.deps.add'),
          run: toggle('deps'),
          expanded: panel === 'deps'
        }
      : null,
    onMove
      ? { id: 'move', label: t('matters.move.action'), run: onMove, blocked: moveBlocked }
      : null,
    {
      id: 'delete',
      label: t('matters.item.deleteItem'),
      run: onDelete,
      danger: true,
      disabled: busy
    }
  ].filter((action) => action !== null)

  return (
    <div className="space-y-2">
      {draft !== null ? (
        <div>
          <textarea
            autoFocus={focusOnEdit}
            rows={3}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (isSubmitKey(event)) {
                event.preventDefault()
                saveDescription()
              } else if (isEscapeKey(event)) {
                event.stopPropagation()
                if (draft !== (item.description ?? '')) event.currentTarget.blur()
                else close()
              }
            }}
            aria-label={t('matters.item.description')}
            className="w-full resize-y rounded-[var(--r-ctl)] bg-ink-1 px-2.5 py-1.5 text-body text-ink-fg outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
          />
          <div className="mt-1 flex justify-end gap-1.5">
            <Button type="button" size="sm" variant="ghost" onClick={close} className="text-aux">
              {t('matters.actions.cancel')}
            </Button>
            <HoverTip shortcut="mattersSubmit">
              <Button type="button" size="sm" disabled={busy} onClick={saveDescription}>
                {t('matters.actions.save')}
              </Button>
            </HoverTip>
          </div>
        </div>
      ) : item.description ? (
        <div className="[&_.mail-body]:text-body [&_.mail-body]:leading-relaxed [&_.mail-body_p:last-child]:mb-0 [&_.mail-body_p]:mb-2">
          <TranslatedBody text={item.description} />
        </div>
      ) : null}
      {item.checklist.length > 0 ? (
        <ul className="space-y-1 text-body">
          {item.checklist.map((entry) => (
            <li
              key={entry.id}
              className={cn('flex gap-2', entry.done ? 'text-ink-fg-3' : 'text-ink-fg-1')}
            >
              <StepIcon state={entry.done ? 'done' : 'todo'} className="mt-[3px]" />
              <span className={cn('min-w-0 break-words', entry.done && 'line-through')}>
                {entry.text}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {facts.length > 0 || source || resultId !== null ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-aux text-ink-fg-2">
          {facts.map((fact) => (
            <span key={fact}>{fact}</span>
          ))}
          {resultId !== null ? (
            <span className="inline-flex items-center gap-2">
              {t('matters.tasks.resultWritten')}
              <FactAction
                label={t('matters.tasks.undoResult', { title: item.title })}
                disabled={busy || undoResult.pending}
                onClick={() => undoResult.undo(item, resultId)}
              >
                {t('matters.tasks.undo')}
              </FactAction>
            </span>
          ) : null}
          {onUndoAdd ? (
            <FactAction disabled={busy} onClick={onUndoAdd}>
              {t('matters.tasks.undoAdd')}
            </FactAction>
          ) : null}
          {source ? (
            <button
              type="button"
              onClick={() => onOpenResource(source)}
              className="inline-flex items-center gap-1 rounded-[var(--r-ctl)] underline-offset-2 hover:text-ink-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
            >
              <LinkIcon size={11} />
              {t('matters.item.source')}
            </button>
          ) : null}
        </p>
      ) : null}
      {execution ? (
        <>
          <ItemDepsSection
            matterId={matterId}
            itemId={item.id}
            deps={deps}
            picking={panel === 'deps'}
            onPickingChange={(picking) =>
              setPanel((current) => (picking ? 'deps' : current === 'deps' ? null : current))
            }
          />
          <TaskHistory
            item={item}
            dispatches={execution.dispatches}
            agents={execution.agents}
            now={now}
            locale={locale}
          />
        </>
      ) : null}
      <TaskActions actions={actions} compact={deciding} />
      {execution && panel === 'handoff' && handoff.canHandOff ? (
        <TaskHandoffPanel
          item={item}
          agents={execution.agents}
          pending={pending}
          blocked={blockers.length > 0}
          onProfileChange={execution.onProfileChange}
          onConfirm={(executorId) =>
            void handoff.handOff(executorId).then((done) => done && setPanel(null))
          }
          onClose={() => setPanel(null)}
        />
      ) : null}
    </div>
  )
}
