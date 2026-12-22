// 一张决策卡的牌面。结构：来源行、问题标题、两三行背景和来源链接、推荐项、其余选项、自由输入，
// 以及「先问个问题」「改一下」「放一边」三个出口。显示什么由 selectors.ts 按卡片、answerable 和
// 出口能力算出来：不可作答的卡没有作答类按钮、没有自由输入，也没有「改一下」「先问个问题」。
//
// 牌面只负责画和把点击交出去，不调用任何作答出口；作答、待确认、撤销都在状态机里。
// 所有来自卡片的字符串（标题、正文、选项、草稿、人名、来源）一律按纯文本渲染。

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import {
  BellRing,
  BookOpen,
  Calendar,
  Check,
  ChevronUp,
  CircleCheck,
  Database,
  FileText,
  Globe,
  Lightbulb,
  Link2,
  ListChecks,
  Mail,
  MessageCircleQuestion,
  MessagesSquare,
  Monitor,
  Send,
  ShieldCheck,
  TriangleAlert
} from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { AssistantMark, OutputCard, useSharedMotion } from '@shared/agent-activity'
import { Kbd } from '@shared/components/ui/Kbd'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

import {
  agoText,
  confirmLabel,
  draftTarget,
  namesOf,
  optionLabel,
  recipientLine,
  useTextCtx
} from './deckText'
import { deckExits, orderedOptions, primaryOption } from './selectors'
import type {
  DecisionActions,
  DecisionCardModel,
  DecisionDraft,
  DecisionKind,
  DecisionLinkModel,
  DecisionOptionModel,
  DeckDensity,
  DeckEditMode
} from './types'

export type DeckExit = 'ask' | 'edit' | 'later'

export interface DecisionCardViewProps {
  card: DecisionCardModel
  /** 只给选择器判断显示什么用，牌面不调用其中的出口 */
  actions: DecisionActions
  density?: DeckDensity
  /** 牌面固定高度（px）。缺省按内容自适应 */
  height?: number
  /** 是否可操作（前牌 true；后面的牌和飞出去的牌 false） */
  interactive?: boolean
  /** 是否在按钮旁显示按键提示（这副牌拿到了键盘才显示） */
  showKeys?: boolean
  /** 当前时间（毫秒），来源行的「多久以前」用 */
  now: number
  armed?: boolean
  editing?: DeckEditMode | null
  rejudging?: boolean
  /** 被按下的选项 id（键盘作答时由外部给出，用于第 1 拍） */
  pressed?: string | null
  expanded?: boolean
  pickMode?: boolean
  picks?: boolean[]
  /** 草稿（含改过的正文）；缺省取 card.drafts */
  drafts?: DecisionDraft[]
  draftEdited?: boolean
  ask?: { question: string; reply?: string }
  /** 助手刚更新过这张卡：每次变化高亮一次后淡出 */
  washKey?: number
  /** 点选项（含 ask、edit 两个入口） */
  onOption?(optionId: string): void
  /** 放一边 */
  onAside?(): void
  onFocusInput?(): void
  onSubmitNote?(text: string): void
  onCancelEdit?(): void
  onDraftChange?(draftId: string, body: string): void
  onTogglePick?(index: number): void
  /** 点来源链接；没提供时链接只显示、不可点 */
  onOpenLink?(card: DecisionCardModel, link: DecisionLinkModel): void
  className?: string
}

const KIND_ICON: Record<DecisionKind, typeof Send> = {
  send: Send,
  review: ListChecks,
  answer: MessageCircleQuestion,
  approve: ShieldCheck,
  start: Lightbulb,
  reminder: BellRing,
  close: CircleCheck
}

const TOOL_ICON: Record<NonNullable<DecisionLinkModel['source']>, typeof Send> = {
  mail: Mail,
  teams: MessagesSquare,
  notion: FileText,
  kos: Database,
  library: BookOpen,
  browser: Globe,
  computer: Monitor,
  calendar: Calendar
}

function iconOfLink(link: DecisionLinkModel): typeof Send {
  return link.source ? TOOL_ICON[link.source] : Link2
}

/** 数字键提示。字母和数字不换字号 */
function KeyHint({
  children,
  onAccent
}: {
  children: React.ReactNode
  onAccent?: boolean
}): React.JSX.Element {
  return (
    <kbd
      className={cn(
        'ml-1.5 inline-grid h-4 min-w-4 place-items-center rounded-[4px] px-1 font-mono text-[10.5px] leading-none',
        onAccent ? 'bg-black/20 text-[rgb(var(--c-cta-fg))]' : 'bg-ink-fg/[0.07] text-ink-fg-3'
      )}
    >
      {children}
    </kbd>
  )
}

// ── 选项按钮：第 1 拍「按下」——缩到 press.scale 再回弹，其余选项压暗 ──────────

interface OptionButtonProps {
  option: DecisionOptionModel
  primary?: boolean
  keyHint?: React.ReactNode
  label: React.ReactNode
  badge?: string
  pressed: boolean
  dimmed: boolean
  disabled?: boolean
  compact: boolean
  textClass: string
  onPress(): void
  onPointerState(down: boolean): void
  onHover?(over: boolean): void
}

