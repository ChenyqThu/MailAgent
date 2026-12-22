// 48px detail toolbar — Sprint 13 adaptive density:
//
//   wide   (container >= 980px) — primary + secondary labels rendered inline
//   medium (container >= 740px) — only the primary CTA label, others icon-only
//   narrow (container <  740px) — all icon-only (mockup baseline)
//
// HoverTip (DESIGN.md §9.5) wraps every icon-only button so hover always
// reveals the verb, regardless of locale or density. When a label is
// already visible inline, the HoverTip is skipped to avoid double cues.
//
// Backend wiring status:
//   - Draft Reply / Translate / Resync / AI Re-run — real CLI/IPC paths
//   - Mark Read / Mark Flag / Mark Done — parent EmailDetail writes through
//     useEmailFlagMutation; this toolbar only emits the callbacks.
//   - Mark Important — no write path. Backend writes the bit from RFC
//     headers (Importance / X-Priority / X-MSMail-Priority). We render a
//     passive ❗ indicator when isImportant=true; clicking is not a thing.
//   - Archive — needs a mail source that can move mail. With Mail.app the
//     button stays in the layout, disabled, and HoverTip says why
//     (i18n key toolbar.archiveBlocked).

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@shared/lib/cn'
import type { ShortcutId } from '@shared/keymap'
import {
  ArchiveIcon,
  ArrowLeftIcon,
  BoxIcon,
  BriefcaseBusinessIcon,
  CalendarDaysIcon,
  CheckCheckIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleAlert,
  CircleCheckIcon,
  CornerUpLeftIcon,
  ExternalLinkIcon,
  FlagIcon,
  FolderInputIcon,
  LanguagesIcon,
  LoaderCircleIcon,
  PinIcon,
  RefreshCcwIcon,
  RocketIcon,
  SparklesIcon
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { FLAG_NEXT_LABEL_KEY, type FlagState } from '@shared/hooks/useEmailFlagMutation'
import type { ComposeMode } from '@shared/api/types'

import { MoveToMenu } from './MoveToMenu'
import { ResyncConfirmDialog } from './ResyncConfirmDialog'

// 🔴 本文件里所有向下溢出 header 的浮层都必须 portal 到 body、并把 HoverTip 切到 portal
// 模式：header 为了窄宽下不横向溢出挂了 `overflow-x-auto`（见根组件 className 注释），按
// CSS Overflow 3「一轴 auto 则另一轴的 visible 计算成 auto」，它同时也是**纵向**裁剪容器，
// 任何 `absolute` 子浮层都只剩几像素露在 44px 高的框内 = 用户眼里"点了没反应"（0812 dogfood）。

const FLAG_LABEL_KEY: Readonly<Record<FlagState, string>> = {
  none: 'toolbar.toggleFlag',
  flagged: 'toolbar.flagged',
  done: 'toolbar.done'
}

/** idle：还没有译文。original：有译文，正在看原文。translatedUnsaved：译文在显示，但没写进缓存，
 *  重新打开要再翻一次。error：没翻出来，也没有旧译文可看。 */
export type TranslateStatus =
  | 'idle'
  | 'loading'
  | 'translated'
  | 'translatedUnsaved'
  | 'original'
  | 'error'

type Density = 'wide' | 'medium' | 'narrow'

interface TranslateProps {
  /** 'en' → show EN→中 pip; 'zh' → hide pip. The pip doubles as a direction
   *  signal so it stays even when the text label is showing. */
  langIsEn: boolean
  status: TranslateStatus
  onToggle: () => void
  /** 有译文时才传，「更多」里多一项「重新翻译」。 */
  onRetranslate?: () => void
}

export interface WriteActionState {
  /** Disable + show spinner while the IPC round-trip is in flight. */
  pending: boolean
}

interface ToolbarProps {
  translate?: TranslateProps

  // Sprint 5 §2.2 — write action callbacks.
  onCreateDraft?: () => void
  draftState?: WriteActionState

  /** Compose — open the reply / reply-all / forward composer. When supplied,
   *  the primary CTA becomes a split button (label opens reply; the chevron
   *  opens a menu with all three modes). Falls back to `onCreateDraft` (the
   *  legacy AppleScript reply-all path) when this is not provided. */
  onOpenCompose?: (mode: ComposeMode) => void
  /** 这封邮件存过、还没发出的回复草稿是哪几种方式；对应的回复按钮上加标记。 */
  savedDraftModes?: ReadonlyArray<ComposeMode>

  onResync?: (opts: { dryRun: boolean }) => void
  resyncState?: WriteActionState

  onLlmRun?: () => void
  llmRunState?: WriteActionState

  /** G-25 (Q2=c) —— 工具栏收敛为一个「事项」按钮 → 捕获浮层（MatterLinkPopover：AI 调研创建 /
   *  快速新建 / 加入已有候选 / 跟进 Agent 次级入口 / 已归属态）。浮层由 EmailDetail 拥有并经
   *  `popover` 槽下发（portal 到 body，锚在 `anchorRef` 这只包裹容器上 —— 工具栏 header 是
   *  `overflow-x-auto` 裁剪容器，弹层留在子树里会被整块裁掉）。
   *  `count`/`state` 仍在：徽标把「这封邮件已挂在 N 件事上」当场摆出来，正是查重的第一手信号。 */
  matter?: {
    count: number
    state: 'unlinked' | 'single' | 'multiple'
    open: boolean
    onToggle(): void
    anchorRef: React.RefObject<HTMLDivElement | null>
    popover?: React.ReactNode
  }

  onToggleRead?: () => void
  isRead?: boolean

  onToggleFlag?: () => void
  /** 旗标三态，按钮点一下走到下一步（与行内旗标、S 键相同）。 */
  flagState?: FlagState

  /** 置顶/取消置顶 (本地 is_pinned flag, 不走 davmail/Notion, 秒回显). #3 —
   *  复用 usePinned/useTogglePin 系统, 与 EmailRow 行内 pin 一致。 */
  onTogglePin?: () => void
  isPinned?: boolean
  pinState?: WriteActionState

  /** 归档 = 把邮件移出收件箱（移到存档文件夹）。邮件源是 Mail.app 时做不到，EmailDetail
   *  不传，按钮禁用并说明原因。 */
  onArchive?: () => void

  /** 标记完成：处理状态改为「已完成」并摘旗，邮件留在原来的文件夹。 */
  onMarkDone?: () => void

  /** Sprint 13 — passive read-out from `email_metadata.is_important`
   *  (RFC header bit, see reader._parse_importance). No write path. */
  isImportant?: boolean

  notionUrl?: string | null

  /** task 08-27 P5 —— 「在新窗口打开」这封邮件（Electron 轻窗）。远程 web 没有第二窗口，
   *  EmailDetail 不传 → 按钮不渲染（不是禁用占位：那会让 web 上多一个永远点不动的钮）。 */
  onOpenDetached?: () => void

  /** 「为这封邮件新建日程」。没有日历界面（Windows）时不传，菜单里就没有这一项。 */
  onCreateEvent?: () => void

  /** 「移到…」：「更多」里的一项，选了以后在「更多」按钮下弹出文件夹菜单（⌘K 也经这里打开）。
   *  邮件源不能移动邮件时不传。 */
  moveTo?: {
    open: boolean
    setOpen: (open: boolean) => void
    internalId: number
    onMove: (imapName: string, label: string) => void
  }

  onPrev?: () => void
  onNext?: () => void
  /** 外层自己有上一封 / 下一封时传 true，这里不再放一对。 */
  hideStepper?: boolean

  /** <lg 详情覆盖列表时的"返回列表"入口（清 activeId）。仅窄屏 EmailDetail
   *  传入；按钮自身 lg:hidden，≥lg 不渲染 → 桌面零回归。 */
  onBack?: () => void
}

// ─── Density observer ───────────────────────────────────────────────────

function useContainerDensity<T extends HTMLElement>(ref: React.RefObject<T | null>): Density {
  // Default 1280 covers the desktop ship target. The very first render
  // resolves to `wide` (most labels visible) — the effect below kicks in
  // immediately after mount and re-renders with the real width, so worst
  // case the user sees one paint with optimistic label visibility before
  // the layout settles. Better than reading ref.current during render
  // (React 19 lint rule + happy-dom Render Phase guard).
  const [width, setWidth] = useState<number>(1280)
  useEffect(() => {
    const node = ref.current
    if (!node) return
    setWidth(node.getBoundingClientRect().width)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        setWidth(e.contentRect.width)
      }
    })
    ro.observe(node)
    return (): void => ro.disconnect()
  }, [ref])
  if (width >= 980) return 'wide'
  if (width >= 740) return 'medium'
  return 'narrow'
}

