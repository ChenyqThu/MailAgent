// 任务列表的一行：勾选、标题、谁在做、近的到期。有状况时第二行说清楚，能处理的直接给入口。
// 点开后其余内容在原地展开，不跳页。

import { useId, useState } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'

import { AssistantMark } from '@shared/agent-activity'
import type { MatterItem, MatterItemDispatch, MatterStakeholder } from '@shared/api/types/matter'
import { Avatar } from '@shared/components/ui/Avatar'
import { CollapsibleRegion } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { StatusText, type StatusTextTone } from '@shared/components/ui/StatusText'
import { cn } from '@shared/lib/cn'
import { formatMatterDueRelative } from '@shared/lib/matterDerive'
import { runErrorText } from '@shared/lib/runErrorText'

import { taskMarkState } from '../assistant/taskMarkState'
import { blockedSentence, blockersTip, type ItemDep } from '../deps/itemDepsModel'
import { MatterCheckToggle } from '../MatterCheckRow'
import { isEnterKey, isEscapeKey } from '../matterKeys'
import { MATTER_ITEM_KIND_TEXT_CLASS, MATTER_TONE_TEXT_CLASS, matterDueTone } from '../matterVocab'
import type { MatterRunStepsEntry } from '../steps/runSteps'
import { MatterTaskSteps } from './MatterTaskSteps'
import { isTaskEnded, taskDueShown } from './matterTasks'
import { TASK_ROW_ATTR } from './taskFocus'

export interface MatterTaskRowProps {
  item: MatterItem
  /** 这条行动项最近的一次派发 */
  latest: MatterItemDispatch | undefined
  /** `latest` 那一轮的步骤快照 */
  entry: MatterRunStepsEntry | undefined
  waitingOn: MatterStakeholder | undefined
  blockers: readonly ItemDep[]
  now: number
  locale: string
  open: boolean
  busy: boolean
  /** 点了停下、还在撤销时间里 */
  canceling: boolean
  /** 勾选后先留在原位的那一小会儿：样子已经是做完了 */
  settling: boolean
  onToggleOpen(): void
  onToggleDone(): void
  /** 写入失败时 reject，编辑框据此留着。失败提示由调用方给。 */
  onRename(title: string): Promise<unknown>
  /** 提案不在决策队列里时（已过期，或事项归档了）直接打开审阅 */
  onReview(updateId: number): void
  /** 要你决定的内容，或刚答完的那一句。没有时为 null。 */
  decision: { answered: boolean; node: React.ReactNode } | null
  /** 展开后的内容，参数是「改标题」的入口。只在展开时渲染。 */
  children(startRename: () => void): React.ReactNode
}

interface RowNote {
  text: string
  tone?: StatusTextTone
  /** 等着你的那几种用强调色 */
  accent?: boolean
  /** 悬停时的补充 */
  tip?: string
  action?: { label: string; name?: string; run(): void }
}

/** 第二行：只在有状况时出现。 */
function rowNote(
  {
    item,
    latest,
    entry,
    waitingOn,
    blockers,
    canceling,
    decision,
    onReview,
    onToggleDone
  }: MatterTaskRowProps,
  t: TFunction
): RowNote | null {
  const ended = isTaskEnded(item)
  if (latest?.state === 'done') {
    return {
      text: t('matters.tasks.assistantDone'),
      action:
        item.status === 'done'
          ? {
              label: t('matters.tasks.undo'),
              name: t('matters.tasks.undoLabel', { title: item.title }),
              run: onToggleDone
            }
          : undefined
    }
  }
  if (ended) {
    return item.status === 'canceled' ? { text: t('matters.item.status.canceled') } : null
  }
  if (canceling) return { text: t('matters.dispatch.canceling') }
  // 刚答完，下面那一句已经写了选了什么
  if (decision?.answered) return null
  if (latest?.state === 'failed') {
    // 步骤下面已经写了怎么失败的、接下来能做什么
    if (entry?.endClass) return null
    const reason =
      typeof latest.error?.code === 'string' ? ` · ${runErrorText(latest.error.code, t)}` : ''
    return { text: `${t('matters.dispatch.state.failed')}${reason}`, tone: 'fail' }
  }
  if (latest?.state === 'awaiting_input') {
    return { text: t('matters.dispatch.state.awaiting_input'), accent: true }
  }
  if (latest?.state === 'proposed') {
    const updateId = latest.update_id
    return {
      text: t('matters.dispatch.state.proposed'),
      accent: true,
      action:
        updateId === null || decision
          ? undefined
          : { label: t('matters.dispatch.review'), run: () => onReview(updateId) }
    }
  }
  if (latest?.state === 'queued') {
    return {
      text: t(
        entry?.waitingOn === 'same_matter'
          ? 'assistant.task.waitingSameMatter'
          : 'matters.dispatch.state.queued'
      )
    }
  }
  if (latest?.state === 'running') return null
  if (waitingOn) {
    return {
      text: t('matters.item.waitingOn', {
        name: waitingOn.display_name ?? waitingOn.email_normalized ?? '—'
      })
    }
  }
  if (blockers.length > 0) {
    return { text: blockedSentence(blockers, t), tone: 'warn', tip: blockersTip(blockers, t) }
  }
  if (item.status === 'waiting' || item.status === 'blocked') {
    return {
      text: t(`matters.item.status.${item.status}`),
      tone: item.status === 'blocked' ? 'warn' : 'neutral'
    }
  }
  return null
}

