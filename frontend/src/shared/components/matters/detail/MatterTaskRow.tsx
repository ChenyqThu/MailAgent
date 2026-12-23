// 任务列表的一行：勾选、标题、谁在做、近的到期。有状况时第二行说清楚，能处理的直接给入口。
// 点开后其余内容在原地展开，不跳页。

import { useId } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'

import { AssistantMark } from '@shared/agent-activity'
import type { MatterItem, MatterItemDispatch, MatterStakeholder } from '@shared/api/types/matter'
import { Avatar } from '@shared/components/ui/Avatar'
import { Checkbox } from '@shared/components/ui/checkbox'
import { CollapsibleRegion } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import type { PopmenuItem } from '@shared/components/ui/Popmenu'
import { StatusText, type StatusTextTone } from '@shared/components/ui/StatusText'
import { cn } from '@shared/lib/cn'
import { agoText, useTextCtx } from '@shared/decisions/deckText'
import type { DecisionKind } from '@shared/decisions/types'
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
import { useTaskTitleDraft, type TaskTitleDraft } from './useTaskTitleDraft'

/** 在等谁：事项页有整条干系人，任务页只有名字。 */
export type TaskWaitingOn = Pick<MatterStakeholder, 'display_name'> &
  Partial<Pick<MatterStakeholder, 'email_normalized'>>

export interface MatterTaskRowLineProps {
  item: MatterItem
  /** 这条行动项最近的一次派发 */
  latest: MatterItemDispatch | undefined
  /** `latest` 那一轮的步骤快照 */
  entry: MatterRunStepsEntry | undefined
  waitingOn: TaskWaitingOn | undefined
  blockers: readonly ItemDep[]
  now: number
  locale: string
  busy: boolean
  /** 点了停下、还在撤销时间里 */
  canceling: boolean
  /** 勾选后先留在原位的那一小会儿：样子已经是做完了 */
  settling: boolean
  /** 任务从哪来的（邮件、Teams……），没有来源资料时不传 */
  source: string | undefined
  /** 等着你处理有多久了。只有「需要我」那一组给。 */
  since: number | null
  /** 正被拖着 */
  dragging: boolean
  /** 多选时传：选没选中，或不能选的原因 */
  selection: { checked: boolean; blocked: string | null } | null
  /** 「更多」和右键共用的菜单 */
  menuItems(): readonly PopmenuItem[]
  onMenu(event: { clientX: number; clientY: number; preventDefault(): void }): void
  onHold(event: React.PointerEvent): void
  /** 多选时点一行，或按着 ⌘、⇧ 点 */
  onSelect(range: boolean): void
  /** 点了这一行：事项页展开或收起，任务页换右边的详情 */
  onActivate(): void
  /** 鼠标中键点这一行。只有任务页有。 */
  onOpenInNewTab?(): void
  onToggleDone(): void
  /** 助手做完的那条，结果还能撤销时传：撤掉写进来的内容，不只是改回没做完 */
  onUndoResult?(): void
  /** 提案不在决策队列里时（已过期，或事项归档了）直接打开审阅 */
  onReview(updateId: number): void
  /** 要你决定的内容。没有时为 null。 */
  decision: { kind: DecisionKind; answered: boolean } | null
}

export interface MatterTaskRowProps extends Omit<MatterTaskRowLineProps, 'onActivate'> {
  open: boolean
  onToggleOpen(): void
  /** 变大一次就进编辑标题；菜单里的「编辑标题」用 */
  renameRequest: number
  /** 写入失败时 reject，编辑框据此留着。失败提示由调用方给。 */
  onRename(title: string): Promise<unknown>
  decision: { kind: DecisionKind; answered: boolean; node: React.ReactNode } | null
  /** 助手的结果，只在展开时显示。没有时为 null。 */
  result: React.ReactNode
  /** 展开后的内容，参数是「改标题」的入口。只在展开时渲染。 */
  children(startRename: () => void): React.ReactNode
}