// ─── Adaptive button primitives ─────────────────────────────────────────

function Spinner(): React.ReactElement {
  return <LoaderCircleIcon size={16} active={false} className="animate-spin" />
}

/** 点不了的按钮用 aria-disabled 而不是 disabled：仍能用键盘聚焦，好读到提示里的原因。 */
const TOOLBAR_BUTTON = cn(
  'h-8 shrink-0 px-2 [&_svg]:size-4',
  'aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
  'aria-disabled:hover:bg-transparent aria-disabled:hover:text-ink-fg-1'
)

function Divider(): React.ReactElement {
  return <div className="mx-1 h-4 w-px shrink-0 bg-[var(--hairline-strong)]" aria-hidden />
}

interface GhostBtnProps {
  icon: React.ReactNode
  label: string
  /** When true, label renders inline next to the icon; HoverTip is skipped.
   *  When false, button is icon-only and HoverTip surfaces the label on hover. */
  showLabel: boolean
  /** Override the HoverTip text; defaults to `label`. Use for the next action
   *  or — when `disabled` — an explanation of the gap. 键位不写在这里，用 `shortcut`。 */
  hoverHint?: string
  /** 这个动作的快捷键。提示里跟在说明后面；按钮显示着文字时，提示里只有键位。动作做不了时不显示。 */
  shortcut?: ShortcutId
  /** 文字写的是状态、提示写的是下一步动作时传 true：文字显示着也给提示。 */
  alwaysHint?: boolean
  /** 读屏标签；默认同 `label`。 */
  ariaLabel?: string
  active?: boolean
  pending?: boolean
  disabled?: boolean
  /** Set for toggle semantics (Read / Flag). aria-pressed mirrors `active`. */
  pressed?: boolean
  /** 该按钮挂着一个弹层，且此刻是展开的。用**背景**表达（`active` 用的是前景色），
   *  于是"已关联 + 弹层开着"两种态可以同时看见、互不吞没（0812 dogfood：点了零反馈）。 */
  expanded?: boolean
  onClick?: () => void
}

