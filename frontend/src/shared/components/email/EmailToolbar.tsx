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
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import {
  AlertCircle,
  ArrowLeft,
  BriefcaseBusiness,
  Check,
  ChevronDown,
  Flag,
  FolderInput,
  Loader2
} from 'lucide-react'

import { cn } from '@shared/lib/cn'
import { ariaKeyShortcuts, shortcutDisplay } from '@shared/lib/formatShortcut'
import type { ShortcutId } from '@shared/keymap'
import {
  AnimatedIconActiveProvider,
  ArchiveIcon,
  BoxIcon,
  CalendarDaysIcon,
  CheckCheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleCheckIcon,
  CornerUpLeftIcon,
  ExternalLinkIcon,
  LanguagesIcon,
  MapPinCheckIcon,
  MapPinIcon,
  RefreshCcwIcon,
  RocketIcon,
  SparklesIcon
} from '@shared/components/icons'
import { DUR } from '@shared/lib/gsap'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Kbd } from '@shared/components/ui/Kbd'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import type { PopmenuItem } from '@shared/components/ui/Popmenu'
import { useAnchoredPosition } from '@shared/hooks/useAnchoredPosition'
import { FLAG_NEXT_LABEL_KEY, type FlagState } from '@shared/hooks/useEmailFlagMutation'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import type { ComposeMode } from '@shared/api/types'

import { MoveToMenu } from './MoveToMenu'
import { ResyncConfirmDialog } from './ResyncConfirmDialog'

// 🔴 本文件里所有向下溢出 header 的浮层都必须 portal 到 body、并把 HoverTip 切到 portal
// 模式：header 为了窄宽下不横向溢出挂了 `overflow-x-auto`（见根组件 className 注释），按
// CSS Overflow 3「一轴 auto 则另一轴的 visible 计算成 auto」，它同时也是**纵向**裁剪容器，
// 任何 `absolute` 子浮层都只剩几像素露在 44px 高的框内 = 用户眼里"点了没反应"（0812 dogfood）。
/** 撰写下拉的 min-width，同时是锚点右边界夹取的依据（与 `min-w-[160px]` 同值）。 */
const COMPOSE_MENU_WIDTH = 160

const FLAG_LABEL_KEY: Readonly<Record<FlagState, string>> = {
  none: 'toolbar.toggleFlag',
  flagged: 'toolbar.flagged',
  done: 'toolbar.done'
}

/** translatedUnsaved：译文在显示，但没写进缓存，重新打开要再翻一次。 */
export type TranslateStatus = 'idle' | 'loading' | 'translated' | 'translatedUnsaved' | 'error'

type Density = 'wide' | 'medium' | 'narrow'