function NoteText({ note }: { note: RowNote }): React.ReactElement {
  const text = (
    <StatusText
      tone={note.tone}
      className={note.accent ? 'text-coral' : undefined}
      tabIndex={note.tip ? 0 : undefined}
    >
      {note.text}
    </StatusText>
  )
  return note.tip ? (
    <HoverTip asChild multiline text={note.tip}>
      {text}
    </HoverTip>
  ) : (
    text
  )
}

function TaskWho({
  item,
  latest,
  entry,
  waitingOn
}: Pick<MatterTaskRowProps, 'item' | 'latest' | 'entry' | 'waitingOn'>): React.ReactElement | null {
  const { t } = useTranslation()
  if (item.kind !== 'action') return null
  const working = latest?.state === 'queued' || latest?.state === 'running'
  if (item.owner_kind === 'agent' || working) {
    const label = t(working ? 'matters.tasks.who.agentBusy' : 'matters.tasks.who.agent')
    return (
      <HoverTip text={label}>
        <span role="img" aria-label={label} className="grid size-5 place-items-center">
          <AssistantMark
            state={latest ? taskMarkState(latest, entry) : 'resting'}
            size={20}
            autoRest
          />
        </span>
      </HoverTip>
    )
  }
  if (waitingOn) {
    const name = waitingOn.display_name ?? waitingOn.email_normalized ?? '—'
    const label = t('matters.item.waitingOn', { name })
    return (
      <HoverTip text={label}>
        <span role="img" aria-label={label} className="grid size-5 place-items-center">
          <Avatar
            name={waitingOn.display_name ?? waitingOn.email_normalized ?? ''}
            id={waitingOn.email_normalized}
            size={20}
          />
        </span>
      </HoverTip>
    )
  }
  return (
    <HoverTip text={t('matters.tasks.who.mine')}>
      <span
        role="img"
        aria-label={t('matters.tasks.who.mine')}
        className="grid size-5 place-items-center"
      >
        <Avatar name="" icon={t('matters.tasks.who.me')} size={20} className="rounded-full" />
      </span>
    </HoverTip>
  )
}