function GhostBtn({
  icon,
  label,
  showLabel,
  hoverHint,
  shortcut,
  alwaysHint,
  ariaLabel = label,
  active,
  pending,
  disabled,
  pressed,
  expanded,
  onClick
}: GhostBtnProps): React.ReactElement {
  const isDisabled = disabled === true || pending === true || !onClick
  const btn = (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={isDisabled ? undefined : onClick}
      aria-disabled={isDisabled ? true : undefined}
      aria-label={ariaLabel}
      aria-pressed={pressed === true ? true : pressed === false ? false : undefined}
      aria-expanded={expanded === undefined ? undefined : expanded}
      data-disabled={isDisabled ? '' : undefined}
      className={cn(
        TOOLBAR_BUTTON,
        // 弹层展开 = 按下态背景（与 hover 同一档，松手不掉）。
        expanded === true && 'bg-ink-3',
        active && 'text-coral hover:text-coral aria-disabled:hover:text-coral'
      )}
    >
      {pending ? <Spinner /> : icon}
      {showLabel && <span>{label}</span>}
    </Button>
  )
  // When label is hidden OR action is disabled (so user can see why), wrap
  // with HoverTip. When label is visible AND action is live, the label
  // itself is the cue — the tooltip only adds the key.
  if (showLabel && !isDisabled && !alwaysHint) {
    if (shortcut === undefined) return btn
    return (
      <HoverTip shortcut={shortcut} side="bottom" portal>
        {btn}
      </HoverTip>
    )
  }
  return (
    <HoverTip
      text={hoverHint ?? label}
      shortcut={isDisabled ? undefined : shortcut}
      side="bottom"
      portal
    >
      {btn}
    </HoverTip>
  )
}

