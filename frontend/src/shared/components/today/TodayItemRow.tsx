// 例外面的一条条目行（L4 批次 2 设计 §4.3）。
//
// 视觉密度照 `notifications/NotificationPanel::NotificationRow`（26px 图标容器 + 标题/时间一行
// + 摘要一行 + hover 出 `⋯`），多出来的一件是 **triage 说明是一等字段**：为什么这条会进队列，
// 直接写在行上，不要求用户点进去才知道。
//
// 响应位按源分四条（都复用既有通道，本行不新造写面）：
//   · run `paused_pending` → 行内展开嵌 `PendingApprovalPanel`（它本就是 session-scoped 的
//     独立卡，已在三处非 chat 位复用过）；本行以**现有 props** 嵌入，不改它的内部。
//   · 提案 → 一跳事项详情的评审卡（既有 matter deep-link：store intent + navigate）。
//   · 信号 → 行内 `⋯` 菜单 resolve / snooze / dismiss，复用既有 triage mutation。
//   · `paused_expired` / `failed` → 跳该 run 的执行记录（AgentRecordView 既有导航）。
//
// 🔴 pending 的**唯一真值**是 gateway 进程内存的 stash：渲染 `paused_pending` 行时 live 查一次
// `/approval/pending`，miss（404 / gateway 重启 / 不可达）→ 诚实降级成「已失效」，不给一个按了
// 没反应的批准键。分组仍只由后端读态决定（红线：前端不自行推导 state），这次探测只决定
// **行内的可操作性**。

import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import type { TFunction } from 'i18next'
import { MoreHorizontal, type LucideIcon } from 'lucide-react'

import { PendingApprovalPanel } from '@shared/assistant/PendingApprovalPanel'
import { fetchPendingApproval } from '@shared/assistant/approvalRecordClient'
import { RunStateBadge } from '@shared/components/agents/custom-agent/RunStateBadge'
import {
  clearMatterEditDraft,
  readMatterEditDraft,
  writeMatterEditDraft
} from '@shared/components/matters/detail/matterEditDrafts'
import { ATTENTION_ACTION_LABEL_KEY } from '@shared/components/matters/attentionMeta'
import { MatterDispatchStateBadge } from '@shared/components/matters/MatterDispatchStateBadge'
import { DISPATCH_CANCEL_SCOPE } from '@shared/components/matters/useCancelDispatch'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { ageLabel } from '@shared/lib/ageLabel'
import { cn } from '@shared/lib/cn'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'

import type { AttentionAction } from '@shared/components/matters/hooks'
import type { TodayGroupId, TodayItem } from './todayGroups'
import { TODAY_GROUP_TONE, TODAY_SOURCE_ICONS, TODAY_TONE_CLASS } from './todayVocab'

/** 相对时间的适用窗（同 NotificationPanel：过了一天就报绝对日期，「30 天前」没有信息量）。 */
const RELATIVE_WINDOW_MS = 24 * 60 * 60 * 1000

/** 信号菜单项对应的单键（useTodayShortcuts 注册的同一组键位）。 */
const SIGNAL_ACTION_SHORTCUT = {
  resolved: 'todayResolve',
  snoozed: 'todaySnooze',
  dismissed: 'todayDismiss'
} as const

export interface TodayRowHandlers {
  /** 打开事项详情（提案的评审卡 / 信号所属事项）。 */
  onOpenMatter(publicId: string): void
  /** 打开该次 run 的执行记录（headless 会话）。 */
  onOpenRecord(sessionId: number): void
  /** 信号 triage（复用既有 mutation，含乐观移除）。`reason` 只有「忽略并写原因」会带。 */
  onSignalAction(
    matterPublicId: string,
    signalId: number,
    action: AttentionAction,
    reason?: string
  ): void
  /** run `paused_pending` / 派发 `awaiting_input` 行内展开 / 收起（审批卡 / 回答框）。 */
  onToggleExpand(itemId: string | null): void
  /** 只在展开的仍是这一行时收起。异步完成后用它：等待期间用户可能已经展开了别的行。 */
  onCollapse(itemId: string): void
  /** 决策落地后让父层刷新四条源。 */
  onDecided(): void
  /** 回答 agent 的反问（派发 `awaiting_input`）—— 回答后服务端开新一轮 run。 */
  onDispatchAnswer(matterPublicId: string, dispatchId: number, text: string): Promise<unknown>
  /** 取消一次派发（只在还能取消的态上给入口）。8 秒内可撤销，期间这一行显示「正在取消」。 */
  onDispatchCancel(matterPublicId: string, dispatchId: number, title: string): void
}