interface TranslateProps {
  /** 'en' → show EN→中 pip; 'zh' → hide pip. The pip doubles as a direction
   *  signal so it stays even when the text label is showing. */
  langIsEn: boolean
  status: TranslateStatus
  onToggle: () => void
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

function Divider(): React.ReactElement {
  return <div className="w-px h-5 bg-ink-border mx-1 shrink-0" aria-hidden />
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
  // 整按钮 hover/focus 经 AnimatedIconActiveProvider 驱动图标动画（icon 是 AnimatedIcon 时）。
  const [iconActive, setIconActive] = useState(false)
  const btn = (
    <button
      type="button"
      onClick={isDisabled ? undefined : onClick}
      onPointerEnter={() => setIconActive(true)}
      onPointerLeave={() => setIconActive(false)}
      onFocus={() => setIconActive(true)}
      onBlur={() => setIconActive(false)}
      // 不用 disabled：禁用时仍能用键盘聚焦，好读到提示里的原因。
      aria-disabled={isDisabled ? true : undefined}
      aria-label={ariaLabel}
      aria-pressed={pressed === true ? true : pressed === false ? false : undefined}
      aria-expanded={expanded === undefined ? undefined : expanded}
      data-disabled={isDisabled ? '' : undefined}
      className={cn(
        'flex items-center gap-1.5 px-2 py-1.5 rounded-[var(--r-ctl)] text-aux',
        'transition-colors duration-fast',
        // active 态填充色走主题 accent (text-coral → --c-accent), 不再用固定
        // 语义色 text-urg (--c-urg 不随 accent 主题切换, 用户验收: 与 UI 规范不符)。
        active ? 'text-coral' : 'text-ink-fg-1',
        'hover:text-ink-fg hover:bg-ink-4',
        // 弹层展开 = 按下态背景（与 hover 同一档 ink-4，松手不掉）。
        expanded === true && 'bg-ink-4',
        'aria-disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent aria-disabled:hover:text-ink-fg-1'
      )}
    >
      <span className="shrink-0 grid place-items-center w-[13px] h-[13px]">
        {pending ? (
          <Loader2 size={13} strokeWidth={2} className="animate-spin" />
        ) : (
          <AnimatedIconActiveProvider active={iconActive}>{icon}</AnimatedIconActiveProvider>
        )}
      </span>
      {showLabel && <span className="whitespace-nowrap">{label}</span>}
    </button>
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
  const [iconActive, setIconActive] = useState(false)
  // Squared 8x8 chip when icon-only (matches mockup L2046) — width opens to
  // pill shape when label is visible.
  const padClass = showLabel ? 'gap-1.5 px-3 py-1.5' : 'w-8 h-8'
  // Sprint 13 round 7 — switched from `bg-coral text-accent-fg` to the
  // dedicated CTA tokens (`--c-cta-bg` + `--c-cta-fg`, both in index.css).
  // User feedback: 起草回复 on a coral fill needed visible white text
  // + white icon (mockup-faithful). text-accent-fg (near-black) read as
  // muted. The CTA token uses the deeper accent stop so white fg still
  // clears AA on every accent swatch.
  const btn = (
    <button
      type="button"
      onClick={onClick}
      onPointerEnter={() => setIconActive(true)}
      onPointerLeave={() => setIconActive(false)}
      onFocus={() => setIconActive(true)}
      onBlur={() => setIconActive(false)}
      disabled={isDisabled}
      aria-label={label}
      className={cn(
        'flex items-center justify-center rounded-[var(--r-ctl)]',
        padClass,
        'text-aux font-medium transition-colors duration-fast',
        'disabled:opacity-70 disabled:cursor-not-allowed',
        'btn-cta'
      )}
    >
      <span className="shrink-0 grid place-items-center w-[14px] h-[14px]">
        {pending ? (
          <Loader2 size={14} strokeWidth={2} className="animate-spin" />
        ) : (
          <AnimatedIconActiveProvider active={iconActive}>{icon}</AnimatedIconActiveProvider>
        )}
      </span>
      {showLabel && <span className="whitespace-nowrap">{label}</span>}
    </button>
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
    <span
      aria-hidden
      className={cn('absolute w-1.5 h-1.5 rounded-full bg-ink-fg ring-1 ring-black/20', className)}
    />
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
  const [iconActive, setIconActive] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  // 0812 codex #8 —— 菜单 portal 到 body 之后，Esc 关闭时焦点会落到 body 而不是回到触发钮，
  // 键盘用户当场丢失位置。存触发钮的 ref，Esc 关闭和点选后显式归位（外点不抢焦点：
  // 焦点本来就在用户点的地方）。
  const triggerRef = useRef<HTMLButtonElement>(null)
  // 下拉菜单出入场：与主题/材质弹层同款（顶部微展开 + 淡入），退场延迟卸载。
  const { shouldRender: menuShouldRender, scopeRef: menuRef } = useExitAnimation<HTMLDivElement>(
    menuOpen,
    {
      backdrop: false,
      from: { autoAlpha: 0, y: -6, scale: 0.97, transformOrigin: 'top left' },
      enterDuration: DUR.fast
    }
  )

  // 菜单 portal 到 body（与事项弹层同因：本 header 是 overflow 裁剪容器），位置按锚点算。
  const menuPosition = useAnchoredPosition(wrapRef, menuShouldRender, {
    width: COMPOSE_MENU_WIDTH,
    align: 'start',
    gap: 4
  })

  // Close on outside click / Escape (mirrors the appearance popover pattern).
  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Node
      // menuRef 也要算"内部" —— 菜单 portal 出去后在 DOM 上不再是 wrapRef 的后代，
      // 只判 wrapRef 会在 mousedown 阶段先把菜单关掉，menuitem 的 click 就永远不触发。
      if (wrapRef.current?.contains(target) || menuRef.current?.contains(target)) return
      setMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      setMenuOpen(false)
      if (triggerRef.current?.isConnected) triggerRef.current.focus()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuOpen, menuRef])

  const pick = (mode: ComposeMode): void => {
    setMenuOpen(false)
    // 菜单项马上卸载；焦点先还给按钮，回复关掉后才有地方可还。
    if (menuOpen) triggerRef.current?.focus({ preventScroll: true })
    onOpenCompose(mode)
  }

  const label = t('toolbar.reply')
  const savedHint = t('toolbar.savedDraftHint')
  const replySaved = savedDraftModes.includes('reply')
  const otherSaved = savedDraftModes.some((mode) => mode !== 'reply')
  const items: { mode: ComposeMode; label: string; shortcutId: ShortcutId }[] = [
    { mode: 'reply', label: t('toolbar.reply'), shortcutId: 'reply' },
    { mode: 'reply-all', label: t('toolbar.replyAll'), shortcutId: 'replyAll' },
    { mode: 'forward', label: t('toolbar.forward'), shortcutId: 'forward' }
  ]

  return (
    <div ref={wrapRef} className="relative flex items-center">
      <div className="flex items-stretch btn-cta rounded-[var(--r-ctl)] overflow-hidden">
        {/* Primary action — reply. */}
        <HoverTip
          text={replySaved ? `${label} · ${savedHint}` : label}
          shortcut="reply"
          side="bottom"
          portal
          className="flex"
        >
          <button
            type="button"
            onClick={() => pick('reply')}
            onPointerEnter={() => setIconActive(true)}
            onPointerLeave={() => setIconActive(false)}
            onFocus={() => setIconActive(true)}
            onBlur={() => setIconActive(false)}
            disabled={pending}
            aria-label={replySaved ? `${label} · ${savedHint}` : label}
            className={cn(
              'relative flex items-center justify-center text-aux font-medium',
              'transition-colors duration-fast disabled:opacity-70 disabled:cursor-not-allowed',
              showLabel ? 'gap-1.5 pl-3 pr-2 py-1.5' : 'w-8 h-8'
            )}
          >
            <span className="shrink-0 grid place-items-center w-[14px] h-[14px]">
              {pending ? (
                <Loader2 size={14} strokeWidth={2} className="animate-spin" />
              ) : (
                <AnimatedIconActiveProvider active={iconActive}>
                  <CornerUpLeftIcon size={14} strokeWidth={2} />
                </AnimatedIconActiveProvider>
              )}
            </span>
            {showLabel && <span className="whitespace-nowrap">{label}</span>}
            {replySaved && <SavedDraftDot className="top-1 right-1" />}
          </button>
        </HoverTip>
        {/* Split chevron — opens the mode menu. */}
        <HoverTip
          text={
            otherSaved ? `${t('toolbar.composeMenu')} · ${savedHint}` : t('toolbar.composeMenu')
          }
          side="bottom"
          portal
          className="flex"
        >
          <button
            ref={triggerRef}
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            disabled={pending}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={t('toolbar.composeMenu')}
            className={cn(
              'relative flex items-center justify-center px-1.5 h-full',
              'border-l border-white/20 transition-colors duration-fast',
              'disabled:opacity-70 disabled:cursor-not-allowed'
            )}
          >
            <ChevronDown size={13} strokeWidth={2} />
            {otherSaved && <SavedDraftDot className="top-1 right-0.5" />}
          </button>
        </HoverTip>
      </div>

      {menuShouldRender &&
        menuPosition &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            style={{ top: menuPosition.top, left: menuPosition.left }}
            className={cn(
              'fixed z-50 min-w-[160px]',
              // 实心 bg-ink-2 (对齐 ResyncConfirmDialog 弹层底色): 当年 glass-pop 是
              // 半透明 + blur, 会透出底下标题/正文, 下拉菜单观感发脏 — 菜单是功能性
              // 弹层不是装饰玻璃, 用实心底保证可读.
              // (2026-08-05: glass-pop 本身已改成不透明 rgb(--ink-2), 两者底色现已同值;
              //  这里维持自成一套 = 保住比浮层档更轻的 shadow, 这条 shadow-[…] 是活的.)
              // 主题 v3 C8/批 4: 紧凑菜单档 rounded-md(6) → --r-ctl(8)
              'rounded-[var(--r-ctl)] bg-ink-2 border border-ink-border-soft py-1',
              'shadow-[0_8px_24px_rgba(0,0,0,0.35)]'
            )}
          >
            {items.map((it) => (
              <button
                key={it.mode}
                type="button"
                role="menuitem"
                aria-keyshortcuts={ariaKeyShortcuts(shortcutDisplay(it.shortcutId) ?? '')}
                onClick={() => pick(it.mode)}
                className={cn(
                  'w-full flex items-center justify-between gap-3 px-3 py-1.5 text-aux',
                  'text-ink-fg-1 hover:text-ink-fg hover:bg-ink-4 transition-colors duration-fast'
                )}
              >
                <span className="whitespace-nowrap">{it.label}</span>
                {savedDraftModes.includes(it.mode) && (
                  <span className="mr-auto text-aux text-ink-fg-2 whitespace-nowrap">
                    {t('toolbar.savedDraftShort')}
                  </span>
                )}
                <span aria-hidden="true">
                  <Kbd shortcut={it.shortcutId} className="text-[10px]" />
                </span>
              </button>
            ))}
          </div>,
          document.body
        )}
    </div>
  )
}