function OptionButton({
  option,
  primary,
  keyHint,
  label,
  badge,
  pressed,
  dimmed,
  disabled,
  compact,
  textClass,
  onPress,
  onPointerState,
  onHover
}: OptionButtonProps): React.JSX.Element {
  const m = useSharedMotion()
  const micro = useCjkMonoSwap('text-micro')
  return (
    <motion.button
      type="button"
      data-option={option.id}
      disabled={disabled}
      onPointerDown={() => onPointerState(true)}
      onPointerUp={() => onPointerState(false)}
      onPointerLeave={() => {
        onPointerState(false)
        onHover?.(false)
      }}
      onPointerEnter={() => onHover?.(true)}
      onClick={onPress}
      initial={false}
      animate={{
        scale: pressed && !m.reduced ? m.tokens.press.scale : 1,
        opacity: dimmed ? 0.42 : 1
      }}
      transition={m.reduced ? m.fade : m.spring('press')}
      className={cn(
        'relative inline-flex shrink-0 items-center whitespace-nowrap rounded-[var(--r-ctl)] font-medium',
        compact ? 'h-7 px-2' : 'h-8 px-3',
        textClass,
        primary
          ? 'dk-cta'
          : option.tone === 'danger'
            ? 'border border-ink-border/70 bg-ink-fg/[0.03] text-fail'
            : option.tone === 'quiet'
              ? 'border border-ink-border/50 text-ink-fg-2'
              : 'border border-ink-border/70 bg-ink-fg/[0.03] text-ink-fg',
        !disabled && !primary && 'hover:bg-ink-fg/[0.07]',
        disabled && 'cursor-default'
      )}
    >
      {badge ? (
        <span className={cn('mr-1.5 rounded-[4px] bg-white/20 px-1 font-medium leading-4', micro)}>
          {badge}
        </span>
      ) : null}
      {label}
      {keyHint}
    </motion.button>
  )
}

/** 主按钮的文字：待确认时原地换成「确认发送」（arm 令牌，标准曲线） */
function SwapLabel({ text }: { text: string }): React.JSX.Element {
  const m = useSharedMotion()
  const t = m.reduced ? m.fade : m.tween('arm')
  return (
    <span className="relative inline-grid overflow-hidden">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={text}
          className="block"
          initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={m.reduced ? { opacity: 0 } : { opacity: 0, y: -8 }}
          transition={t}
        >
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  )
}

// ── 各类型的差异部分 ──────────────────────────────────────────────────────

function DraftInput({
  draft,
  className,
  onChange,
  onCancel
}: {
  draft: DecisionDraft
  className: string
  onChange?(body: string): void
  onCancel?(): void
}): React.JSX.Element {
  const { t } = useTranslation()
  const ctx = useTextCtx()
  return (
    <textarea
      className={cn(
        'block w-full resize-none rounded-[6px] border border-ink-border/60 bg-ink-0/40 text-ink-fg outline-none focus:border-coral/70',
        className
      )}
      defaultValue={draft.body}
      aria-label={t('decisions.deck.card.draftEditLabel', {
        to: namesOf(ctx, draft.to)
      })}
      onChange={(e) => onChange?.(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          onCancel?.()
        }
      }}
    />
  )
}

function DraftPreview({
  draft,
  armed,
  editing,
  edited,
  onChange,
  onCancel
}: {
  draft: DecisionDraft
  armed: boolean
  editing: boolean
  edited: boolean
  onChange?(body: string): void
  onCancel?(): void
}): React.JSX.Element {
  const { t } = useTranslation()
  const ctx = useTextCtx()
  const micro = useCjkMonoSwap('text-micro')
  const meta = useCjkMonoSwap('text-meta')
  return (
    <div
      className={cn(
        'rounded-[var(--r-ctl)] border bg-ink-fg/[0.025] px-3 py-2.5',
        armed ? 'border-coral/55' : 'border-ink-border/45'
      )}
    >
      <div className={cn('flex items-center gap-2 text-ink-fg-3', micro)}>
        {draft.channel === 'teams' ? <MessagesSquare size={12} /> : <Mail size={12} />}
        <span className="min-w-0 flex-1 break-words">{draftTarget(ctx, draft)}</span>
        {edited ? <span className="text-ink-fg-2">{t('decisions.deck.card.edited')}</span> : null}
        <span className={cn('shrink-0', armed ? 'font-medium text-coral' : 'text-ink-fg-3')}>
          {t(armed ? 'decisions.deck.card.armedBadge' : 'decisions.deck.card.draftBadge')}
        </span>
      </div>
      {draft.subject ? (
        <p className={cn('mt-1 truncate font-medium text-ink-fg-1', meta)}>{draft.subject}</p>
      ) : null}
      {editing ? (
        <>
          <DraftInput
            draft={draft}
            className={cn('mt-1.5 h-[96px] p-2', meta)}
            onChange={onChange}
            onCancel={onCancel}
          />
          <p
            className={cn('mt-1.5 flex items-center gap-1 text-ink-fg-3', micro)}
            data-draft-hint=""
          >
            <Kbd shortcut="decisionsEscape" /> {t('decisions.deck.card.draftEscHint')}
          </p>
        </>
      ) : (
        <p className={cn('mt-1 whitespace-pre-line break-words text-ink-fg-2', meta)}>
          {draft.body.replace(/\n\n/g, '\n')}
        </p>
      )}
    </div>
  )
}