export function TodayItemRow({
  item,
  groupId,
  nowMs,
  expanded,
  menuOpen,
  onMenuOpenChange,
  handlers
}: {
  item: TodayItem
  groupId: TodayGroupId
  /** 由页面统一注入的「此刻」—— 逐行各读一次 `Date.now()` 会让同一屏的相对时间基准不一致，
   *  也过不了 react-hooks/purity。 */
  nowMs: number
  expanded: boolean
  menuOpen: boolean
  onMenuOpenChange(id: string | null): void
  handlers: TodayRowHandlers
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const moreRef = useRef<HTMLButtonElement>(null)
  const rowRef = useRef<HTMLButtonElement>(null)
  const toneClass = TODAY_TONE_CLASS[TODAY_GROUP_TONE[groupId]]
  const icon = TODAY_SOURCE_ICONS[item.source]

  // 三种处理都是一键、可撤销。想留下忽略理由的走单独一项「忽略并写原因」：它把菜单换成一行
  // 输入框 + 确认，交互样式照 `_cardShell.tsx` 的拒绝理由框。菜单关闭（换行 / 点别处）时
  // 清空草稿 —— 同 `_cardShell` 的「返回不留存草稿」不变量，`useId` 而非字面量：一屏可能
  // 同时挂多条信号行。
  const [dismissReasonOpen, setDismissReasonOpen] = useState(false)
  const [dismissReasonText, setDismissReasonText] = useState('')
  const dismissReasonId = useId()
  const [prevMenuOpen, setPrevMenuOpen] = useState(menuOpen)
  if (prevMenuOpen !== menuOpen) {
    setPrevMenuOpen(menuOpen)
    if (!menuOpen) {
      setDismissReasonOpen(false)
      setDismissReasonText('')
    }
  }

  const isPausedPending = item.source === 'run' && item.state === 'paused_pending'
  const sessionId = item.source === 'run' ? item.link.sessionId : null
  // live 探测。key 用 `qk.agentApprovalPending(sessionId)` 本体 —— `PendingApprovalPanel`
  // 决策后 invalidate 的正是这个前缀，本行跟着重探、自动失活。
  const probe = useQuery({
    queryKey: qk.agentApprovalPending(sessionId),
    queryFn: () => (sessionId == null ? Promise.resolve(null) : fetchPendingApproval(sessionId)),
    enabled: isPausedPending && sessionId != null,
    staleTime: 3_000
  })
  const pending = probe.data ?? null
  const canApprove = isPausedPending && pending != null
  const stashMiss = isPausedPending && probe.isSuccess && pending == null
  // 探测失败 ≠ 失效：审批可能还在，只是这次没查到。说「没能确认」并给重试，行主动作退回看记录。
  const probeFailed = isPausedPending && probe.isError && pending == null

  const age = nowMs - item.at
  const time =
    item.at <= 0
      ? ''
      : age < RELATIVE_WINDOW_MS
        ? ageLabel(t, age)
        : new Date(item.at).toLocaleDateString(i18n.language, { month: 'numeric', day: 'numeric' })

  // 派发：`awaiting_input` 的主动作是行内展开回答框（这一行的整个存在意义就是「回答我」）；
  // 其余（进面的只剩 `failed`）跳去事项详情看这一轮为什么挂了。
  const cancelingIds = useDeferredHidden(DISPATCH_CANCEL_SCOPE)
  const canceling = item.source === 'dispatch' && cancelingIds.has(String(item.link.dispatchId))
  // 正在取消的派发不再给回答入口：撤销窗口里交出的回答会开新一轮，到期的取消又把它停掉。
  const isAwaitingAnswer =
    item.source === 'dispatch' && item.state === 'awaiting_input' && !canceling

  // 行主动作。等审批探测未落地时**不给入口** —— 否则那一瞬的点击会按「跳记录页」处理，
  // 用户以为点的是「去批准」。
  let primary: (() => void) | null = null
  if (isAwaitingAnswer) {
    primary = () => handlers.onToggleExpand(expanded ? null : item.id)
  } else if (item.source === 'proposal' || item.source === 'signal' || item.source === 'dispatch') {
    const publicId = item.link.matterPublicId
    primary = () => handlers.onOpenMatter(publicId)
  } else if (canApprove) {
    primary = () => handlers.onToggleExpand(expanded ? null : item.id)
  } else if (isPausedPending && !probe.isSuccess && !probeFailed) {
    primary = null
  } else if (sessionId != null) {
    primary = () => handlers.onOpenRecord(sessionId)
  }

  // 派发的行内菜单只有一条「取消派发」，且只在还能取消的态上给 —— `failed` 是终态，
  // 服务端会拒（CAS），画一个必然报错的入口比不画更糟。
  const dispatchMenuItems: PopmenuItem[] =
    item.source === 'dispatch' && isAwaitingAnswer
      ? [
          {
            kind: 'action' as const,
            id: 'cancel-dispatch',
            label: t('today.dispatch.cancelDispatch'),
            onSelect: () => {
              onMenuOpenChange(null)
              handlers.onDispatchCancel(item.link.matterPublicId, item.link.dispatchId, item.title)
            }
          }
        ]
      : []

  const menuItems: PopmenuItem[] =
    item.source === 'dispatch'
      ? dispatchMenuItems
      : item.source !== 'signal'
        ? []
        : dismissReasonOpen
          ? [
              {
                kind: 'custom' as const,
                id: 'dismiss-reason',
                content: (
                  <DismissReasonForm
                    id={dismissReasonId}
                    value={dismissReasonText}
                    onChange={setDismissReasonText}
                    onBack={() => {
                      setDismissReasonOpen(false)
                      setDismissReasonText('')
                    }}
                    onConfirm={() => {
                      const trimmed = dismissReasonText.trim()
                      onMenuOpenChange(null)
                      handlers.onSignalAction(
                        item.link.matterPublicId,
                        item.link.signalId,
                        'dismissed',
                        trimmed.length > 0 ? trimmed : undefined
                      )
                    }}
                    t={t}
                  />
                )
              }
            ]
          : [
              ...(['resolved', 'snoozed', 'dismissed'] as const).map((action) => ({
                kind: 'action' as const,
                id: action,
                label: t(ATTENTION_ACTION_LABEL_KEY[action]),
                shortcut: shortcutDisplay(SIGNAL_ACTION_SHORTCUT[action]),
                onSelect: () => {
                  onMenuOpenChange(null)
                  handlers.onSignalAction(item.link.matterPublicId, item.link.signalId, action)
                }
              })),
              {
                kind: 'action' as const,
                id: 'dismiss-with-reason',
                label: t('today.menu.dismissWithReason'),
                // Popmenu 默认点完就关菜单；这一项要留在原地换成理由框。
                keepOpen: true,
                onSelect: () => setDismissReasonOpen(true)
              }
            ]

  const face = (
    <>
      <RowFace icon={icon} iconClass={toneClass.icon} />
      <RowBody
        item={item}
        time={time}
        canceling={canceling}
        preview={canApprove ? (pending?.inputPreview ?? null) : null}
      />
    </>
  )

  return (
    <div data-testid="today-item" data-source={item.source}>
      <div
        className={cn(
          'group relative flex items-start gap-2.5 px-3 py-2.5',
          'border-b border-[var(--hairline)] last:border-b-0',
          'transition-colors duration-fast',
          menuOpen ? 'bg-ink-3' : 'hover:bg-ink-3'
        )}
      >
        {/* 主区：有响应位才是按钮。没有的（无会话的终态 run / 探测未落地）渲染成静态块 ——
            一个按了没反应的按钮比不可点更糟。 */}
        {primary === null ? (
          <span className="flex min-w-0 flex-1 gap-2.5 text-left">{face}</span>
        ) : (
          <button
            ref={rowRef}
            type="button"
            data-today-row={item.id}
            onClick={primary}
            aria-expanded={canApprove ? expanded : undefined}
            className="flex min-w-0 flex-1 gap-2.5 text-left"
          >
            {face}
          </button>
        )}

        {/* hover 唯一动作钮：更多（只有信号有 triage 菜单）。平时半透明、悬停变实。 */}
        {menuItems.length > 0 && (
          <span className="-mr-1 shrink-0">
            <HoverTip side="left" text={t('today.menu.trigger')}>
              <button
                ref={moreRef}
                type="button"
                aria-label={t('today.menu.trigger')}
                onClick={(event) => {
                  event.stopPropagation()
                  onMenuOpenChange(menuOpen ? null : item.id)
                }}
                className={cn(
                  'mt-px grid size-6 place-items-center rounded-[var(--r-ctl)] text-ink-fg-2 opacity-40',
                  'transition-opacity duration-fast ease-standard',
                  'hover:bg-ink-fg/[0.08] hover:text-ink-fg focus-visible:opacity-100 group-hover:opacity-100',
                  menuOpen && 'opacity-100'
                )}
              >
                <MoreHorizontal size={13} />
              </button>
            </HoverTip>
          </span>
        )}
        {/* 🔴 portal 档不是可选项：列表在 `overflow-y-auto` 容器里，行内 absolute 的菜单会被
            容器整块裁掉（贴底那几行等于点不出菜单）。 */}
        {menuOpen && menuItems.length > 0 ? (
          <Popmenu
            open
            onClose={() => onMenuOpenChange(null)}
            ariaLabel={t('today.menu.trigger')}
            items={menuItems}
            triggerRef={moreRef}
            portal
            align="end"
            width={208}
          />
        ) : null}
      </div>

      {/* stash miss = 这条审批已经点不动了（超时或应用重启）。诚实说出来，不展开卡；行主
          动作同时退化成「去看执行记录」。 */}
      {stashMiss && (
        <div className="px-3 pb-2.5">
          <div
            data-testid="today-stash-miss"
            className="rounded-[var(--r-ctl)] border border-ink-border bg-ink-3/70 px-2.5 py-1.5 text-meta text-ink-fg-2"
          >
            {t('today.run.stashMiss')}
          </div>
        </div>
      )}

      {probeFailed && (
        <div className="px-3 pb-2.5">
          <div
            data-testid="today-stash-check-failed"
            className="flex items-center gap-2 rounded-[var(--r-ctl)] border border-ink-border bg-ink-3/70 px-2.5 py-1.5 text-meta text-ink-fg-2"
          >
            <span className="min-w-0 flex-1">{t('agents.custom.runs.approvalCheckFailed')}</span>
            <Button
              variant="ghost"
              size="sm"
              disabled={probe.isFetching}
              onClick={() => void probe.refetch()}
            >
              {t('common.reload')}
            </Button>
          </div>
        </div>
      )}

      {/* 行内审批卡。showExpiredState 传 false —— 失效态由上面那一块自己画，不重复两遍。 */}
      {expanded && canApprove && sessionId != null && (
        <div className="px-3 pb-3 pt-1.5">
          <PendingApprovalPanel
            sessionId={sessionId}
            agentName={item.title}
            onDecided={() => {
              handlers.onToggleExpand(null)
              handlers.onDecided()
            }}
          />
        </div>
      )}

      {/* 行内回答框（agent 的反问）。与审批卡同一个展开位、同一条纪律：回答落地后收起
          并让父层刷新 —— 这一条会在下一次拉取里变成 queued（新一轮 run）。 */}
      {expanded && item.source === 'dispatch' && isAwaitingAnswer && (
        <div className="px-3 pb-3 pt-1.5">
          <DispatchAnswerForm
            draftKey={`dispatch-answer:${item.link.dispatchId}`}
            question={item.question}
            options={item.options}
            onSubmit={async (text) => {
              await handlers.onDispatchAnswer(item.link.matterPublicId, item.link.dispatchId, text)
              handlers.onCollapse(item.id)
              handlers.onDecided()
            }}
            onCancel={() => {
              handlers.onCollapse(item.id)
              rowRef.current?.focus()
            }}
            t={t}
          />
        </div>
      )}
    </div>
  )
}

/**
 * 表单内的 ⌘↩ 提交。只在焦点落在这张表单里时响应：回答框和忽略理由框可能同时在场，
 * 总线按后注册优先，不限定范围会让一张表单的 ⌘↩ 提交到另一张。
 */
function useSubmitShortcut(
  rootRef: React.RefObject<HTMLElement | null>,
  onSubmit: () => void
): void {
  const latest = useRef(onSubmit)
  useEffect(() => {
    latest.current = onSubmit
  })
  const handler = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (!(evt.target instanceof Node) || !rootRef.current?.contains(evt.target)) return false
      evt.preventDefault()
      latest.current()
      return true
    },
    [rootRef]
  )
  useKeymapShortcut('todaySubmit', handler, { allowInEditable: true })
}