export function MatterTaskRow(props: MatterTaskRowProps): React.ReactElement {
  const { item, latest, entry, now, locale, open, busy, settling, decision } = props
  const { onToggleOpen, onToggleDone, onRename, children } = props
  const { t } = useTranslation()
  const bodyId = useId()
  const [titleDraft, setTitleDraft] = useState<string | null>(null)
  const done = item.status === 'done'
  const note = rowNote(props, t)
  const dueTone = matterDueTone(item.due_at, now)
  const due =
    item.due_at !== null && taskDueShown(item, now)
      ? formatMatterDueRelative(item.due_at, now, locale)
      : null
  const live = latest?.state === 'queued' || latest?.state === 'running'
  const steps = entry && (live || entry.endClass !== null || open) ? entry : null

  const saveTitle = (): void => {
    const next = titleDraft?.trim()
    if (busy) return
    if (!next || next === item.title) {
      setTitleDraft(null)
      return
    }
    onRename(next).then(
      () => setTitleDraft(null),
      () => undefined
    )
  }

  return (
    <li
      data-item={item.id}
      data-open={open || undefined}
      className={cn(
        'rounded-[var(--r-card)] transition-[background-color,margin] duration-fast ease-standard',
        open && 'my-1 bg-ink-fg/[0.035]'
      )}
    >
      <div
        // 整行都能点；键盘和读屏走标题那颗按钮。
        onClick={(event) => {
          if ((event.target as Element).closest('button, input, a')) return
          onToggleOpen()
        }}
        className={cn(
          'flex cursor-default items-start gap-1.5 rounded-[var(--r-card)] pl-1.5 pr-2.5',
          'transition-colors duration-fast ease-standard',
          !open && 'hover:bg-ink-fg/[0.04]'
        )}
      >
        {item.kind === 'action' ? (
          <MatterCheckToggle
            done={done}
            label={t('matters.tasks.check', { title: item.title })}
            className="my-1 size-7"
            onToggle={onToggleDone}
          />
        ) : (
          // 阻塞和待解问题没有「做完」这个状态，不画勾选框。
          <span className="my-1 grid size-7 shrink-0 place-items-center">
            <span
              aria-hidden
              className={cn(
                'size-1.5 rounded-full bg-current',
                MATTER_ITEM_KIND_TEXT_CLASS[item.kind]
              )}
            />
          </span>
        )}
        <div className="min-w-0 flex-1 py-2">
          {titleDraft !== null ? (
            <Input
              autoFocus
              value={titleDraft}
              disabled={busy}
              onChange={(event) => setTitleDraft(event.target.value)}
              onKeyDown={(event) => {
                if (isEnterKey(event)) saveTitle()
                if (isEscapeKey(event)) {
                  event.stopPropagation()
                  setTitleDraft(null)
                }
              }}
              aria-label={t('matters.item.editTitle')}
              className="-my-1 h-7 w-full px-2 text-body"
            />
          ) : (
            <button
              type="button"
              {...{ [TASK_ROW_ATTR]: item.id }}
              aria-expanded={open}
              aria-controls={bodyId}
              onClick={onToggleOpen}
              className="block w-full rounded-[var(--r-ctl)] text-left text-body leading-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
            >
              <span
                className={cn(
                  'break-words',
                  open ? 'block' : 'line-clamp-2',
                  isTaskEnded(item) || settling ? 'text-ink-fg-3' : 'text-ink-fg',
                  settling && 'line-through'
                )}
              >
                {item.kind !== 'action' ? (
                  <span className={cn('mr-1.5', MATTER_ITEM_KIND_TEXT_CLASS[item.kind])}>
                    {t(`matters.item.kinds.${item.kind}`)}
                  </span>
                ) : null}
                {item.title}
              </span>
            </button>
          )}
          {note ? (
            <p className="mt-0.5 flex min-w-0 items-center gap-2 text-aux">
              <NoteText note={note} />
              {note.action ? (
                <button
                  type="button"
                  aria-label={note.action.name}
                  onClick={note.action.run}
                  className="shrink-0 rounded-[var(--r-ctl)] font-medium text-coral underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
                >
                  {note.action.label}
                </button>
              ) : null}
            </p>
          ) : null}
        </div>
        <span className="flex h-9 shrink-0 items-center gap-2">
          {due !== null ? (
            <span
              title={t('matters.item.dueRelative', { time: due })}
              className={cn(
                'text-aux tabular-nums',
                dueTone === null || dueTone === 'neutral'
                  ? 'text-ink-fg-3'
                  : MATTER_TONE_TEXT_CLASS[dueTone]
              )}
            >
              {due}
            </span>
          ) : null}
          <TaskWho item={item} latest={latest} entry={entry} waitingOn={props.waitingOn} />
        </span>
      </div>
      <CollapsibleRegion expanded={decision !== null && (open || decision.answered)} unmountOnExit>
        {decision?.node}
      </CollapsibleRegion>
      {steps ? (
        <div className="pb-2 pl-10 pr-4">
          <MatterTaskSteps entry={steps} />
        </div>
      ) : null}
      <CollapsibleRegion expanded={open} id={bodyId} unmountOnExit bodyClassName="pb-3 pl-10 pr-4">
        {children(() => setTitleDraft(item.title))}
      </CollapsibleRegion>
    </li>
  )
}
