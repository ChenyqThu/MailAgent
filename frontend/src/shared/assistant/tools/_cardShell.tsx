// chat-panel P4 Phase 04a — shared chrome + approval state for the rich A2UI tool cards.
//
// Every rich card (DraftReplyCard / NotionSyncCard / ApprovalActionCard) shares the same
// visual frame (title + status + body) and the same HITL wiring (approve / reject
// via assistant-ui's native respondToApproval; edit-tier additionally POSTs the edit to the
// gateway resolve side-channel first). This module owns those shared pieces so each card is
// just "frame + its own body". MailAgent tokens only → reskins across theme × accent for free.
//
// 08-05 beUI tool-approval 收编（呈现层 A2–A5，判定链一个字节不动）：
//   A2 `CardParams` —— 参数区统一成 label/value 两列 `<dl>` grid（原来各卡自排 flex 行）。
//   A3 状态补 `approving`（决策在途）——见 PHASE_STATUS 注释里的 7 态对照。
//   A4 `CardDetails` —— pending→非 pending 时自动收起评审详情（决策后不再占版面）。
//   A5 `ApprovalActions` 操作条 `AnimatePresence` 退场 + 按钮 `whileTap`。
// 🔴 A1「Always allow」按钮**有意不做** —— 它会改写 policy_rules（把工具挪出恒 HITL），属审批
//    判定面，归 P1 的审批三档包；本轮只碰呈现层。

import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState
} from 'react'
import { useAui } from '@assistant-ui/react'
import { Loader2, RotateCcw } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useTranslation } from 'react-i18next'

import { FailureInline } from '@shared/components/feedback/FailureInline'
import { Button } from '@shared/components/ui/button'
import { Checkbox } from '@shared/components/ui/checkbox'
import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { StatusText, type StatusTextTone } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { cn } from '@shared/lib/cn'
import { focusTextInput } from '@shared/lib/focusTextInput'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { SPRING_PRESS } from '@shared/lib/motion-tokens'
// 纯逻辑面拆去 _cardShell.lib.ts（08-02 review F9），组件侧按需引回。
import {
  APPROVAL_REASON_MAX_CHARS,
  approvalActionsMotion,
  CARD_BUTTON,
  CARD_FOCUS,
  describeToolError,
  normalizeApprovalReason,
  type CardPhase
} from './_cardShell.lib'
import { useApprovalCard, useApproveGuard } from './approvalKeyboard'
import { useApprovalPaletteCommands } from './useApprovalPaletteCommands'

/** The status phase = the derived CardPhase, plus `approving` — a UI-only state that exists while a
 *  decision is in flight (the approve/reject handler's promise has not settled: an edit-tier
 *  resolve POST, PendingApprovalPanel's server-side /decide resume). It is NOT a CardPhase because
 *  nothing in the tool part carries it; ApprovalActions reports it up through CardShellContext.
 *
 *  🔴 对照 beUI 的 7 态（同名≠同义，别照抄）：
 *    pending→pending · approving→approving(本轮补) · approved/running→authorized（**有意合并**）·
 *    denied→rejected · complete→done · error→error。
 *    `expired`（审批 TTL 过期 / 被取消）是我们**多**出来的一态，beUI 没有对应物。
 *
 *  🔴 为什么 approved 与 running 合并（别被 `status` 骗了去拆它）：tool part 上确实还有 `status`，
 *    且它的值在这个窗口里**会变**（requires-action → running），乍看能把两者分开。不能用 ——
 *    assistant-ui 的 `toMessagePartStatus` 对**尚无 result** 的 tool part 直接返回**整条 message 的**
 *    status（core/runtime/api/message-runtime.js），所以 `running` 的含义是「这轮助手回复还在流式
 *    输出」，不是「这个工具正在执行」。拿它当 per-tool 执行态是范畴错误：同一条消息里所有未完成的
 *    工具都会同时读成 running，而 detached run 下流断开时正在服务端执行的工具反而读不到 running。
 *    真正的 per-tool 执行信号只有 `result`/`isError`（→ done/error）与 `timing`（startedAt 在**参数
 *    流式**阶段就已置位，早于审批，同样区分不了）。故合并，而不是拆出一个恒不可信的态。 */