interface PrimaryBtnProps {
  icon: React.ReactNode
  label: string
  showLabel: boolean
  hoverHint?: string
  shortcut?: ShortcutId
  pending?: boolean
  disabled?: boolean
  onClick?: () => void
}

function PrimaryBtn({
  icon,
  label,
  showLabel,
  hoverHint,
  shortcut,
  pending,
  disabled,
  onClick
}: PrimaryBtnProps): React.ReactElement {
  const isDisabled = disabled === true || pending === true || !onClick
  const btn = (
    <Button
      type="button"
      variant="default"
      size={showLabel ? 'default' : 'icon'}
      onClick={onClick}
      disabled={isDisabled}
      aria-label={label}
      className="shrink-0"
    >
      {pending ? <Spinner /> : icon}
      {showLabel && <span>{label}</span>}
    </Button>
  )
  if (showLabel) {
    if (shortcut === undefined || isDisabled) return btn
    return (
      <HoverTip shortcut={shortcut} side="bottom" portal>
        {btn}
      </HoverTip>
    )
  }
  return (
    <HoverTip
      text={hoverHint ?? label}
      shortcut={isDisabled ? undefined : shortcut}
      side="bottom"
      portal
    >
      {btn}
    </HoverTip>
  )
}

// ─── Compose split button — primary CTA + reply/reply-all/forward menu ──────

interface ComposeSplitProps {
  onOpenCompose: (mode: ComposeMode) => void
  showLabel: boolean
  pending?: boolean
  savedDraftModes?: ReadonlyArray<ComposeMode>
}

/** 「有一封没发的草稿」的小圆点。 */
function SavedDraftDot({ className }: { className?: string }): React.ReactElement {
  return (
    <span aria-hidden className={cn('absolute size-1.5 rounded-full bg-accent-fg', className)} />
  )
}

function ComposeSplitButton({
  onOpenCompose,
  showLabel,
  pending,
  savedDraftModes = []
}: ComposeSplitProps): React.ReactElement {
  const { t } = useTranslation()
  const [menuOpen, setMenuOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const label = t('toolbar.reply')
  const savedHint = t('toolbar.savedDraftHint')
  const replySaved = savedDraftModes.includes('reply')
  const otherSaved = savedDraftModes.some((mode) => mode !== 'reply')
  const draftHint = (mode: ComposeMode): string | undefined =>
    savedDraftModes.includes(mode) ? t('toolbar.savedDraftShort') : undefined
  const items: PopmenuItem[] = [
    {
      kind: 'action',
      id: 'reply',
      label: t('toolbar.reply'),
      shortcutId: 'reply',
      hint: draftHint('reply'),
      onSelect: () => onOpenCompose('reply')
    },
    {
      kind: 'action',
      id: 'reply-all',
      label: t('toolbar.replyAll'),
      shortcutId: 'replyAll',
      hint: draftHint('reply-all'),
      onSelect: () => onOpenCompose('reply-all')
    },
    {
      kind: 'action',
      id: 'forward',
      label: t('toolbar.forward'),
      shortcutId: 'forward',
      hint: draftHint('forward'),
      onSelect: () => onOpenCompose('forward')
    }
  ]

  return (
    <div className="flex shrink-0 items-center">
      {/* Primary action — reply. */}
      <HoverTip
        text={replySaved ? `${label} · ${savedHint}` : label}
        shortcut="reply"
        side="bottom"
        portal
        className="flex"
      >
        <Button
          type="button"
          variant="default"
          size={showLabel ? 'default' : 'icon'}
          onClick={() => onOpenCompose('reply')}
          disabled={pending}
          aria-label={replySaved ? `${label} · ${savedHint}` : label}
          className={cn(
            'relative rounded-r-none focus-visible:z-10 active:scale-100',
            showLabel && 'pr-2.5'
          )}
        >
          {pending ? <Spinner /> : <CornerUpLeftIcon />}
          {showLabel && <span>{label}</span>}
          {replySaved && <SavedDraftDot className="right-1 top-1" />}
        </Button>
      </HoverTip>
      {/* Split chevron — opens the mode menu. */}
      <HoverTip
        text={otherSaved ? `${t('toolbar.composeMenu')} · ${savedHint}` : t('toolbar.composeMenu')}
        side="bottom"
        portal
        className="flex"
      >
        <Button
          type="button"
          ref={triggerRef}
          variant="default"
          size="default"
          onClick={() => setMenuOpen((v) => !v)}
          disabled={pending}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={t('toolbar.composeMenu')}
          className={cn(
            'relative w-6 rounded-l-none px-0 focus-visible:z-10 active:scale-100 [&_svg]:size-3.5',
            "before:absolute before:inset-y-2 before:left-0 before:w-px before:bg-accent-fg/25 before:content-['']"
          )}
        >
          <ChevronDownIcon active={false} />
          {otherSaved && <SavedDraftDot className="right-0.5 top-1" />}
        </Button>
      </HoverTip>
      <Popmenu
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        ariaLabel={t('toolbar.composeMenu')}
        items={items}
        triggerRef={triggerRef}
        align="start"
        width={200}
        portal
      />
    </div>
  )
}

interface IconOnlyBtnProps {
  icon: React.ReactNode
  label: string
  shortcut?: ShortcutId
  /** 点不了时的原因，接在名称后面，提示和读屏都读得到。 */
  blockedReason?: string
  onClick?: () => void
}

function IconOnlyBtn({
  icon,
  label,
  shortcut,
  blockedReason,
  onClick
}: IconOnlyBtnProps): React.ReactElement {
  const isDisabled = !onClick
  const name = isDisabled && blockedReason !== undefined ? `${label} · ${blockedReason}` : label
  const btn = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={onClick}
      aria-disabled={isDisabled ? true : undefined}
      aria-label={name}
      data-disabled={isDisabled ? '' : undefined}
      className={cn(TOOLBAR_BUTTON, 'px-0')}
    >
      {icon}
    </Button>
  )
  return (
    <HoverTip text={name} shortcut={isDisabled ? undefined : shortcut} side="bottom" portal>
      {btn}
    </HoverTip>
  )
}