/** 任务页的行再窄，事项名也至少露出这么多字。 */
const PLACE_HEAD_CHARS = 5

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
    onToggleDone,
    onUndoResult
  }: MatterTaskRowLineProps,
  place: string | undefined,
  /** 展开着，撤销结果的入口在下面的结果里 */
  open: boolean,
  t: TFunction
): RowNote | null {
  const ended = isTaskEnded(item)
  // 助手只写了回信的那次派发也是 done，任务还没做完
  if (latest?.state === 'done' && item.status === 'done') {
    return {
      text: t('matters.tasks.assistantDone'),
      action:
        open && onUndoResult
          ? undefined
          : {
              label: t('matters.tasks.undo'),
              name: t(onUndoResult ? 'matters.tasks.undoResult' : 'matters.tasks.undoLabel', {
                title: item.title
              }),
              run: onUndoResult ?? onToggleDone
            }
    }
  }
  if (ended) {
    return item.status === 'canceled' ? { text: t('matters.item.status.canceled') } : null
  }
  if (canceling) return { text: t('matters.dispatch.canceling') }
  // 刚答完，下面那一句已经写了选了什么
  if (decision?.answered) return null
  if (decision?.kind === 'send') {
    // 前面还要写事项名的地方窄，只写半句
    return { text: t(place ? 'tasks.replyReady' : 'matters.tasks.replyReady'), accent: true }
  }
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

export function TaskWho({
  item,
  latest,
  entry,
  waitingOn,
  decision
}: Pick<
  MatterTaskRowLineProps,
  'item' | 'latest' | 'entry' | 'waitingOn' | 'decision'
>): React.ReactElement {
  const { t } = useTranslation()
  const working = latest?.state === 'queued' || latest?.state === 'running'
  // 归我的任务也可能有助手准备好、等我看的内容，比如写好的回信
  const asking = decision !== null && !decision.answered
  if (item.owner_kind === 'agent' || working || asking) {
    const label = t(
      asking
        ? 'matters.tasks.who.agentAsks'
        : working
          ? 'matters.tasks.who.agentBusy'
          : 'matters.tasks.who.agent'
    )
    return (
      <HoverTip text={label}>
        <span role="img" aria-label={label} className="grid size-5 place-items-center">
          <AssistantMark
            state={asking ? 'waiting' : latest ? taskMarkState(latest, entry) : 'resting'}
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

export function TaskTitleInput({
  title,
  busy,
  className
}: {
  title: TaskTitleDraft
  busy: boolean
  className?: string
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <Input
      autoFocus
      value={title.draft ?? ''}
      disabled={busy}
      onChange={(event) => title.setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (isEnterKey(event)) title.save()
        if (isEscapeKey(event)) {
          event.stopPropagation()
          title.setDraft(null)
        }
      }}
      aria-label={t('matters.item.editTitle')}
      className={className}
    />
  )
}

/** 一行本身。`expand` 是事项页的就地展开；任务页点了换右边的详情，传 `current`。 */
export function MatterTaskRowLine({
  title,
  expand,
  current = false,
  place,
  status,
  ...props
}: MatterTaskRowLineProps & {
  title: TaskTitleDraft
  expand?: { open: boolean; bodyId: string }
  current?: boolean
  /** 第二行开头：在哪件事项里 */
  place?: string
  /** 没有状况可说时第二行写什么 */
  status?: string
}): React.ReactElement {
  const { item, latest, entry, now, locale, busy, settling, source, since, selection } = props
  const { decision, menuItems, onActivate, onToggleDone, onMenu, onHold, onSelect } = props
  const onNewTab = selection === null ? props.onOpenInNewTab : undefined
  const { t } = useTranslation()
  const ctx = useTextCtx()
  const open = expand?.open ?? false
  const menu = menuItems()
  const done = item.status === 'done'
  const note = rowNote(props, place, expand?.open ?? false, t) ?? (status ? { text: status } : null)
  const dueTone = matterDueTone(item.due_at, now)
  const due =
    item.due_at !== null && taskDueShown(item, now)
      ? formatMatterDueRelative(item.due_at, now, locale)
      : null
  const activate = (event: React.MouseEvent): void => {
    if (selection !== null || event.metaKey || event.ctrlKey || event.shiftKey) {
      onSelect(event.shiftKey)
    } else {
      onActivate()
    }
  }
  const secondLine = selection?.blocked ?? null
  const origin = [place, isTaskEnded(item) ? undefined : source].filter((text) => text)

  return (
    <div
      // 整行都能点；键盘和读屏走标题那颗按钮。
      onClick={(event) => {
        if ((event.target as Element).closest('button, input, a')) return
        activate(event)
      }}
      onMouseDown={(event) => {
        // ⇧ 单击延伸选择时，浏览器默认会选中一片文字。
        if (event.shiftKey) event.preventDefault()
        // 中键按下时拦一下，否则 Windows 会进入自动滚动。
        if (event.button === 1 && onNewTab) event.preventDefault()
      }}
      onAuxClick={(event) => {
        if (event.button === 1) onNewTab?.()
      }}
      onContextMenu={(event) => {
        if (!(event.target as Element).closest('input')) onMenu(event)
      }}
      onPointerDown={(event) => {
        if (!(event.target as Element).closest(`input, a, button:not([${TASK_ROW_ATTR}])`)) {
          onHold(event)
        }
      }}
      className={cn(
        'group/row flex cursor-default items-center gap-[5px] rounded-[var(--r-card)] pl-[5px] pr-2.5',
        'transition-colors duration-fast ease-standard',
        !open && !current && 'hover:bg-ink-fg/[0.04]',
        (selection?.checked || current) && '[background-image:var(--sel-wash)]'
      )}
    >
      {selection !== null ? (
        // 只是画出来的：点它就是点这一行，读屏由标题按钮的 aria-pressed 报。
        <span
          aria-hidden
          className={cn(
            'pointer-events-none grid size-7 shrink-0 place-items-center',
            selection.blocked !== null && 'opacity-40'
          )}
        >
          <Checkbox checked={selection.checked} onCheckedChange={() => {}} tabIndex={-1} />
        </span>
      ) : item.kind === 'action' ? (
        <MatterCheckToggle
          done={done}
          label={t('matters.tasks.check', { title: item.title })}
          className="size-7"
          onToggle={onToggleDone}
        />
      ) : (
        // 阻塞和待解问题没有「做完」这个状态，不画勾选框。颜色只留在圆点上。
        <span className="grid size-7 shrink-0 place-items-center">
          <span
            aria-hidden
            className={cn(
              'size-1.5 rounded-full bg-current',
              MATTER_ITEM_KIND_TEXT_CLASS[item.kind]
            )}
          />
        </span>
      )}
      <div className={cn('min-w-0 flex-1 py-[7px]', selection?.blocked && 'opacity-50')}>
        {title.draft !== null ? (
          <TaskTitleInput title={title} busy={busy} className="-my-1 h-7 w-full px-2 text-body" />
        ) : (
          <button
            type="button"
            {...{ [TASK_ROW_ATTR]: item.id }}
            aria-expanded={selection === null ? expand?.open : undefined}
            aria-controls={selection === null ? expand?.bodyId : undefined}
            aria-current={current || undefined}
            aria-pressed={selection?.checked}
            aria-disabled={selection?.blocked ? true : undefined}
            onClick={activate}
            onKeyDown={(event) => {
              if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return
              event.preventDefault()
              const rect = event.currentTarget.getBoundingClientRect()
              onMenu({ clientX: rect.left, clientY: rect.bottom, preventDefault: () => {} })
            }}
            className="block w-full rounded-[var(--r-ctl)] text-left text-body leading-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
          >
            <span
              className={cn(
                'break-words',
                expand ? (open ? 'block' : 'line-clamp-2') : 'block truncate',
                isTaskEnded(item) || settling ? 'text-ink-fg-3' : 'text-ink-fg',
                settling && 'line-through'
              )}
            >
              {item.kind !== 'action' ? (
                <span className="mr-1.5 text-ink-fg-2">{t(`matters.item.kinds.${item.kind}`)}</span>
              ) : null}
              {item.title}
            </span>
          </button>
        )}
        {secondLine !== null ? (
          expand ? (
            <p className="text-aux text-ink-fg-2">{secondLine}</p>
          ) : (
            // 任务页的行高固定，换行会压到下一行。
            <HoverTip asChild multiline text={secondLine}>
              <p className="truncate text-aux text-ink-fg-2">{secondLine}</p>
            </HoverTip>
          )
        ) : note || origin.length > 0 ? (
          <p className="flex min-w-0 items-center text-aux text-ink-fg-3">
            {origin.length > 0 ? (
              <>
                {place ? (
                  // 窄的时候依次让位：先是来源，再是事项名，最后是状况。事项名至少留开头几个字，
                  // 宽度由一份看不见的开头撑着，所以短名字后面不会空出一截。
                  <span
                    data-head={[...place].slice(0, PLACE_HEAD_CHARS).join('')}
                    className="shrink-[100000] before:invisible before:block before:h-0 before:overflow-hidden before:whitespace-pre before:content-[attr(data-head)]"
                  >
                    <span className="line-clamp-1 break-all">{place}</span>
                  </span>
                ) : (
                  <span className="shrink-0">{origin[0]}</span>
                )}
                {origin.length > 1 ? (
                  <span className="min-w-0 shrink-[1000000000] truncate whitespace-pre">
                    {' '}
                    · {origin[1]}
                  </span>
                ) : null}
              </>
            ) : null}
            {origin.length > 0 && note ? (
              <span className="shrink-0 whitespace-pre"> · </span>
            ) : null}
            {note ? <NoteText note={note} /> : null}
            {note?.action ? (
              <button
                type="button"
                aria-label={note.action.name}
                onClick={note.action.run}
                className="ml-2 shrink-0 rounded-[var(--r-ctl)] font-medium text-coral underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
              >
                {note.action.label}
              </button>
            ) : null}
          </p>
        ) : null}
      </div>
      <span className="flex shrink-0 items-center gap-2.5">
        {selection === null && menu.length > 0 ? (
          // 平时让位给时间，指到或聚焦这一行才出来；菜单开着时也留着。
          <span className="hidden group-focus-within/row:inline-flex group-hover/row:inline-flex has-[[aria-expanded=true]]:inline-flex">
            <OverflowMenu items={menu} width={240} />
          </span>
        ) : null}
        {due !== null ? (
          <span
            title={t('matters.item.dueRelative', { time: due })}
            className={cn(
              'text-meta tabular-nums',
              dueTone === null || dueTone === 'neutral'
                ? 'text-ink-fg-3'
                : MATTER_TONE_TEXT_CLASS[dueTone]
            )}
          >
            {due}
          </span>
        ) : since !== null ? (
          <time className="text-meta tabular-nums text-ink-fg-3">{agoText(ctx, since, now)}</time>
        ) : null}
        <TaskWho
          item={item}
          latest={latest}
          entry={entry}
          waitingOn={props.waitingOn}
          decision={decision}
        />
      </span>
    </div>
  )
}

export function MatterTaskRow({
  open,
  onToggleOpen,
  renameRequest,
  onRename,
  result,
  children,
  ...line
}: MatterTaskRowProps): React.ReactElement {
  const { item, latest, entry, busy, dragging, decision } = line
  const bodyId = useId()
  const title = useTaskTitleDraft(item.title, busy, renameRequest, onRename)
  const live = latest?.state === 'queued' || latest?.state === 'running'
  const steps = entry && (live || entry.endClass !== null || open) ? entry : null

  return (
    <li
      data-item={item.id}
      data-open={open || undefined}
      className={cn(
        'rounded-[var(--r-card)] transition-[background-color,margin,opacity] duration-fast ease-standard',
        // 助手在做的展开后仍是一串步骤，不铺底。
        open && 'my-1',
        open && !live && 'bg-[var(--surface-card)]',
        dragging && 'opacity-40'
      )}
    >
      <MatterTaskRowLine
        {...line}
        title={title}
        expand={{ open, bodyId }}
        onActivate={onToggleOpen}
      />
      <CollapsibleRegion expanded={decision !== null && (open || decision.answered)} unmountOnExit>
        {decision?.node}
      </CollapsibleRegion>
      <CollapsibleRegion
        expanded={open && result !== null}
        unmountOnExit
        bodyClassName="pb-3 pl-[38px] pr-4 pt-1"
      >
        {result}
      </CollapsibleRegion>
      {steps ? (
        <div className="pb-2 pl-[38px] pr-4">
          <MatterTaskSteps entry={steps} />
        </div>
      ) : null}
      <CollapsibleRegion
        expanded={open}
        id={bodyId}
        unmountOnExit
        bodyClassName={cn('pl-[38px] pr-4', live ? 'pb-1' : 'pb-3.5')}
      >
        {children(title.start)}
      </CollapsibleRegion>
    </li>
  )
}