type CardStatusPhase = CardPhase | 'approving'

/** 标题右边的状态。平常的状态都是中性色，只有失败和结果不确定才上色。 */
export interface CardStatus {
  labelKey: string
  tone?: StatusTextTone
}

const PHASE_STATUS: Record<CardStatusPhase, CardStatus> = {
  pending: { labelKey: 'chat.approvalShell.phase.pending' },
  approving: { labelKey: 'chat.approvalShell.phase.approving' },
  authorized: { labelKey: 'chat.approvalShell.phase.authorized' },
  done: { labelKey: 'chat.approvalShell.phase.done' },
  rejected: { labelKey: 'chat.approvalShell.phase.rejected' },
  expired: { labelKey: 'chat.approvalShell.phase.expired' },
  error: { labelKey: 'chat.approvalShell.phase.error', tone: 'fail' }
}

/** What CardFrame publishes to the shell pieces nested in its body. Absent (a piece rendered
 *  outside a CardFrame — PendingApprovalPanel uses ApprovalActions standalone) → the pieces behave
 *  as if pending, i.e. exactly as before this context existed. */
interface CardShellCtx {
  phase: CardPhase
  /** ApprovalActions reports its in-flight decision so the frame can swap the status to `approving`. */
  setDeciding: (deciding: boolean) => void
}
const CardShellContext = createContext<CardShellCtx | null>(null)

/** 卡片第一行：标题在左，状态在右。 */
export function CardHead({
  title,
  status,
  leading,
  titleId
}: {
  title: string
  status?: React.ReactNode
  leading?: React.ReactNode
  titleId?: string
}): React.JSX.Element {
  return (
    <div className="mb-2 flex items-center gap-2">
      {leading}
      <span id={titleId} className="min-w-0 flex-1 truncate text-aux font-semibold text-ink-fg">
        {title}
      </span>
      {status}
    </div>
  )
}

/** The shared card frame: title, status and the card-specific body on one flat surface. Used by all
 *  rich cards so they read as one family. */
export function CardFrame({
  leading,
  title,
  phase,
  status: statusOverride,
  children
}: {
  /** 标题前面的头像。工具卡不放图标，标题已经说清是什么。 */
  leading?: React.ReactNode
  title: string
  phase: CardPhase
  /** 卡片自己更清楚结果时（例如 AI 代发进了发送队列）用它替换阶段状态。 */
  status?: CardStatus
  children: React.ReactNode
}): React.JSX.Element {
  const { t } = useTranslation()
  // A3 — `deciding` only ever refines the PENDING status; every other phase reads straight through,
  // so a latched value can never leak into a terminal state (no reset effect needed).
  const [deciding, setDeciding] = useState(false)
  const status =
    statusOverride ?? PHASE_STATUS[phase === 'pending' && deciding ? 'approving' : phase]
  const ctx = useMemo<CardShellCtx>(() => ({ phase, setDeciding }), [phase])
  const titleId = useId()
  const { cardProps, statusRef } = useApprovalCard(
    phase === 'pending' ? 'card' : null,
    t('chat.approvalShell.announce')
  )
  useApprovalPaletteCommands(cardProps.ref, title, phase === 'pending' && !deciding)
  return (
    <CardShellContext.Provider value={ctx}>
      <Surface
        {...cardProps}
        aria-labelledby={phase === 'pending' ? titleId : undefined}
        className={cn('my-2 min-w-0', CARD_FOCUS)}
      >
        <span ref={statusRef} role="status" className="sr-only" />
        <CardHead
          title={title}
          titleId={titleId}
          leading={leading}
          status={
            <StatusText tone={status.tone} className="shrink-0">
              {t(status.labelKey)}
            </StatusText>
          }
        />
        {children}
      </Surface>
    </CardShellContext.Provider>
  )
}

/** A2 — one reviewable parameter: a label cell + a value cell. */
export interface CardParam {
  id: string
  label: React.ReactNode
  value: React.ReactNode
  /** Machine-ish value (id / path / tool name) → mono + break-all. */
  mono?: boolean
  /** The value the review hinges on (the proposed change) → medium weight. */
  accent?: boolean
}