// ─── Translate — keeps the EN→中 direction pip + density-aware label ────

function TranslateButton({
  langIsEn,
  status,
  onToggle,
  showLabel
}: Omit<TranslateProps, 'onRetranslate'> & { showLabel: boolean }): React.ReactElement {
  const { t } = useTranslation()
  const isError = status === 'error'
  const isLoading = status === 'loading'
  const isTranslated = status === 'translated' || status === 'translatedUnsaved'
  const note = isError
    ? t('translate.failedNote')
    : status === 'translatedUnsaved'
      ? t('translate.unsavedNote')
      : undefined

  const label = isLoading
    ? t('translate.loading')
    : isError
      ? t('translate.failed')
      : isTranslated
        ? t('translate.showOriginal')
        : status === 'original'
          ? t('translate.showTranslation')
          : t('translate.label')

  const btn = (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      // 失败时只报状态：重试只有主题下面那一个。
      onClick={isError ? undefined : onToggle}
      aria-disabled={isError ? true : undefined}
      aria-label={isError ? `${label} · ${note}` : label}
      className={cn(
        TOOLBAR_BUTTON,
        // 只剩图标时看不到「显示原文」，用和标旗、置顶一样的强调色表示正在看译文。
        !showLabel && isTranslated && 'text-coral hover:text-coral',
        isError &&
          'text-fail hover:text-fail aria-disabled:opacity-100 aria-disabled:hover:text-fail'
      )}
    >
      {isLoading ? <Spinner /> : <LanguagesIcon />}
      {langIsEn && !isError && !isLoading && (
        <span className="lang-pip">{t('translate.directionPip')}</span>
      )}
      {showLabel && <span>{label}</span>}
    </Button>
  )
  if (showLabel) {
    return (
      <HoverTip text={note ?? ''} shortcut={isError ? undefined : 'translate'} side="bottom" portal>
        {btn}
      </HoverTip>
    )
  }
  return (
    <HoverTip
      text={note ? `${label} · ${note}` : label}
      shortcut={isError ? undefined : 'translate'}
      side="bottom"
      portal
    >
      {btn}
    </HoverTip>
  )
}

// ─── Root component ──────────────────────────────────────────────────────