/** Esc 返回，并停在表单这一层，不再冒泡给别处的 Esc 处理（如把整个弹出菜单关掉）。 */
function escapeToBack(onBack: () => void): (e: React.KeyboardEvent) => void {
  return (e) => {
    // 输入法选词时的 Esc 是取消候选，不是返回。
    if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
    e.preventDefault()
    e.stopPropagation()
    onBack()
  }
}

/**
 * agent 反问的回答框 —— 两步式的第二步（第一步是行主动作展开它），交互样式与
 * `DismissReasonForm` 同源：抬头 + textarea + 返回/确认。
 *
 * 🔴 空回答不给提交：服务端 `text` 是 `min_length=1`，点下去只会拿到一个 400。
 * 备选项（agent 给了才有）是**填充**输入框而不是直接提交 —— 人可以改。
 *
 * 没发出去的内容按派发暂存在内存里，发送成功才清：收起、展开别的行、离开今日页都会卸载
 * 这张表单，而发送可能在那之后才失败。
 */
function DispatchAnswerForm({
  draftKey,
  question,
  options,
  onSubmit,
  onCancel,
  t
}: {
  draftKey: string
  question: string | null
  options: readonly string[]
  /** 抛错 = 没发出去：表单与已写的内容保留，由这里提示。成功后调用方收起表单。 */
  onSubmit(text: string): Promise<void>
  onCancel(): void
  t: TFunction
}): React.ReactElement {
  const fieldId = useId()
  const metaCls = useCjkMonoSwap('text-meta')
  const fieldRef = useRef<HTMLTextAreaElement>(null)
  const [text, setTextState] = useState(() => readMatterEditDraft<string>(draftKey) ?? '')
  const setText = (next: string): void => {
    setTextState(next)
    writeMatterEditDraft(draftKey, next)
  }
  const [submitting, setSubmitting] = useState(false)
  const trimmed = text.trim()
  const submit = async (): Promise<void> => {
    if (trimmed.length === 0 || submitting) return
    setSubmitting(true)
    try {
      await onSubmit(trimmed)
      clearMatterEditDraft(draftKey)
    } catch (err) {
      toastFailure({ title: t('today.dispatch.answerFailed'), error: err, t })
      fieldRef.current?.focus()
    } finally {
      setSubmitting(false)
    }
  }
  const rootRef = useRef<HTMLDivElement>(null)
  useSubmitShortcut(rootRef, () => void submit())
  return (
    <div
      ref={rootRef}
      onKeyDown={escapeToBack(() => {
        if (!submitting) onCancel()
      })}
      data-testid="today-dispatch-answer"
      className="space-y-1.5 rounded-[var(--r-ctl)] border border-ink-border bg-ink-2/70 p-2.5"
    >
      <label className={cn('block text-ink-fg-2', metaCls)} htmlFor={fieldId}>
        {question != null && question.length > 0 ? question : t('today.dispatch.answerLabel')}
      </label>
      {options.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {options.map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setText(option)}
              className="rounded-full border border-ink-border-soft px-2 py-0.5 text-micro text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
            >
              {option}
            </button>
          ))}
        </div>
      )}
      <textarea
        id={fieldId}
        ref={fieldRef}
        rows={2}
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={t('today.dispatch.answerPlaceholder')}
        className="w-full resize-y rounded-md border border-ink-border-soft bg-ink-2 px-2 py-1.5 text-aux text-ink-fg placeholder:text-ink-fg-3 focus:border-ink-border focus:outline-none"
      />
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={submitting}
          className="mr-auto rounded-md text-meta text-ink-fg-3 transition-colors duration-fast hover:text-ink-fg-2 disabled:opacity-50"
        >
          {t('today.dispatch.answerBack')}
        </button>
        <HoverTip asChild shortcut="todaySubmit">
          <button
            type="button"
            disabled={trimmed.length === 0 || submitting}
            onClick={() => void submit()}
            className="inline-flex h-7 items-center justify-center rounded-md bg-[rgb(var(--c-accent))] px-2.5 text-aux font-medium leading-none text-[rgb(var(--c-accent-fg))] transition-opacity duration-fast hover:opacity-90 disabled:opacity-50"
          >
            {submitting ? t('today.dispatch.answerSending') : t('today.dispatch.answerConfirm')}
          </button>
        </HoverTip>
      </div>
    </div>
  )
}