/** A2 (beUI tool-approval) — the shared parameter table: a two-column `<dl>` grid so every card's
 *  参数区 lines up the same way instead of each card hand-rolling a flex row. Semantics matter as
 *  much as the alignment: `<dt>`/`<dd>` tell a screen reader which value belongs to which label,
 *  which the old anonymous `<span>` pairs did not. Empty list → renders nothing.
 *
 *  🔴 The grid lives on the `<dl>` and every `<dt>`/`<dd>` is a DIRECT child of it (hence the
 *  `Fragment` — a per-row wrapper `<div>` would make each row its OWN grid). That is the invariant
 *  CalendarApprovalCard's 原时间/新时间 rows depend on: two rows of ONE grid share a column, so the
 *  two timestamps start at the same x and the card reads as a literal before→after diff. The flex
 *  version this replaced let each label size itself and the timestamps landed 19px apart.
 *
 *  🔴 First track's max is `auto`, NOT a fixed width. It used to be `minmax(0,5.5rem)` (88px) with a
 *  `truncate` on the `<dt>`, which left ~7px of slack under the longest en-US label ("Current
 *  time" ≈ 81px): a different font, a bumped system text size or one longer label would have
 *  silently clipped a SAFETY label to "Current tim…" on a calendar-reschedule approval. An `auto`
 *  track is sized by its widest label and can never clip; the value column keeps `minmax(0,1fr)`
 *  so a long value still wraps instead of overflowing. */
export function CardParams({
  items,
  className
}: {
  items: CardParam[]
  className?: string
}): React.JSX.Element | null {
  if (items.length === 0) return null
  return (
    <dl
      className={cn(
        'grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 text-aux',
        className
      )}
    >
      {items.map((p) => (
        <Fragment key={p.id}>
          <dt className="min-w-[4.5rem] text-ink-fg-2">{p.label}</dt>
          <dd
            className={cn(
              'min-w-0 break-words text-ink-fg',
              p.mono === true && 'break-all font-mono',
              p.accent === true && 'font-medium'
            )}
          >
            {p.value}
          </dd>
        </Fragment>
      ))}
    </dl>
  )
}

/** 一组能直接改的单行字段：字段名和输入框分两列，各行左右对齐。 */
export function CardFields({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="grid grid-cols-[minmax(3rem,auto)_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5">
      {children}
    </div>
  )
}

export function CardTextField({
  label,
  value,
  onChange,
  placeholder
}: {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
}): React.JSX.Element {
  const id = useId()
  return (
    <>
      <label htmlFor={id} className="text-aux text-ink-fg-2">
        {label}
      </label>
      <Input
        id={id}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="border-transparent !bg-ink-1 px-2.5"
      />
    </>
  )
}

export function CardTextArea({
  className,
  ...props
}: React.TextareaHTMLAttributes<HTMLTextAreaElement>): React.JSX.Element {
  return (
    <textarea
      className={cn(
        'scrollbar-thin block w-full resize-y rounded-[var(--r-ctl)] bg-ink-1 px-2.5 py-2',
        'text-aux leading-relaxed text-ink-fg placeholder:text-ink-fg-3',
        CARD_FOCUS,
        className
      )}
      {...props}
    />
  )
}

/** 只读的长内容：正文、源码、文档全文。直接排在卡片上，太长就在里面滚动。 */
export function CardText({
  mono = false,
  className,
  children
}: {
  mono?: boolean
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'scrollbar-thin max-h-56 overflow-auto whitespace-pre-wrap text-aux leading-relaxed text-ink-fg-1',
        mono ? 'break-all font-mono' : 'break-words',
        className
      )}
    >
      {children}
    </div>
  )
}

/** 批准时一并生效的勾选项（以后不再询问、本任务内都允许）。 */
export function CardCheck({
  checked,
  onChange,
  label,
  hint
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  label: React.ReactNode
  hint?: React.ReactNode
}): React.JSX.Element {
  return (
    <label className="mt-2 flex cursor-pointer items-start gap-2 text-aux text-ink-fg-1">
      <Checkbox checked={checked} onCheckedChange={onChange} className="mt-0.5" />
      <span className="min-w-0">
        {label}
        {hint != null && <span className="block text-ink-fg-3">{hint}</span>}
      </span>
    </label>
  )
}