function MatterToolbarButton({
  matter,
  wantsLabels
}: {
  matter: NonNullable<ToolbarProps['matter']>
  wantsLabels: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const { anchorRef, state, count, open, onToggle, popover } = matter
  return (
    <div ref={anchorRef} className="relative shrink-0">
      <GhostBtn
        icon={
          <>
            <BriefcaseBusinessIcon />
            {state === 'multiple' && <span className="tabular-nums">{count}</span>}
          </>
        }
        label={t(state === 'unlinked' ? 'toolbar.matters' : 'toolbar.mattersLinked')}
        showLabel={wantsLabels}
        // active/pressed = 「这封邮件已挂在事项上」（设计 create.jsx:302 的 linked 态）。
        active={state !== 'unlinked'}
        pressed={state !== 'unlinked'}
        expanded={open}
        hoverHint={t('toolbar.matterMenuHint')}
        onClick={onToggle}
      />
      {popover}
    </div>
  )
}

export function EmailToolbar({
  translate,
  onCreateDraft,
  onOpenCompose,
  savedDraftModes,
  draftState,
  onResync,
  resyncState,
  onLlmRun,
  llmRunState,
  matter,
  onToggleRead,
  isRead,
  onToggleFlag,
  flagState = 'none',
  onTogglePin,
  isPinned,
  pinState,
  onArchive,
  onMarkDone,
  isImportant,
  notionUrl,
  onOpenDetached,
  onCreateEvent,
  moveTo,
  onPrev,
  onNext,
  hideStepper = false,
  onBack
}: ToolbarProps = {}): React.ReactElement {
  const { t } = useTranslation()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const containerRef = useRef<HTMLElement>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  const density = useContainerDensity(containerRef)
  const wantsLabels = density === 'wide'
  const wantsPrimaryLabel = density !== 'narrow'

  const openNotion = notionUrl
    ? (): void => {
        window.open(notionUrl, '_blank', 'noopener,noreferrer')
      }
    : undefined

  const dispatchResync = (dryRun: boolean): void => {
    setConfirmOpen(false)
    onResync?.({ dryRun })
  }

  const draftLabel = draftState?.pending ? t('toolbar.draftPending') : t('toolbar.draft')
  const resyncLabel = resyncState?.pending ? t('toolbar.resyncPending') : t('toolbar.resync')
  const llmLabel = llmRunState?.pending ? t('toolbar.llmRunPending') : t('toolbar.llmRun')
  const busyLabel = resyncState?.pending ? resyncLabel : llmRunState?.pending ? llmLabel : null
  const readLabel = isRead ? t('toolbar.markUnread') : t('toolbar.markRead')
  // 按钮上写现在的状态，提示写点下去会怎样。
  const flagLabel = t(FLAG_LABEL_KEY[flagState])
  const flagNext = t(FLAG_NEXT_LABEL_KEY[flagState])

  const moreItems: PopmenuItem[] = [
    ...(moveTo
      ? [
          {
            kind: 'action' as const,
            id: 'move-to',
            label: t('batchbar.moveTo'),
            icon: <FolderInputIcon size={16} />,
            onSelect: () => moveTo.setOpen(true)
          }
        ]
      : []),
    {
      kind: 'action',
      id: 'resync',
      label: resyncLabel,
      icon: <RefreshCcwIcon size={16} />,
      disabled: !onResync || resyncState?.pending === true,
      onSelect: () => setConfirmOpen(true)
    },
    {
      kind: 'action',
      id: 'llm-run',
      label: llmLabel,
      icon: <SparklesIcon size={16} />,
      disabled: !onLlmRun || llmRunState?.pending === true,
      onSelect: () => onLlmRun?.()
    },
    ...(translate?.onRetranslate
      ? [
          {
            kind: 'action' as const,
            id: 'retranslate',
            label: t('translate.retranslate'),
            icon: <LanguagesIcon size={16} />,
            disabled: translate.status === 'loading',
            onSelect: translate.onRetranslate
          }
        ]
      : []),
    ...(onCreateEvent
      ? [
          {
            kind: 'action' as const,
            id: 'create-event',
            label: t('calendar.fromEmail.action'),
            icon: <CalendarDaysIcon size={16} />,
            onSelect: onCreateEvent
          }
        ]
      : []),
    ...(onOpenDetached
      ? [
          {
            kind: 'action' as const,
            id: 'open-detached',
            label: t('detached.openInWindow'),
            icon: <ExternalLinkIcon size={16} />,
            onSelect: onOpenDetached
          }
        ]
      : []),
    {
      kind: 'action',
      id: 'open-notion',
      label: t('toolbar.openNotion'),
      icon: <BoxIcon size={16} />,
      hint: openNotion ? undefined : t('toolbar.openNotionBlocked'),
      disabled: !openNotion,
      onSelect: () => openNotion?.()
    }
  ]

  return (
    <header
      ref={containerRef}
      // relative z-[15]: position:relative + 正 z-index 自成 stacking context
      // (无需 backdrop-filter), 让 reply 下拉 (top-full z-50) 和 HoverTip 向下溢出
      // 时画在 sticky 标题 (z-10) 之上、compose overlay (z-20) 之下.
      // 左右各留 12px：按钮的底色和下面带底色的块同一条边，图标落在正文的 24px 线上。
      className={cn(
        // min-w-0 + 横向可滚：窄宽下 density 已把文案收成纯 icon，但 icon 本身不该被压扁
        // 或撑破容器 —— 此前两者都没有，按钮放不下时整条工具栏直接横向溢出（0812 dogfood）。
        // scrollbar-none 沿用列表面的既有约定，不出现一条常驻滚动条。
        'relative z-[15] flex h-11 shrink-0 items-center gap-0.5 pr-3',
        'min-w-0 overflow-x-auto scrollbar-none',
        // <lg 返回按钮占左侧 → pl 收窄。
        onBack ? 'pl-2 lg:pl-3' : 'pl-3'
      )}
    >
      {/* <lg 返回列表 — 详情覆盖态的返回入口（EmailDetail 主分支传 onBack）。
          lg:hidden 在桌面三栏并排时收起 → 零回归。 */}
      {onBack && (
        <HoverTip text={t('toolbar.backToList', { defaultValue: '返回列表' })} asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onBack}
            aria-label={t('toolbar.backToList', { defaultValue: '返回列表' })}
            className="mr-0.5 shrink-0 lg:hidden"
          >
            <ArrowLeftIcon active={false} />
          </Button>
        </HoverTip>
      )}
      {/* Primary CTA — DESIGN.md §2.2 "one CTA per surface". Sprint 13:
          the label flips on at medium density so the headline action stays
          self-explanatory even when secondary buttons collapse to icons.
          Compose: when onOpenCompose is wired the CTA becomes a split button
          (reply / reply-all / forward); otherwise it stays the legacy
          AppleScript reply-all draft button (onCreateDraft). */}
      {onOpenCompose ? (
        <ComposeSplitButton
          onOpenCompose={onOpenCompose}
          showLabel={wantsPrimaryLabel}
          pending={draftState?.pending}
          savedDraftModes={savedDraftModes}
        />
      ) : (
        <PrimaryBtn
          icon={<RocketIcon />}
          label={draftLabel}
          showLabel={wantsPrimaryLabel}
          shortcut="reply"
          pending={draftState?.pending}
          onClick={onCreateDraft}
        />
      )}

      {translate && <TranslateButton {...translate} showLabel={wantsLabels} />}

      <Divider />

      <GhostBtn
        icon={<CheckCheckIcon />}
        label={readLabel}
        showLabel={wantsLabels}
        shortcut="toggleRead"
        onClick={onToggleRead}
      />
      <GhostBtn
        icon={flagState === 'done' ? <CheckIcon active={false} /> : <FlagIcon />}
        label={flagLabel}
        ariaLabel={
          !onToggleFlag
            ? `${flagLabel} · ${t('toolbar.flagUnknown')}`
            : flagState === 'none'
              ? flagLabel
              : `${flagLabel} · ${flagNext}`
        }
        showLabel={wantsLabels}
        hoverHint={onToggleFlag ? flagNext : t('toolbar.flagUnknown')}
        shortcut="toggleFlag"
        alwaysHint={flagState !== 'none'}
        active={flagState !== 'none'}
        onClick={onToggleFlag}
      />
      {/* 置顶 — 放在旗标之后 (#3). 本地 is_pinned, 秒回显 (optimistic flip). */}
      <GhostBtn
        icon={<PinIcon />}
        label={t('toolbar.togglePin')}
        showLabel={wantsLabels}
        hoverHint={t(isPinned ? 'palette.commands.unpin' : 'palette.commands.pin')}
        shortcut="togglePin"
        alwaysHint
        active={isPinned}
        pressed={isPinned}
        pending={pinState?.pending}
        onClick={onTogglePin}
      />
      {/* Mark Important — passive indicator. Source: RFC headers
          (Importance / X-Priority), already parsed into is_important by
          the reader. No write path; hover explains. Renders ONLY when true
          so the toolbar isn't padded for non-important mail. */}
      {isImportant === true && (
        <HoverTip text={t('toolbar.importantHint')} side="bottom" portal>
          <span
            role="img"
            aria-label={t('toolbar.important')}
            data-disabled=""
            className="grid size-8 shrink-0 cursor-default place-items-center text-ink-fg-1"
          >
            <CircleAlert size={16} strokeWidth={1.75} />
          </span>
        </HoverTip>
      )}

      <GhostBtn
        icon={<ArchiveIcon />}
        label={t('toolbar.archive')}
        showLabel={wantsLabels}
        hoverHint={onArchive ? undefined : t('toolbar.archiveBlocked')}
        shortcut="archiveEmail"
        ariaLabel={
          onArchive ? undefined : `${t('toolbar.archive')} · ${t('toolbar.archiveBlocked')}`
        }
        onClick={onArchive}
      />
      <GhostBtn
        icon={<CircleCheckIcon />}
        label={t('toolbar.markDone')}
        showLabel={wantsLabels}
        shortcut="markDone"
        onClick={onMarkDone}
      />

      <Divider />

      {/* G-25 (Q2=c) —— 「创建事项」「跟进 Agent」两按钮收敛为一个「事项」按钮（0812 D4
          的两按钮问题就此裁掉）：点开捕获浮层（AI 调研创建 / 快速新建 / 加入已有 / 跟进
          Agent 次级入口），已归属时按钮转按下态 + 标「已在事项中」。 */}
      {matter ? <MatterToolbarButton matter={matter} wantsLabels={wantsLabels} /> : null}

      {/* 维护类操作和「送到别处看」收进这里，一级只留分拣操作。 */}
      <OverflowMenu items={moreItems} triggerRef={moreRef} className="size-8 shrink-0" />
      {moveTo?.open === true && (
        <MoveToMenu
          open
          onClose={() => moveTo.setOpen(false)}
          triggerRef={moreRef}
          ids={[moveTo.internalId]}
          onMove={moveTo.onMove}
        />
      )}
      {/* 菜单选完就收起，进行中的操作要在外面看得见。 */}
      {busyLabel !== null && (
        <HoverTip text={busyLabel} side="bottom" portal>
          <span
            role="status"
            aria-label={busyLabel}
            className="grid size-8 shrink-0 place-items-center text-ink-fg-2"
          >
            <Spinner />
          </span>
        </HoverTip>
      )}

      {/* Right cluster: Prev · Next. */}
      {!hideStepper && (
        <div className="ml-auto flex items-center gap-0.5">
          <IconOnlyBtn
            icon={<ChevronUpIcon active={false} />}
            label={t('toolbar.prev')}
            shortcut="prevEmail"
            // 两头都去不了时不说「第一封 / 最后一封」：独立窗口里没有列表可比。
            blockedReason={onNext ? t('toolbar.prevBlocked') : undefined}
            onClick={onPrev}
          />
          <IconOnlyBtn
            icon={<ChevronDownIcon active={false} />}
            label={t('toolbar.next')}
            shortcut="nextEmail"
            blockedReason={onPrev ? t('toolbar.nextBlocked') : undefined}
            onClick={onNext}
          />
          {/* assistant-modal — 工具栏 AI 按钮已退役（入口 = 顶栏「问 AI」+ ⌘J）。 */}
        </div>
      )}

      <ResyncConfirmDialog
        open={confirmOpen}
        returnFocusRef={moreRef}
        onCancel={(): void => setConfirmOpen(false)}
        onDry={(): void => dispatchResync(true)}
        onPush={(): void => dispatchResync(false)}
      />
    </header>
  )
}