/** 「忽略并写原因」的理由框（`Popmenu` 的 `custom` 逃生舱内容）。
 *  交互样式照 `_cardShell.tsx` 的 `ApprovalActions` 拒绝理由框：一行 label + textarea +
 *  返回/确认。理由留空 → `onConfirm` 那侧已经把空串折成 `undefined`，这里只管输入。 */
function DismissReasonForm({
  id,
  value,
  onChange,
  onBack,
  onConfirm,
  t
}: {
  id: string
  value: string
  onChange(value: string): void
  onBack(): void
  onConfirm(): void
  t: TFunction
}): React.ReactElement {
  const rootRef = useRef<HTMLDivElement>(null)
  useSubmitShortcut(rootRef, onConfirm)
  return (
    <div ref={rootRef} onKeyDown={escapeToBack(onBack)} className="space-y-1.5 p-1">
      <label className="block text-meta text-ink-fg-3" htmlFor={id}>
        {t('today.menu.dismissReasonLabel')}
      </label>
      <textarea
        id={id}
        rows={2}
        autoFocus
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t('today.menu.dismissReasonPlaceholder')}
        className="w-full resize-y rounded-md border border-ink-border-soft bg-ink-2 px-2 py-1.5 text-aux text-ink-fg placeholder:text-ink-fg-3 focus:border-ink-border focus:outline-none"
      />
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onBack}
          className="mr-auto rounded-md text-meta text-ink-fg-3 transition-colors duration-fast hover:text-ink-fg-2"
        >
          {t('today.menu.dismissBack')}
        </button>
        <HoverTip asChild shortcut="todaySubmit">
          <button
            type="button"
            onClick={onConfirm}
            className="inline-flex h-7 items-center justify-center rounded-md bg-[rgb(var(--c-accent))] px-2.5 text-aux font-medium leading-none text-[rgb(var(--c-accent-fg))] transition-opacity duration-fast hover:opacity-90"
          >
            {t('today.menu.dismissConfirm')}
          </button>
        </HoverTip>
      </div>
    </div>
  )
}