/** A4 (beUI tool-approval) — the collapsible review detail.
 *
 *  🔴 Starts OPEN, unlike beUI's `defaultOpen: false`: while a card is pending, what the user is
 *  about to approve MUST be on screen without a click. The collapse only fires on the
 *  pending → 非 pending transition (the decision has landed → fold the bulk away so a long thread
 *  isn't wallpapered with settled payloads); the user can re-expand at any time. A card mounted
 *  straight into a terminal phase (reloaded history) never saw the transition and stays open.
 *
 *  Consequence for the caller: this must be rendered OUTSIDE the phase branches, otherwise the
 *  host unmounts it at the decision and there is nothing left to collapse. */
export function CardDetails({
  children,
  label
}: {
  children: React.ReactNode
  label?: string
}): React.JSX.Element {
  const { t } = useTranslation()
  const phase = useContext(CardShellContext)?.phase ?? 'pending'
  const detailsId = useId()
  const [open, setOpen] = useState(true)
  const prevPhase = useRef(phase)
  useEffect(() => {
    if (prevPhase.current === 'pending' && phase !== 'pending') setOpen(false)
    prevPhase.current = phase
  }, [phase])
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => setOpen(!open)}
        className="mt-1.5 inline-flex items-center gap-1.5 rounded-[var(--r-tag)] text-aux text-ink-fg-2 transition-colors duration-fast hover:text-ink-fg"
      >
        <CollapseChevron expanded={open} />
        {label ?? t('chat.approvalShell.details')}
      </button>
      <CollapsibleRegion expanded={open} id={detailsId} unmountOnExit>
        {children}
      </CollapsibleRegion>
    </>
  )
}

// leading-none：text-aux 的 20px 行高在 28px 按钮里因 CJK half-leading 视觉偏高，
// 去掉行高让 flex 居中的是字形本身（两个按钮一致）。
const ACTION_BUTTON = cn(
  'inline-flex h-7 items-center justify-center gap-1.5 rounded-[var(--r-ctl)] px-3 text-aux font-medium leading-none',
  'disabled:opacity-40',
  CARD_FOCUS
)

/** 按钮上的键位。读屏从 aria-keyshortcuts 知道，这里只给人看。 */
function KeyMark({
  shortcut
}: {
  shortcut: 'approvalApprove' | 'approvalReject'
}): React.JSX.Element {
  return (
    <span aria-hidden className="font-normal opacity-60">
      {shortcutDisplay(shortcut)}
    </span>
  )
}

/** The approve / reject action row shown while a card is pending. `onApprove` may be async
 *  (edit-tier first POSTs the edit); a thrown error is surfaced inline and the approval is NOT
 *  sent. P2-1 (codex r1) — `onReject` may be async too (server-side /decide): BOTH buttons route
 *  through the SAME busy/error state machine, so a rejected reject-Promise surfaces inline instead
 *  of becoming an unhandled rejection while the card silently stays live. `approveLabel` defaults
 *  to the localized approve label (chat.approvalShell.approve).
 *
 *  A5 — the row lives in an `AnimatePresence` and hides itself once the frame's phase leaves
 *  `pending`, so the decision fades the buttons out instead of blinking them away. 🔴 That only
 *  happens for hosts that render this component OUTSIDE their phase branches (McpApprovalCard /
 *  SimpleApprovalCard): a host that keeps it inside `phase === 'pending' ? …` unmounts the
 *  presence root together with the row, which is the pre-A5 behaviour, byte-for-byte. Rendered
 *  without a CardFrame (PendingApprovalPanel) the phase reads `pending` → always visible, also
 *  unchanged. */