function ChangeList({
  card,
  pickMode,
  picks,
  interactive,
  onToggle
}: {
  card: DecisionCardModel
  pickMode: boolean
  picks: boolean[]
  interactive: boolean
  onToggle?(i: number): void
}): React.JSX.Element {
  const m = useSharedMotion()
  const { t } = useTranslation()
  const meta = useCjkMonoSwap('text-meta')
  return (
    <ul className="divide-y divide-ink-border/30 rounded-[var(--r-ctl)] border border-ink-border/45">
      {(card.changes ?? []).map((c, i) => {
        const on = picks[i] ?? true
        return (
          <li key={`${c.field}/${i}`}>
            <button
              type="button"
              disabled={!pickMode || !interactive}
              aria-pressed={pickMode ? on : undefined}
              aria-label={pickMode ? t('decisions.deck.card.pickItem') : undefined}
              onClick={() => onToggle?.(i)}
              className={cn(
                'flex w-full items-start gap-2.5 px-3 py-2 text-left',
                meta,
                pickMode && interactive && 'hover:bg-ink-fg/[0.04]'
              )}
            >
              <motion.span
                aria-hidden
                initial={false}
                animate={{ opacity: pickMode ? 1 : 0.55 }}
                transition={m.reduced ? m.fade : m.tween('morph')}
                className={cn(
                  'mt-px grid size-4 shrink-0 place-items-center rounded-[4px] border',
                  on
                    ? 'border-coral bg-coral/100 text-accent-fg'
                    : 'border-ink-border bg-transparent'
                )}
              >
                {on ? <Check size={11} strokeWidth={2.6} /> : null}
              </motion.span>
              <span className="w-12 shrink-0 text-ink-fg-3">{c.field}</span>
              <span className={cn('min-w-0 flex-1', !on && 'opacity-45')}>
                <span className="text-ink-fg-3 line-through decoration-ink-fg-3/50">{c.from}</span>
                <span className="mx-1.5 text-ink-fg-3">→</span>
                <span className="text-ink-fg">{c.to}</span>
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

/** 来源链接：按钮，不带 href；没给 onOpenLink 时只显示、不可点 */
function SourceRows({
  links,
  onOpen
}: {
  links: DecisionLinkModel[]
  onOpen?(link: DecisionLinkModel): void
}): React.JSX.Element {
  const meta = useCjkMonoSwap('text-meta')
  return (
    <ul className="space-y-1">
      {links.map((l, i) => {
        const Icon = iconOfLink(l)
        return (
          <li key={`${l.href}/${i}`}>
            <button
              type="button"
              data-source-link=""
              disabled={onOpen === undefined}
              onClick={() => onOpen?.(l)}
              className={cn(
                'flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-ink-fg-2',
                meta,
                onOpen ? 'hover:bg-ink-fg/[0.04] hover:text-ink-fg' : 'cursor-default'
              )}
            >
              <Icon size={13} className="shrink-0 text-ink-fg-3" />
              <span className="truncate">{l.label}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function LinkChips({
  links,
  onOpen
}: {
  links: DecisionLinkModel[]
  onOpen?(link: DecisionLinkModel): void
}): React.JSX.Element {
  const micro = useCjkMonoSwap('text-micro')
  return (
    <div className="flex min-w-0 flex-wrap gap-1.5">
      {links.map((l, i) => {
        const Icon = iconOfLink(l)
        return (
          <button
            key={`${l.href}/${i}`}
            type="button"
            data-source-link=""
            disabled={onOpen === undefined}
            onClick={() => onOpen?.(l)}
            className={cn(
              'inline-flex h-6 max-w-full items-center gap-1.5 rounded-full border border-ink-border/45 px-2 text-ink-fg-2',
              micro,
              onOpen ? 'hover:text-ink-fg' : 'cursor-default'
            )}
          >
            <Icon size={11} className="shrink-0 text-ink-fg-3" />
            <span className="truncate">{l.label}</span>
          </button>
        )
      })}
    </div>
  )
}

// ── 紧凑密度：放不下的选项收进「更多」，数字键照常有效 ──────────────────────

interface MoreItem {
  option: DecisionOptionModel
  label: string
  /** 对应的数字键 */
  n: number
}

function MoreMenu({
  menuRef,
  open,
  disabled,
  dimmed,
  items,
  showKeys,
  onToggle,
  onPick
}: {
  menuRef: React.Ref<HTMLDivElement>
  open: boolean
  disabled: boolean
  dimmed: boolean
  items: MoreItem[]
  showKeys: boolean
  onToggle(): void
  onPick(id: string): void
}): React.JSX.Element {
  const m = useSharedMotion()
  const { t } = useTranslation()
  const meta = useCjkMonoSwap('text-meta')
  return (
    <div
      ref={menuRef}
      data-more=""
      className={cn('relative shrink-0 transition-opacity', dimmed && 'opacity-40')}
    >
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={onToggle}
        className={cn(
          'inline-flex h-7 items-center gap-0.5 whitespace-nowrap rounded-[var(--r-ctl)] border border-ink-border/50 px-2 font-medium text-ink-fg-2',
          meta,
          !disabled && 'hover:bg-ink-fg/[0.07] hover:text-ink-fg',
          open && 'bg-ink-fg/[0.07] text-ink-fg'
        )}
      >
        {t('decisions.deck.option.more')}
        <ChevronUp size={12} aria-hidden className={cn(!open && 'rotate-180')} />
      </button>
      <AnimatePresence initial={false}>
        {open && items.length > 0 ? (
          <motion.ul
            key="menu"
            role="menu"
            className="absolute bottom-full right-0 z-30 mb-1.5 min-w-[132px] rounded-[var(--r-ctl)] bg-ink-2 p-1 shadow-[0_8px_22px_-10px_rgb(0_0_0/0.55),inset_0_0_0_1px_rgb(var(--ink-border)/0.7)]"
            initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: m.reduced ? m.fade : m.tween('arm') }}
            transition={m.reduced ? m.fade : m.tween('arm')}
          >
            {items.map(({ option, label, n }) => (
              <li key={option.id} role="none">
                <button
                  type="button"
                  role="menuitem"
                  data-option={option.id}
                  onClick={() => onPick(option.id)}
                  className={cn(
                    'flex h-7 w-full items-center justify-between gap-3 whitespace-nowrap rounded-[6px] px-2 hover:bg-ink-fg/[0.07]',
                    meta,
                    option.tone === 'danger' ? 'text-fail' : 'text-ink-fg'
                  )}
                >
                  {label}
                  {showKeys ? <KeyHint>{String(n)}</KeyHint> : null}
                </button>
              </li>
            ))}
          </motion.ul>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

/** 紧凑选项行：量一下放得下几个按钮（含「更多」），返回第一个放不下的下标；全放得下返回按钮总数 */
function measureFit(row: HTMLElement): number {
  const buttons = [...row.querySelectorAll<HTMLElement>(':scope > [data-option]')]
  const gap = parseFloat(getComputedStyle(row).columnGap) || 6
  const widths = buttons.map((b) => b.getBoundingClientRect().width)
  // 留 4 px 余量：不同平台字体宽度差一两个像素时，宁可收进「更多」也不让按钮顶出牌面
  const avail = row.getBoundingClientRect().width - 4
  const total = widths.reduce((a, b) => a + b, 0) + gap * Math.max(0, widths.length - 1)
  if (total <= avail) return widths.length
  const moreW =
    row.querySelector<HTMLElement>(':scope > [data-more]')?.getBoundingClientRect().width ?? 56
  let k = 1
  let used = widths[0] ?? 0
  while (k < widths.length && used + gap + widths[k]! + gap + moreW <= avail) {
    used += gap + widths[k]!
    k++
  }
  return k
}

// ── 牌面 ──────────────────────────────────────────────────────────────────

export function DecisionCardView({
  card,
  actions,
  density = 'full',
  height,
  interactive = false,
  showKeys = false,
  now,
  armed = false,
  editing = null,
  rejudging = false,
  pressed = null,
  expanded = false,
  pickMode = false,
  picks,
  drafts: draftsProp,
  draftEdited = false,
  ask,
  washKey,
  onOption,
  onAside,
  onFocusInput,
  onSubmitNote,
  onCancelEdit,
  onDraftChange,
  onTogglePick,
  onOpenLink,
  className
}: DecisionCardViewProps): React.JSX.Element {
  const m = useSharedMotion()
  const { t } = useTranslation()
  const ctx = useTextCtx()
  const micro = useCjkMonoSwap('text-micro')
  const meta = useCjkMonoSwap('text-meta')
  const compact = density === 'compact'
  const [pointerPressed, setPointerPressed] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)

  const KindIcon = KIND_ICON[card.kind]
  const drafts = draftsProp ?? card.drafts ?? []
  const stale = Boolean(card.stale)
  const answerable = card.answerable === 'yes'
  const ordered = orderedOptions(card, actions)
  // 紧凑牌面的收件人行一直在，「还没发出」就写在那一行前面，不占正文的地方
  const armedInline = armed && compact && card.kind === 'send' && drafts.length > 0
  const primary = primaryOption(card, actions)
  const exits = deckExits(card, actions)
  // 数字键是在 ordered 里的位置；主按钮另有 Enter
  const rest = ordered
    .map((option, i) => ({ option, n: i + 1 }))
    .filter((x) => x.option !== primary)
  const pickList = picks ?? (card.changes ?? []).map(() => true)
  const pickedCount = pickList.filter(Boolean).length
  const activePress = pointerPressed ?? pressed
  const inputMode: DeckEditMode | null = editing === 'ask' || editing === 'note' ? editing : null
  const draftEditing = editing === 'draft'
  const showInput = compact
    ? inputMode !== null
    : (answerable && card.freeText) || inputMode !== null
  const rowRef = useRef<HTMLDivElement | null>(null)
  const moreRef = useRef<HTMLDivElement | null>(null)
  const [fit, setFit] = useState<number | null>(null)
  const [moreOpen, setMoreOpen] = useState(false)

  // E / 「先问个问题」：把焦点放进输入框；Esc 由输入框自己处理
  useEffect(() => {
    if (!interactive) return
    if (inputMode) inputRef.current?.focus({ preventScroll: true })
    if (draftEditing) {
      const scroller = bodyRef.current
      scroller?.querySelector('textarea')?.focus({ preventScroll: true })
      // 草稿在可滚动的中段里，把输入框和下面的提示行露出来
      const hint = scroller?.querySelector('[data-draft-hint]')
      if (scroller && hint) {
        const over = hint.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom
        if (over > 0) scroller.scrollTop += over + 12
      }
    }
  }, [inputMode, draftEditing, interactive])

  const labelOfOption = (o: DecisionOptionModel): string => {
    if (o.role === 'select-items' && pickMode) return t('decisions.deck.option.finishPick')
    if (o.role === 'expand' && expanded) return t('decisions.deck.option.collapse')
    return optionLabel(ctx, o.label, o.id)
  }
  const primaryLabel = !primary
    ? ''
    : stale
      ? labelOfOption(primary)
      : armed
        ? confirmLabel(ctx, drafts.length)
        : card.kind === 'review' && primary.role === 'commit' && pickedCount < pickList.length
          ? t('decisions.deck.option.acceptPicked', { count: pickedCount })
          : labelOfOption(primary)

  // 选项、密度或键提示变了就重新量：先显示全部，量完再收。键提示会把每个按钮撑宽
  const fitSig = [
    compact,
    showKeys,
    primaryLabel,
    ...rest.map((x) => labelOfOption(x.option))
  ].join('|')
  const [lastSig, setLastSig] = useState(fitSig)
  if (lastSig !== fitSig) {
    setLastSig(fitSig)
    setFit(null)
    setMoreOpen(false)
  }
  useLayoutEffect(() => {
    if (!compact || fit !== null) return
    const row = rowRef.current
    if (!row) return
    const apply = (): void => setFit(measureFit(row))
    apply()
  })
  // 「更多」展开后：点别处、按任意键、牌不再可操作就收起
  useEffect(() => {
    if (!moreOpen) return
    const close = (): void => setMoreOpen(false)
    const onDown = (e: PointerEvent): void => {
      if (!moreRef.current?.contains(e.target as Node)) close()
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', close, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', close, true)
    }
  }, [moreOpen])
  const moreAllowed = moreOpen && interactive
  const moreItems: MoreItem[] =
    fit === null
      ? []
      : rest.slice(fit - (primary ? 1 : 0)).map((x) => ({ ...x, label: labelOfOption(x.option) }))
  const visibleRest =
    compact && fit !== null ? rest.slice(0, Math.max(0, fit - (primary ? 1 : 0))) : rest
  const hasMore = compact && (fit === null || moreItems.length > 0)

  const press = (id: string) => (): void => {
    if (interactive) onOption?.(id)
  }
  const pointer =
    (id: string) =>
    (down: boolean): void =>
      setPointerPressed(down && interactive ? id : (p) => (p === id ? null : p))

  const submit = (): void => {
    const text = note.trim()
    if (!text) return
    onSubmitNote?.(text)
    setNote('')
  }

  const placeholder = t(
    inputMode === 'ask'
      ? 'decisions.deck.card.placeholderAsk'
      : drafts.length > 0
        ? 'decisions.deck.card.placeholderEdit'
        : 'decisions.deck.card.placeholderNote'
  )

  // ── 差异部分 ──
  let body: React.ReactNode = null
  if (card.kind === 'send' && drafts.length > 0) {
    if (compact) {
      body = null
    } else if (drafts.length === 1) {
      body = (
        <DraftPreview
          draft={drafts[0]!}
          armed={armed}
          editing={draftEditing && interactive}
          edited={draftEdited}
          onChange={(b) => onDraftChange?.(drafts[0]!.id, b)}
          onCancel={onCancelEdit}
        />
      )
    } else {
      body = (
        <div className="space-y-1.5">
          {expanded || draftEditing ? (
            drafts.map((d) => (
              <DraftPreview
                key={d.id}
                draft={d}
                armed={armed}
                editing={draftEditing && interactive}
                edited={false}
                onChange={(b) => onDraftChange?.(d.id, b)}
                onCancel={onCancelEdit}
              />
            ))
          ) : (
            <ul
              className={cn(
                'divide-y divide-ink-border/30 rounded-[var(--r-ctl)] border',
                armed ? 'border-coral/55' : 'border-ink-border/45'
              )}
            >
              {drafts.map((d) => (
                <li key={d.id} className={cn('flex items-center gap-2 px-3 py-2', meta)}>
                  <Mail size={12} className="shrink-0 text-ink-fg-3" />
                  <span className="w-14 shrink-0 truncate text-ink-fg">{namesOf(ctx, d.to)}</span>
                  <span className="min-w-0 flex-1 truncate text-ink-fg-2">{d.subject}</span>
                  <span className={cn('shrink-0', micro, armed ? 'text-coral' : 'text-ink-fg-3')}>
                    {t(armed ? 'decisions.deck.card.armedBadge' : 'decisions.deck.card.draftBadge')}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )
    }
  } else if (card.kind === 'review' && card.changes && !compact) {
    body = (
      <ChangeList
        card={card}
        pickMode={pickMode}
        picks={pickList}
        interactive={interactive}
        onToggle={onTogglePick}
      />
    )
  } else if (card.kind === 'approve' && card.ruleScope && !compact) {
    const lit = hovered === 'always' || activePress === 'always'
    body = (
      <div
        className={cn(
          'rounded-[var(--r-ctl)] border px-3 py-2.5',
          meta,
          lit ? 'border-coral/55 bg-coral/[0.06]' : 'border-ink-border/45 bg-ink-fg/[0.02]'
        )}
      >
        <p className="text-ink-fg-3">{t('decisions.deck.card.ruleIntro')}</p>
        <p className="mt-0.5 text-ink-fg-1">{card.ruleScope}</p>
      </div>
    )
  }
  if (card.kind === 'close' && card.outputs?.length && !compact) {
    // 「确认关闭」：产出直接列在牌面里，看过再关。条目的高度随份数走，不用调高牌面
    const count = card.outputs.length
    body = (
      <div>
        <p className={cn('mb-1 text-ink-fg-3', micro)}>
          {t('decisions.deck.card.outputs', { count })}
        </p>
        <ul className="space-y-1.5" data-close-outputs="">
          {card.outputs.map((o) => (
            <li key={o.id}>
              <OutputCard
                output={o}
                dense={count >= 3}
                className={count === 1 ? 'py-4' : count === 2 ? 'py-2.5' : undefined}
              />
            </li>
          ))}
        </ul>
        {count === 1 && card.why && !stale && primary ? (
          <p className={cn('mt-2.5 text-ink-fg-2', meta)}>
            <span className="text-ink-fg-3">
              {t('decisions.deck.card.why', { label: labelOfOption(primary) })}
            </span>
            {card.why}
          </p>
        ) : null}
      </div>
    )
  }
  // 紧凑牌面的草稿摘要：单封取全文，多封取各封主题；放不下时在这一块里滚动
  const flat = (text: string): string => text.replace(/\s+/g, ' ').trim()
  const draftSummary =
    card.kind === 'send' && drafts.length
      ? drafts.length === 1
        ? flat(drafts[0]!.body)
        : drafts.map((d) => flat(d.subject ?? d.body)).join(' · ')
      : ''
  const sourcesInBody = !compact && body === null && card.links.length > 0
  const openLink = onOpenLink ? (link: DecisionLinkModel) => onOpenLink(card, link) : undefined

  const askBlock = ask ? (
    <div className={cn('rounded-[var(--r-ctl)] bg-ink-fg/[0.035] px-3 py-2', meta)}>
      <p className="text-ink-fg-2">
        <span className="text-ink-fg-3">{t('decisions.deck.card.askQuestion')}</span>
        {ask.question}
      </p>
      <p className={cn('mt-1', ask.reply ? 'text-ink-fg' : 'text-ink-fg-3')}>
        <span className="text-ink-fg-3">{t('decisions.deck.card.askReply')}</span>
        {ask.reply ?? t('decisions.deck.card.askPending')}
      </p>
    </div>
  ) : null

  // 待确认那一行：收件人和渠道，写明「还没发出」。盖在正文下沿，所以底色不透明
  const armLine = (
    <AnimatePresence initial={false}>
      {armed ? (
        <motion.div
          key="arm"
          data-arm-line=""
          initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, transition: m.reduced ? m.fade : m.tween('arm') }}
          transition={m.reduced ? m.fade : m.tween('arm')}
          className={cn(
            'flex items-center gap-2 rounded-[var(--r-ctl)] bg-ink-2 text-ink-fg-1',
            '[background-image:linear-gradient(rgb(var(--c-accent)/0.12),rgb(var(--c-accent)/0.12))]',
            compact ? cn('px-2 py-1', micro) : cn('px-2.5 py-1.5', meta)
          )}
        >
          <span className="shrink-0 font-medium text-coral">
            {t('decisions.deck.card.armedBadge')}
          </span>
          <span className="min-w-0 flex-1 truncate">{recipientLine(ctx, drafts)}</span>
          {!compact && showKeys ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-ink-fg-3">
              <Kbd shortcut="decisionsPrimary" /> {t('decisions.deck.card.confirmHint')} ·{' '}
              <Kbd shortcut="decisionsEscape" /> {t('decisions.deck.card.backHint')}
            </span>
          ) : null}
        </motion.div>
      ) : null}
    </AnimatePresence>
  )

  const exitList: { id: DeckExit; label: string; key?: 'edit' | 'later' }[] = [
    ...(exits.ask ? [{ id: 'ask' as const, label: t('decisions.deck.exit.ask') }] : []),
    ...(exits.edit
      ? [{ id: 'edit' as const, label: t('decisions.deck.exit.edit'), key: 'edit' as const }]
      : []),
    { id: 'later', label: t('decisions.deck.exit.later'), key: 'later' }
  ]
  const exitRow = (
    <div className={cn('flex shrink-0 items-center', compact ? 'gap-0.5' : 'gap-1')}>
      {exitList.map(({ id, label, key }) => (
        <button
          key={id}
          type="button"
          data-option={id}
          disabled={!interactive || rejudging}
          onClick={() => {
            if (!interactive) return
            if (id === 'later') onAside?.()
            else onOption?.(id)
          }}
          className={cn(
            'inline-flex items-center whitespace-nowrap rounded-[6px] text-ink-fg-2',
            compact ? cn('h-6 px-1.5', micro) : cn('h-7 px-2', meta),
            interactive && 'hover:bg-ink-fg/[0.06] hover:text-ink-fg',
            (id === 'ask' && inputMode === 'ask') ||
              (id === 'edit' && (inputMode === 'note' || draftEditing))
              ? 'bg-ink-fg/[0.06] text-ink-fg'
              : null
          )}
        >
          {label}
          {showKeys && !compact && key === 'edit' ? (
            <Kbd shortcut="decisionsEdit" className="ml-1.5" />
          ) : null}
          {showKeys && !compact && key === 'later' ? (
            <Kbd shortcut="decisionsAside" className="ml-1.5" />
          ) : null}
        </button>
      ))}
    </div>
  )

  const input = showInput ? (
    <input
      ref={inputRef}
      value={note}
      disabled={!interactive || rejudging}
      onChange={(e) => setNote(e.target.value)}
      onFocus={() => onFocusInput?.()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          submit()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          setNote('')
          onCancelEdit?.()
        }
      }}
      placeholder={placeholder}
      aria-label={t('decisions.deck.card.freeInput')}
      className={cn(
        'min-w-0 flex-1 rounded-[var(--r-ctl)] border bg-ink-fg/[0.03] text-ink-fg outline-none placeholder:text-ink-fg-3',
        compact ? cn('h-6 px-2', micro) : cn('h-8 px-2.5', meta),
        inputMode ? 'border-coral/60' : 'border-ink-border/45 focus:border-coral/60'
      )}
    />
  ) : null

  const headingSize = compact ? 'mt-1.5 line-clamp-2 text-aux' : 'mt-2 text-[16px] leading-[24px]'
  const primaryTextClass = compact ? meta : 'text-aux'

  return (
    <article
      className={cn(
        'dk-card relative flex flex-col overflow-hidden rounded-[var(--r-card)] border',
        'border-ink-border/70 bg-ink-2 dark:border-ink-border/45',
        compact ? 'p-3' : 'px-4 pb-3.5 pt-3.5',
        className
      )}
      style={height ? { height } : undefined}
      data-card={card.id}
      data-armed={armed ? 'true' : undefined}
      data-stale={stale ? 'true' : undefined}
      data-answerable={card.answerable}
      aria-label={card.title}
    >
      {/* 待确认：整张牌一圈强调色描边，一眼看出「还没发」 */}
      <motion.span
        aria-hidden
        className="pointer-events-none absolute inset-0 z-10 rounded-[inherit] shadow-[inset_0_0_0_1.5px_rgb(var(--c-accent))]"
        initial={false}
        animate={{ opacity: armed ? 1 : 0 }}
        transition={m.reduced ? m.fade : m.tween('arm')}
      />

      {card.stale ? (
        <div
          className={cn(
            'mb-2.5 flex gap-2 rounded-[var(--r-ctl)] bg-warn/[0.12] text-ink-fg-1',
            compact ? cn('-mx-1 -mt-1 px-2 py-1.5', micro) : cn('-mx-1 -mt-1 px-2.5 py-2', meta)
          )}
        >
          <TriangleAlert size={compact ? 12 : 14} className="mt-px shrink-0 text-warn" />
          <div className="min-w-0">
            <p className={cn('font-medium text-ink-fg', compact && 'truncate')}>
              {card.stale.reason}
            </p>
            {!compact ? <p className="text-ink-fg-2">{card.stale.basis}</p> : null}
          </div>
        </div>
      ) : null}

      {/* 牌面：过期时压暗（主按钮和过期提示不压） */}
      <motion.div
        className="relative flex min-h-0 flex-1 flex-col"
        initial={false}
        animate={{ opacity: stale ? 0.5 : 1 }}
        transition={m.reduced ? m.fade : m.tween('morph')}
      >
        {washKey ? (
          // 留痕：被助手改动的内容高亮一次后淡出；减少动效时静态高亮，到时直接去掉
          <motion.span
            key={washKey}
            aria-hidden
            className="pointer-events-none absolute -inset-1.5 z-0 rounded-[var(--r-ctl)] bg-ai/[0.09]"
            initial={{ opacity: 1 }}
            animate={{ opacity: 0 }}
            transition={
              m.reduced
                ? { duration: 0, delay: m.ms(m.tokens.wash.duration) / 1000 }
                : m.tween('wash')
            }
          />
        ) : null}
        <header className={cn('flex min-w-0 items-center gap-2 text-ink-fg-3', micro)}>
          <span className="inline-flex shrink-0 items-center gap-1 rounded-[5px] bg-ink-fg/[0.06] px-1.5 py-0.5 text-ink-fg-2">
            <KindIcon size={11} />
            {t(`decisions.kind.${card.kind}`)}
          </span>
          <span className="min-w-0 flex-1 truncate">
            {[
              card.source.matterTitle,
              compact ? '' : card.source.via,
              agoText(ctx, card.source.sinceMs, now)
            ]
              .filter((part) => part !== '')
              .join(' · ')}
          </span>
          {washKey ? (
            <span className="shrink-0 text-ai">{t('decisions.deck.card.updated')}</span>
          ) : null}
        </header>

        <h3 className={cn('font-semibold text-ink-fg', headingSize)}>{card.title}</h3>

        {compact ? (
          <p className={cn('mt-1 truncate text-ink-fg-2', micro)}>
            {armedInline ? (
              <span className="mr-1.5 font-medium text-coral" data-arm-line="">
                {t('decisions.deck.card.armedBadge')}
              </span>
            ) : null}
            {card.kind === 'send' && drafts.length
              ? recipientLine(ctx, drafts)
              : card.outputs?.length
                ? t('decisions.deck.card.outputsShort', { count: card.outputs.length })
                : card.context[0]}
          </p>
        ) : (
          <>
            <div className={cn('mt-1 space-y-0.5 text-ink-fg-2', meta)}>
              {card.context.map((line, i) => (
                <p key={`${i}/${line}`}>{line}</p>
              ))}
            </div>
            {!sourcesInBody && card.links.length > 0 ? (
              <div className="mt-2">
                <LinkChips links={card.links} onOpen={openLink} />
              </div>
            ) : null}
          </>
        )}

        {!compact ? (
          <div
            ref={bodyRef}
            className={cn(
              'dk-scroll mt-3 min-h-0 flex-1 space-y-2 overflow-y-auto',
              // 让出「还没发出」那一行的高度，正文最后几行滚得出来
              armed && 'pb-10'
            )}
          >
            {askBlock}
            {card.why && !stale && primary && (body === null || card.kind === 'approve') ? (
              <p className={cn('text-ink-fg-2', meta)}>
                <span className="text-ink-fg-3">
                  {t('decisions.deck.card.why', { label: labelOfOption(primary) })}
                </span>
                {card.why}
              </p>
            ) : null}
            {body}
            {sourcesInBody ? (
              <div>
                <p className={cn('mb-0.5 px-2 text-ink-fg-3', micro)}>
                  {t('decisions.deck.card.sources')}
                </p>
                <SourceRows links={card.links} onOpen={openLink} />
              </div>
            ) : null}
          </div>
        ) : (
          <div ref={bodyRef} className="dk-scroll min-h-0 flex-1 overflow-y-auto">
            {draftEditing && interactive && drafts.length === 1 ? (
              // 收件人已在上一行，这块地方全给正文
              <DraftInput
                draft={drafts[0]!}
                className={cn('mt-1 h-[calc(100%-4px)] min-h-[48px] px-2 py-1', micro)}
                onChange={(b) => onDraftChange?.(drafts[0]!.id, b)}
                onCancel={onCancelEdit}
              />
            ) : draftSummary && !ask ? (
              <p className={cn('mt-1 break-words text-ink-fg-3', micro)} data-draft-summary="">
                {draftSummary}
              </p>
            ) : null}
            {ask ? (
              <p className={cn('mt-1 line-clamp-2 text-ink-fg-1', micro)}>
                <span className="text-ink-fg-3">{t('decisions.deck.card.askReply')}</span>
                {ask.reply ?? t('decisions.deck.card.askPending')}
              </p>
            ) : null}
          </div>
        )}
      </motion.div>

      <div className={cn('relative shrink-0', compact ? 'mt-1.5' : 'mt-3')}>
        <div className={cn('absolute inset-x-0 bottom-full', compact ? 'mb-1' : 'mb-2')}>
          {armedInline ? null : armLine}
        </div>
        <div
          ref={rowRef}
          className={cn('flex items-center', compact ? 'flex-nowrap gap-1.5' : 'flex-wrap gap-2')}
          data-option-row=""
        >
          {primary ? (
            <OptionButton
              option={primary}
              primary
              badge={
                stale || compact || card.recommendedId !== primary.id
                  ? undefined
                  : t('decisions.deck.option.recommended')
              }
              label={<SwapLabel text={primaryLabel} />}
              keyHint={showKeys ? <Kbd shortcut="decisionsPrimary" className="ml-1.5" /> : null}
              pressed={activePress === primary.id}
              dimmed={activePress !== null && activePress !== primary.id}
              disabled={!interactive || rejudging}
              compact={compact}
              textClass={primaryTextClass}
              onPress={press(primary.id)}
              onPointerState={pointer(primary.id)}
            />
          ) : null}
          {visibleRest.map(({ option, n }) => (
            <OptionButton
              key={option.id}
              option={option}
              label={labelOfOption(option)}
              keyHint={showKeys ? <KeyHint>{String(n)}</KeyHint> : null}
              pressed={activePress === option.id}
              dimmed={
                (activePress !== null && activePress !== option.id) || armed || (stale && !armed)
              }
              disabled={!interactive || rejudging}
              compact={compact}
              textClass={compact ? meta : 'text-aux'}
              onPress={press(option.id)}
              onPointerState={pointer(option.id)}
              onHover={(over) => setHovered(over ? option.id : (h) => (h === option.id ? null : h))}
            />
          ))}
          {hasMore ? (
            <MoreMenu
              menuRef={moreRef}
              open={moreAllowed}
              disabled={!interactive || rejudging}
              dimmed={armed || stale}
              items={moreItems}
              showKeys={showKeys}
              onToggle={() => setMoreOpen((v) => !v)}
              onPick={(id) => {
                setMoreOpen(false)
                press(id)()
              }}
            />
          ) : null}
        </div>
        <div className={cn('flex items-center', compact ? 'mt-1.5 gap-1' : 'mt-2.5 gap-2')}>
          {input ?? <span className="flex-1" />}
          {exitRow}
        </div>
      </div>

      {/* 重新判断：短暂的过程，然后卡片更新或自动撤下 */}
      <AnimatePresence>
        {rejudging ? (
          <motion.div
            key="rejudge"
            className="absolute inset-0 z-20 grid place-items-center rounded-[inherit] bg-ink-2/70 dark:bg-ink-1/70"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={m.reduced ? m.fade : m.tween('arm')}
          >
            <AssistantMark
              state="checking"
              size={compact ? 22 : 32}
              label={t('decisions.deck.card.rejudging')}
            />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </article>
  )
}