function RowFace({ icon, iconClass }: { icon: LucideIcon; iconClass: string }): React.ReactElement {
  const Icon = icon
  return (
    <span
      className={cn('mt-px grid size-[26px] shrink-0 place-items-center rounded-lg', iconClass)}
    >
      <Icon size={14} strokeWidth={2} />
    </span>
  )
}

function RowBody({
  item,
  time,
  canceling,
  preview
}: {
  item: TodayItem
  time: string
  /** 这次派发正在撤销窗口里等待取消。 */
  canceling: boolean
  /** 服务端审批 preview（`/approval/pending` 的 `inputPreview`）—— **不是**模型自述。 */
  preview: string | null
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="flex items-baseline justify-between gap-2">
        <span className="truncate text-aux font-medium text-ink-fg">{item.title}</span>
        <span className="flex shrink-0 items-baseline gap-1.5">
          {/* run 的 9 值读态原样透传（RunStateBadge 是穷举 switch + assertNever）——
              `succeeded + paused_handoff` 永远画成「等待审批」而不是「成功完成」。 */}
          {item.source === 'run' && <RunStateBadge state={item.state} />}
          {/* 派发的执行态同理原样透传（`matterDispatchVocab` 的穷举表）——「等你回答」与
              「失败」在这里就必须一眼分得开（warn 琥珀 vs critical 红）。 */}
          {item.source === 'dispatch' &&
            (canceling ? (
              <span className="text-aux text-ink-fg-3">{t('matters.dispatch.canceling')}</span>
            ) : (
              <MatterDispatchStateBadge state={item.state} />
            ))}
          {time.length > 0 && <span className="font-mono text-micro text-ink-fg-3">{time}</span>}
        </span>
      </span>
      {/* 派发行的标题是**行动项**、提案行的标题是修改摘要，所以「哪件事」得另占一行
          （其余源的标题本身就是事项/agent）。 */}
      {(item.source === 'dispatch' || item.source === 'proposal') &&
        item.matterTitle.length > 0 && (
          <span className="mt-0.5 truncate text-micro text-ink-fg-3">{item.matterTitle}</span>
        )}
      {/* triage 说明：一等字段，行上直读；原始码 / 原文只在悬停时给。 */}
      {item.triageLogic.length > 0 &&
        (item.triageDetail ? (
          <HoverTip asChild side="bottom" text={item.triageDetail}>
            <span className="mt-0.5 line-clamp-2 text-meta text-ink-fg-2">{item.triageLogic}</span>
          </HoverTip>
        ) : (
          <span className="mt-0.5 line-clamp-2 text-meta text-ink-fg-2">{item.triageLogic}</span>
        ))}
      {preview != null && preview.length > 0 && (
        <span className="mt-1 line-clamp-2 break-words rounded-md border border-ink-border-soft bg-ink-1/60 px-2 py-1 font-mono text-micro text-ink-fg-2">
          {preview}
        </span>
      )}
    </span>
  )
}