export function ApprovalActions({
  onApprove,
  onReject,
  approveLabel,
  disabled,
  rejectReason = false,
  extra
}: {
  onApprove: () => void | Promise<void>
  /** L4 批次2 — receives the user's optional free-text reason when the host opted into
   *  `rejectReason`; called with `undefined` otherwise (and always, for hosts that did not). */
  onReject: (reason?: string) => void | Promise<void>
  approveLabel?: string
  disabled?: boolean
  /** L4 批次2 —「不批但给文字指导」affordance: the deny button first opens an optional reason box
   *  and only decides on the confirm.
   *
   *  🔴 OPT-IN, default off, and it must stay that way until a host actually FORWARDS the reason.
   *  Every chat rich card passes `onReject={() => respondToApproval({approved:false})}` — an arrow
   *  that drops the argument — so switching this on there would collect a reason the model never
   *  sees. The reason only becomes real once a host either forwards it to `respondToApproval`
   *  (通道 A) or posts it to /api/ai/approval/decide (通道 B, PendingApprovalPanel). */
  rejectReason?: boolean
  /** 排在「拒绝」后面的其他按钮，例如「编辑参数」。 */
  extra?: React.ReactNode
}): React.JSX.Element {
  const { t } = useTranslation()
  const reduce = useReducedMotion()
  const shell = useContext(CardShellContext)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ cause: unknown } | null>(null)
  // Two-step deny (rejectReason hosts only): the first click opens the box, the confirm decides.
  const [reasonOpen, setReasonOpen] = useState(false)
  const [reasonText, setReasonText] = useState('')
  // useId, not a literal: 例外面 renders several of these on one page (one per pending run).
  const reasonId = useId()
  const anim = approvalActionsMotion(reduce)
  // Shared async action machine: busy disables the pair while either action is in flight; a throw
  // renders inline and re-enables. On success busy stays latched — the card transitions/unmounts.
  const runAction = async (action: () => void | Promise<void>): Promise<void> => {
    setBusy(true)
    shell?.setDeciding(true)
    setError(null)
    try {
      await action()
    } catch (e) {
      setError({ cause: e })
      setBusy(false)
      shell?.setDeciding(false)
    }
  }
  const visible = (shell?.phase ?? 'pending') === 'pending'
  const { guardProps, isDeliberateClick } = useApproveGuard(visible)
  return (
    <AnimatePresence initial={false}>
      {visible ? (
        <motion.div
          key="approval-actions"
          className="mt-3"
          initial={false}
          animate={{ opacity: 1 }}
          exit={anim.exit}
          transition={anim.transition}
        >
          {error && (
            <FailureInline
              title={t('chat.approvalShell.actionFailed')}
              error={error.cause}
              className="mb-2 text-aux"
            />
          )}
          <CollapsibleRegion
            expanded={Boolean(rejectReason && reasonOpen)}
            unmountOnExit
            // 折叠区会裁掉超出的部分，给输入框的焦点环留出位置。
            className="-mx-0.5"
            bodyClassName="mb-2 px-0.5 pb-0.5"
          >
            <label className="mb-1 block text-aux text-ink-fg-2" htmlFor={reasonId}>
              {t('chat.approvalShell.rejectReasonLabel')}
            </label>
            <CardTextArea
              id={reasonId}
              rows={2}
              autoFocus
              value={reasonText}
              maxLength={APPROVAL_REASON_MAX_CHARS}
              onChange={(e) => setReasonText(e.target.value)}
              placeholder={t('chat.approvalShell.rejectReasonPlaceholder')}
            />
          </CollapsibleRegion>
          <div className="flex flex-wrap items-center gap-2">
            <HoverTip portal text={t('chat.approvalShell.approveTip')} shortcut="approvalApprove">
              <motion.button
                type="button"
                data-approval-approve
                {...guardProps}
                onClick={(event) => {
                  if (isDeliberateClick(event)) void runAction(onApprove)
                }}
                disabled={busy || disabled}
                whileTap={anim.whileTap}
                transition={SPRING_PRESS}
                className={cn(
                  ACTION_BUTTON,
                  'bg-[rgb(var(--c-accent))] text-[rgb(var(--c-accent-fg))]',
                  'transition-opacity duration-fast hover:opacity-90'
                )}
              >
                {busy && <Loader2 size={12} strokeWidth={2.5} className="animate-spin" />}
                {approveLabel ?? t('chat.approvalShell.approve')}
                <KeyMark shortcut="approvalApprove" />
              </motion.button>
            </HoverTip>
            {/* 🔴 The i18n KEY is still `cancel` (renaming it would touch every locale for no
                behaviour); the LABEL is 「拒绝 / Deny」. 0805 收尾③ — this button posts
                `approved: false`, which is an ACTIVE refusal, and the wire condition it produces
                (`approval.approved === false`) already reads「已拒绝 / Denied」on the trace card.
                「取消 / Cancelled」is upstream's word for the OTHER terminal state
                (`resolution ∈ {cancelled, expired}` = nobody ever decided), so spending it here
                left the same event named two different things on two surfaces. */}
            <HoverTip portal text={t('chat.approvalShell.rejectTip')} shortcut="approvalReject">
              <motion.button
                type="button"
                onClick={() => {
                  // rejectReason hosts: the FIRST click only opens the box — the decision is the
                  // confirm click below it, so a mis-click can't deny without a second, deliberate one.
                  if (rejectReason && !reasonOpen) {
                    setReasonOpen(true)
                    return
                  }
                  void runAction(() =>
                    onReject(rejectReason ? normalizeApprovalReason(reasonText) : undefined)
                  )
                }}
                disabled={busy || disabled}
                data-approval-reject
                whileTap={anim.whileTap}
                transition={SPRING_PRESS}
                className={cn(
                  ACTION_BUTTON,
                  CARD_BUTTON,
                  'text-ink-fg transition-colors duration-fast'
                )}
              >
                {rejectReason && reasonOpen
                  ? t('chat.approvalShell.rejectConfirm')
                  : t('chat.approvalShell.reject')}
                <KeyMark shortcut="approvalReject" />
              </motion.button>
            </HoverTip>
            {rejectReason && reasonOpen ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setReasonOpen(false)
                  setReasonText('')
                }}
                disabled={busy}
              >
                {t('chat.approvalShell.rejectBack')}
              </Button>
            ) : (
              extra
            )}
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}