interface IconOnlyBtnProps {
  icon: React.ReactNode
  label: string
  shortcut?: ShortcutId
  active?: boolean
  pressed?: boolean
  /** 点不了时的原因，接在名称后面，提示和读屏都读得到。 */
  blockedReason?: string
  onClick?: () => void
}

function IconOnlyBtn({
  icon,
  label,
  shortcut,
  active,
  pressed,
  blockedReason,
  onClick
}: IconOnlyBtnProps): React.ReactElement {
  const isDisabled = !onClick
  const name = isDisabled && blockedReason !== undefined ? `${label} · ${blockedReason}` : label
  const [iconActive, setIconActive] = useState(false)
  const btn = (
    <button
      type="button"
      onClick={onClick}
      onPointerEnter={() => setIconActive(true)}
      onPointerLeave={() => setIconActive(false)}
      onFocus={() => setIconActive(true)}
      onBlur={() => setIconActive(false)}
      aria-disabled={isDisabled ? true : undefined}
      aria-label={name}
      aria-pressed={pressed === true ? true : pressed === false ? false : undefined}
      data-disabled={isDisabled ? '' : undefined}
      className={cn(
        'p-1.5 rounded-[var(--r-ctl)] transition-colors duration-fast',
        active
          ? 'text-coral bg-coral/10 hover:bg-coral/15'
          : 'text-ink-fg-2 hover:text-ink-fg hover:bg-ink-4',
        'aria-disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent'
      )}
    >
      <AnimatedIconActiveProvider active={iconActive}>{icon}</AnimatedIconActiveProvider>
    </button>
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
}: TranslateProps & { showLabel: boolean }): React.ReactElement {
  const { t } = useTranslation()
  const [iconActive, setIconActive] = useState(false)
  const isError = status === 'error'
  const isLoading = status === 'loading'
  const isTranslated = status === 'translated' || status === 'translatedUnsaved'
  const note = status === 'translatedUnsaved' ? t('translate.unsavedNote') : undefined

  const label = isLoading
    ? t('translate.loading')
    : isError
      ? t('translate.failed')
      : isTranslated
        ? t('translate.showOriginal')
        : t('translate.label')

  const btn = (
    <button
      type="button"
      onClick={onToggle}
      onPointerEnter={() => setIconActive(true)}
      onPointerLeave={() => setIconActive(false)}
      onFocus={() => setIconActive(true)}
      onBlur={() => setIconActive(false)}
      aria-label={label}
      className={cn(
        'flex items-center gap-1 px-2 py-1.5 rounded-[var(--r-ctl)] text-aux',
        'transition-colors duration-fast',
        isError
          ? 'text-fail hover:bg-fail/10'
          : isTranslated
            ? 'text-coral bg-coral/10 hover:bg-coral/15'
            : 'text-ink-fg-1 hover:text-ink-fg hover:bg-ink-4'
      )}
    >
      <span className="shrink-0 grid place-items-center w-[13px] h-[13px]">
        {isLoading ? (
          <Loader2 size={13} strokeWidth={2} className="animate-spin" />
        ) : (
          <AnimatedIconActiveProvider active={iconActive}>
            <LanguagesIcon size={13} strokeWidth={2} />
          </AnimatedIconActiveProvider>
        )}
      </span>
      {langIsEn && !isError && !isLoading && (
        <span
          className="lang-pip"
          style={{
            background: 'rgb(var(--c-accent) / 0.10)',
            borderColor: 'rgb(var(--c-accent) / 0.30)',
            color: 'rgb(var(--c-accent))'
          }}
        >
          {t('translate.directionPip')}
        </span>
      )}
      {showLabel && <span className="whitespace-nowrap">{label}</span>}
    </button>
  )
  if (showLabel) {
    return (
      <HoverTip text={note} shortcut="translate" side="bottom" portal>
        {btn}
      </HoverTip>
    )
  }
  return (
    <HoverTip text={note ? `${label} · ${note}` : label} shortcut="translate" side="bottom" portal>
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
    <div ref={anchorRef} className="relative">
      <GhostBtn
        icon={
          <span className="relative">
            <BriefcaseBusiness size={13} strokeWidth={1.75} />
            {state === 'multiple' ? (
              <span className="absolute -right-2 -top-2 min-w-3.5 rounded-full bg-coral/100 px-0.5 text-center text-[8px] leading-3.5 text-accent-fg">
                {count}
              </span>
            ) : null}
          </span>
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
            icon: <FolderInput size={13} strokeWidth={2} />,
            onSelect: () => moveTo.setOpen(true)
          }
        ]
      : []),
    {
      kind: 'action',
      id: 'resync',
      label: resyncLabel,
      icon: <RefreshCcwIcon size={13} strokeWidth={2} />,
      disabled: !onResync || resyncState?.pending === true,
      onSelect: () => setConfirmOpen(true)
    },
    {
      kind: 'action',
      id: 'llm-run',
      label: llmLabel,
      icon: <SparklesIcon size={13} strokeWidth={2} />,
      disabled: !onLlmRun || llmRunState?.pending === true,
      onSelect: () => onLlmRun?.()
    },
    ...(onCreateEvent
      ? [
          {
            kind: 'action' as const,
            id: 'create-event',
            label: t('calendar.fromEmail.action'),
            icon: <CalendarDaysIcon size={13} strokeWidth={2} />,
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
            icon: <ExternalLinkIcon size={13} strokeWidth={2} />,
            onSelect: onOpenDetached
          }
        ]
      : []),
    {
      kind: 'action',
      id: 'open-notion',
      label: t('toolbar.openNotion'),
      icon: <BoxIcon size={13} strokeWidth={2} />,
      hint: openNotion ? undefined : t('toolbar.openNotionBlocked'),
      disabled: !openNotion,
      onSelect: () => openNotion?.()
    }
  ]

  return (
    <header
      ref={containerRef}
      // mockup col3: detail header 不带自己的背景, 直接坐在 <main> 的 .glass-3
      // (ink-3/0.55 + blur) 玻璃面上, 只用 border-b 分隔 → toolbar 与正文是同一块
      // 连续玻璃. 之前套 .glass-2 (ink-2/0.45) 自带一层更深的玻璃, 比正文 (ink-3)
      // 低一个 ink 档, toolbar 就成了一条灰色块, 跟上方 TitleBar / 下方正文衔接不上.
      // 现在透明化, 由 <main> 的 glass-3 透上来.
      //
      // relative z-[15]: position:relative + 正 z-index 自成 stacking context
      // (无需 backdrop-filter), 让 reply 下拉 (top-full z-50) 和 HoverTip 向下溢出
      // 时画在 sticky 标题 (z-10) 之上、compose overlay (z-20) 之下.
      // pl-4 (= 正文 px-4 的 16px) 让首个按钮 (回复 CTA) 左边缘与下方标题/正文左起点
      // 对齐; 右侧 pr-3 不变 (右端 nav/AI 按钮维持原边距)。
      className={cn(
        // min-w-0 + 横向可滚：窄宽下 density 已把文案收成纯 icon，但 icon 本身不该被压扁
        // 或撑破容器 —— 此前两者都没有，按钮放不下时整条工具栏直接横向溢出（0812 dogfood）。
        // scrollbar-none 沿用列表面的既有约定，不出现一条常驻滚动条。
        'relative z-[15] h-11 border-b border-ink-border-soft flex items-center pr-3 gap-1 shrink-0',
        'min-w-0 overflow-x-auto scrollbar-none',
        // <lg 返回按钮占左侧 → pl 收窄；≥lg 无返回按钮 → pl-4 对齐正文起点。
        onBack ? 'pl-2 lg:pl-4' : 'pl-4'
      )}
    >
      {/* <lg 返回列表 — 详情覆盖态的返回入口（EmailDetail 主分支传 onBack）。
          lg:hidden 在桌面三栏并排时收起 → 零回归。 */}
      {onBack && (
        <HoverTip text={t('toolbar.backToList', { defaultValue: '返回列表' })} asChild>
          <button
            type="button"
            onClick={onBack}
            aria-label={t('toolbar.backToList', { defaultValue: '返回列表' })}
            className="lg:hidden shrink-0 p-1.5 -ml-0.5 mr-0.5 rounded-[var(--r-ctl)] text-ink-fg-2 hover:text-ink-fg hover:bg-ink-4 transition-colors duration-fast"
          >
            <ArrowLeft size={16} strokeWidth={2} />
          </button>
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
          icon={<RocketIcon size={14} strokeWidth={2} />}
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
        icon={<CheckCheckIcon size={13} strokeWidth={2} />}
        label={readLabel}
        showLabel={wantsLabels}
        shortcut="toggleRead"
        onClick={onToggleRead}
      />
      <GhostBtn
        icon={
          flagState === 'done' ? (
            <Check size={13} strokeWidth={2.5} />
          ) : (
            <Flag size={13} strokeWidth={2} />
          )
        }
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
        icon={
          isPinned ? (
            <MapPinCheckIcon size={13} strokeWidth={1.75} />
          ) : (
            <MapPinIcon size={13} strokeWidth={1.75} />
          )
        }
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
            className="grid place-items-center w-7 h-7 rounded-[var(--r-ctl)] text-impt cursor-default"
          >
            <AlertCircle size={13} strokeWidth={2} />
          </span>
        </HoverTip>
      )}

      <GhostBtn
        icon={<ArchiveIcon size={13} strokeWidth={2} />}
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
        icon={<CircleCheckIcon size={13} strokeWidth={2} />}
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
      <OverflowMenu
        items={moreItems}
        triggerRef={moreRef}
        className="shrink-0 rounded-[var(--r-ctl)] hover:bg-ink-4"
      />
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
            className="grid h-7 w-7 place-items-center text-ink-fg-2"
          >
            <Loader2 size={13} strokeWidth={2} className="animate-spin" />
          </span>
        </HoverTip>
      )}

      {/* Right cluster: Prev · Next. */}
      <div className="ml-auto flex items-center gap-1">
        <IconOnlyBtn
          icon={<ChevronUpIcon size={14} strokeWidth={2} />}
          label={t('toolbar.prev')}
          shortcut="prevEmail"
          // 两头都去不了时不说「第一封 / 最后一封」：独立窗口里没有列表可比。
          blockedReason={onNext ? t('toolbar.prevBlocked') : undefined}
          onClick={onPrev}
        />
        <IconOnlyBtn
          icon={<ChevronDownIcon size={14} strokeWidth={2} />}
          label={t('toolbar.next')}
          shortcut="nextEmail"
          blockedReason={onPrev ? t('toolbar.nextBlocked') : undefined}
          onClick={onNext}
        />
        {/* assistant-modal — 工具栏 AI 按钮已退役（入口 = 正文右下 FAB + ⌘J）。 */}
      </div>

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