/** 审批卡执行失败：原因、「复制详情」，加一个「让 AI 重试」。重试只把一句话填进输入框，
 *  由用户看过再发 —— 失败的写操作不该被一键原样重放。 */
export function ToolRunFailure({
  title,
  action,
  result
}: {
  title: string
  /** 失败的是哪一步（卡片标题），写进填给 AI 的那句话。 */
  action: string
  result: unknown
}): React.JSX.Element {
  const { t } = useTranslation()
  const aui = useAui()
  const described = describeToolError(result, t)
  const onRetry = (event: React.MouseEvent<HTMLButtonElement>): void => {
    const prompt =
      described !== null
        ? t('chat.toolError.retryPrompt', { action, reason: described.message })
        : t('chat.toolError.retryPromptNoReason', { action })
    const composer = aui.thread.composer()
    const current = composer.getState().text
    composer.setText(current.trim() === '' ? prompt : `${current.trimEnd()}\n\n${prompt}`)
    focusTextInput(
      event.currentTarget
        .closest('[data-chat-thread]')
        ?.querySelector<HTMLElement>('[contenteditable="true"], textarea')
    )
  }
  return (
    <FailureInline
      title={title}
      described={described ?? { kind: 'generic', message: t('errors.generic'), details: '' }}
      className="text-aux"
      action={
        <Button variant="ghost" size="sm" onClick={onRetry}>
          <RotateCcw strokeWidth={2} />
          {t('chat.toolError.askRetry')}
        </Button>
      }
    />
  )
}

/** The line shown in place of the action row once a call was rejected / expired. */
export function TerminalBanner({
  phase,
  reason
}: {
  phase: CardPhase
  /** 用户拒绝时填的理由。 */
  reason?: string
}): React.JSX.Element | null {
  const { t } = useTranslation()
  if (phase !== 'rejected' && phase !== 'expired') return null
  return (
    <div className="mt-2 space-y-0.5 text-aux text-ink-fg-2">
      <p>
        {t(
          phase === 'rejected'
            ? 'chat.approvalShell.rejectedBanner'
            : 'chat.approvalShell.expiredBanner'
        )}
      </p>
      {phase === 'rejected' && reason ? (
        <p className="whitespace-pre-wrap break-words text-ink-fg-1">
          {t('chat.approvalShell.rejectedReason', { reason })}
        </p>
      ) : null}
    </div>
  )
}
