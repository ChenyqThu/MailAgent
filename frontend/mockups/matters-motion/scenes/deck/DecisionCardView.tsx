// 一张决策卡的牌面（spec §6.5）。结构固定：来源行、问题标题、两三行背景和来源链接、
// 标为「推荐」的选项、其余选项、自由输入，以及「先问个问题」「改一下」「放一边」三个出口。
// 各类型的差异部分：发送草稿有草稿预览和收件人；审阅改动有逐项勾选；批准动作写明
// 「以后都这样」的适用范围。两种密度：full（「今天」页一栏）和 compact（托盘弹窗、迷你窗）。
//
// 牌面只负责「画」和把点击交出去；作答、待确认、撤销等状态在 store.ts。

import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import {
  BellRing,
  BookOpen,
  Calendar,
  Check,
  CircleCheck,
  Database,
  FileText,
  Globe,
  Lightbulb,
  ListChecks,
  Mail,
  MessageCircleQuestion,
  MessagesSquare,
  Monitor,
  Send,
  ShieldCheck,
  TriangleAlert
} from 'lucide-react'

import { cn } from '@shared/lib/cn'

import {
  DECISION_KIND_LABEL,
  type DecisionKind,
  type DecisionOption,
  type OutboundDraft,
  type SourceLink,
  formatAgo
} from '../../fixtures'
import { useLabMotion } from '../../lab'
import { AssistantMark } from '../../parts/AssistantMark'
import {
  type DeckCard,
  EXIT_ASK,
  EXIT_EDIT,
  EXIT_LATER,
  confirmLabel,
  orderedOptions,
  recipientLine
} from './model'
import type { EditMode } from './store'
import './deck.css'

export type CardDensity = 'full' | 'compact'

export interface DecisionCardViewProps {
  card: DeckCard
  /** 'full'：「今天」页一栏（约 600 px 宽）；'compact'：托盘弹窗 368 px、迷你窗 */
  density?: CardDensity
  /** 牌面固定高度（px）。缺省按内容自适应 */
  height?: number
  /** 是否可操作（前牌 true；后面的牌和飞出去的牌 false） */
  interactive?: boolean
  /** 待确认：主按钮换成「确认发送」，并写明收件人和渠道 */
  armed?: boolean
  /** 正在改：草稿、给助手的话、提问 */
  editing?: EditMode | null
  /** 正在重新判断（过期卡） */
  rejudging?: boolean
  /** 被按下的选项 id（键盘作答时由外部给出，用于第 1 拍） */
  pressed?: string | null
  /** 批量卡：展开逐封查看 */
  expanded?: boolean
  /** 审阅卡：逐项选择 */
  pickMode?: boolean
  /** 审阅卡：每项是否接受 */
  picks?: boolean[]
  /** 草稿（含改过的正文）；缺省取 card.drafts */
  drafts?: OutboundDraft[]
  /** 草稿是否改过 */
  draftEdited?: boolean
  /** 「先问个问题」：问题与回答 */
  ask?: { question: string; reply?: string }
  /** 助手刚更新过这张卡（重新判断之后）：每次变化高亮一次后淡出（wash 令牌） */
  washKey?: number
  /** 点选项、出口（ask / edit / later）、过期卡的 rejudge */
  onOption?(optionId: string): void
  /** 自由输入框获得焦点 */
  onFocusInput?(): void
  /** 提交自由输入 */
  onSubmitNote?(text: string): void
  /** 退出编辑（Esc） */
  onCancelEdit?(): void
  onDraftChange?(draftId: string, body: string): void
  onTogglePick?(index: number): void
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

const TOOL_ICON: Record<SourceLink['tool'], typeof Send> = {
  邮件: Mail,
  Teams: MessagesSquare,
  Notion: FileText,
  KOS: Database,
  Library: BookOpen,
  'Browser Use': Globe,
  'Computer Use': Monitor,
  日历: Calendar
}

function Kbd({ children, onAccent }: { children: React.ReactNode; onAccent?: boolean }) {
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
  option: DecisionOption
  primary?: boolean
  keyHint?: string
  label?: React.ReactNode
  badge?: string
  pressed: boolean
  dimmed: boolean
  disabled?: boolean
  compact: boolean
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
  onPress,
  onPointerState,
  onHover
}: OptionButtonProps): React.JSX.Element {
  const m = useLabMotion()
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
        compact ? 'h-7 px-2.5 text-meta' : 'h-8 px-3 text-aux',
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
        <span className="mr-1.5 rounded-[4px] bg-white/20 px-1 text-[10.5px] font-medium leading-4">
          {badge}
        </span>
      ) : null}
      {label ?? option.label}
      {keyHint ? <Kbd onAccent={primary}>{keyHint}</Kbd> : null}
    </motion.button>
  )
}

/** 主按钮的文字：待确认时原地换成「确认发送」（arm 令牌，标准曲线） */
function SwapLabel({ text }: { text: string }): React.JSX.Element {
  const m = useLabMotion()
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

function DraftPreview({
  draft,
  armed,
  editing,
  edited,
  clamp,
  onChange,
  onDone,
  onCancel
}: {
  draft: OutboundDraft
  armed: boolean
  editing: boolean
  edited: boolean
  clamp: boolean
  onChange?(body: string): void
  /** ⌘↵：改完，进入发送 */
  onDone?(): void
  onCancel?(): void
}): React.JSX.Element {
  const to =
    draft.channel === 'Teams'
      ? `Teams「${draft.conversation ?? '私聊'}」 · 回复 ${draft.to.join('、')}`
      : `发给 ${draft.to.join('、')}${draft.cc?.length ? ` · 抄送 ${draft.cc.join('、')}` : ''}`
  return (
    <div
      className={cn(
        'rounded-[var(--r-ctl)] border bg-ink-fg/[0.025] px-3 py-2.5',
        armed ? 'border-coral/55' : 'border-ink-border/45'
      )}
    >
      <div className="flex items-center gap-2 text-micro text-ink-fg-3">
        {draft.channel === 'Teams' ? <MessagesSquare size={12} /> : <Mail size={12} />}
        <span className="min-w-0 flex-1 truncate">{to}</span>
        {edited ? <span className="text-ink-fg-2">已改</span> : null}
        <span className={cn('shrink-0', armed ? 'font-medium text-coral' : 'text-ink-fg-3')}>
          {armed ? '还没发出' : '草稿'}
        </span>
      </div>
      {draft.subject ? (
        <p className="mt-1 truncate text-meta font-medium text-ink-fg-1">{draft.subject}</p>
      ) : null}
      {editing ? (
        <>
        <textarea
          className="mt-1.5 block h-[96px] w-full resize-none rounded-[6px] border border-ink-border/60 bg-ink-0/40 p-2 text-meta text-ink-fg outline-none focus:border-coral/70"
          defaultValue={draft.body}
          aria-label={`编辑给${draft.to.join('、')}的草稿`}
          onChange={(e) => onChange?.(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              onDone?.()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              onCancel?.()
            }
          }}
        />
        <p className="mt-1.5 flex items-center gap-1 text-micro text-ink-fg-3" data-draft-hint="">
          <Kbd>⌘↵</Kbd> 改完，进入待确认 · <Kbd>Esc</Kbd> 不改了
        </p>
        </>
      ) : (
        <p
          className={cn(
            'mt-1 whitespace-pre-line text-meta text-ink-fg-2',
            clamp && 'line-clamp-3'
          )}
        >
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
  card: DeckCard
  pickMode: boolean
  picks: boolean[]
  interactive: boolean
  onToggle?(i: number): void
}): React.JSX.Element {
  const m = useLabMotion()
  return (
    <ul className="divide-y divide-ink-border/30 rounded-[var(--r-ctl)] border border-ink-border/45">
      {(card.changes ?? []).map((c, i) => {
        const on = picks[i] ?? true
        return (
          <li key={c.field}>
            <button
              type="button"
              disabled={!pickMode || !interactive}
              onClick={() => onToggle?.(i)}
              className={cn(
                'flex w-full items-start gap-2.5 px-3 py-2 text-left text-meta',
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
                  on ? 'border-coral bg-coral text-accent-fg' : 'border-ink-border bg-transparent'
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

function SourceRows({ links }: { links: SourceLink[] }): React.JSX.Element {
  return (
    <ul className="space-y-1">
      {links.map((l) => {
        const Icon = TOOL_ICON[l.tool]
        return (
          <li key={l.href}>
            <a
              href={l.href}
              onClick={(e) => e.preventDefault()}
              title="原型里不打开链接"
              className="flex items-center gap-2 rounded-[6px] px-2 py-1.5 text-meta text-ink-fg-2 hover:bg-ink-fg/[0.04] hover:text-ink-fg"
            >
              <Icon size={13} className="shrink-0 text-ink-fg-3" />
              <span className="truncate">{l.label}</span>
            </a>
          </li>
        )
      })}
    </ul>
  )
}

function LinkChips({ links, max }: { links: SourceLink[]; max?: number }): React.JSX.Element {
  const shown = max === undefined ? links : links.slice(0, max)
  return (
    <div className="flex min-w-0 flex-wrap gap-1.5">
      {shown.map((l) => {
        const Icon = TOOL_ICON[l.tool]
        return (
          <a
            key={l.href}
            href={l.href}
            onClick={(e) => e.preventDefault()}
            title="原型里不打开链接"
            className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-full border border-ink-border/45 px-2 text-micro text-ink-fg-2 hover:text-ink-fg"
          >
            <Icon size={11} className="shrink-0 text-ink-fg-3" />
            <span className="truncate">{l.label}</span>
          </a>
        )
      })}
    </div>
  )
}

// ── 牌面 ──────────────────────────────────────────────────────────────────

export function DecisionCardView({
  card,
  density = 'full',
  height,
  interactive = false,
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
  onFocusInput,
  onSubmitNote,
  onCancelEdit,
  onDraftChange,
  onTogglePick,
  className
}: DecisionCardViewProps): React.JSX.Element {
  const m = useLabMotion()
  const compact = density === 'compact'
  const [pointerPressed, setPointerPressed] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)

  const KindIcon = KIND_ICON[card.kind]
  const drafts = draftsProp ?? card.drafts ?? []
  const stale = Boolean(card.stale)
  const options = orderedOptions(card)
  const primary = options[0]!
  const rest = options.slice(1)
  const pickList = picks ?? (card.changes ?? []).map(() => true)
  const pickedCount = pickList.filter(Boolean).length
  const activePress = pointerPressed ?? pressed
  const inputMode: EditMode | null = editing === 'ask' || editing === 'note' ? editing : null
  const draftEditing = editing === 'draft'

  // E / 「先问个问题」：把焦点放进输入框；Esc 由输入框自己处理
  useEffect(() => {
    if (!interactive) return
    if (inputMode) inputRef.current?.focus({ preventScroll: true })
    if (draftEditing) {
      const scroller = bodyRef.current
      const ta = scroller?.querySelector('textarea')
      ta?.focus({ preventScroll: true })
      // 草稿在可滚动的中段里，把输入框和下面的提示行露出来
      const hint = scroller?.querySelector('[data-draft-hint]')
      if (scroller && hint) {
        const over = hint.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom
        if (over > 0) scroller.scrollTop += over + 12
      }
    }
  }, [inputMode, draftEditing, interactive])

  const primaryLabel = stale
    ? primary.label
    : armed
      ? confirmLabel(drafts)
      : card.kind === 'review' && pickedCount < pickList.length
        ? `接受所选 ${pickedCount} 项`
        : primary.label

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

  // 改完草稿（⌘↵）：退出编辑，按主按钮进入待确认
  const finishDraft = (): void => {
    onCancelEdit?.()
    onOption?.(primary.id)
  }

  const placeholder =
    inputMode === 'ask'
      ? '想先问助手什么，回车发出'
      : card.outbound
        ? '或者告诉助手怎么改，回车交给助手'
        : '或者写一句给助手的话，回车交给助手'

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
          clamp={!draftEditing}
          onChange={(b) => onDraftChange?.(drafts[0]!.id, b)}
          onDone={finishDraft}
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
                clamp={false}
                onChange={(b) => onDraftChange?.(d.id, b)}
                onDone={finishDraft}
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
                <li key={d.id} className="flex items-center gap-2 px-3 py-2 text-meta">
                  <Mail size={12} className="shrink-0 text-ink-fg-3" />
                  <span className="w-14 shrink-0 text-ink-fg">{d.to.join('、')}</span>
                  <span className="min-w-0 flex-1 truncate text-ink-fg-2">{d.subject}</span>
                  <span
                    className={cn('shrink-0 text-micro', armed ? 'text-coral' : 'text-ink-fg-3')}
                  >
                    {armed ? '还没发出' : '草稿'}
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
          'rounded-[var(--r-ctl)] border px-3 py-2.5 text-meta',
          lit ? 'border-coral/55 bg-coral/[0.06]' : 'border-ink-border/45 bg-ink-fg/[0.02]'
        )}
      >
        <p className="text-ink-fg-3">选「以后都这样」会生成一条规则：</p>
        <p className="mt-0.5 text-ink-fg-1">{card.ruleScope}</p>
      </div>
    )
  }
  const sourcesInBody = !compact && body === null

  const askBlock = ask ? (
    <div className="rounded-[var(--r-ctl)] bg-ink-fg/[0.035] px-3 py-2 text-meta">
      <p className="text-ink-fg-2">
        <span className="text-ink-fg-3">问：</span>
        {ask.question}
      </p>
      <p className={cn('mt-1', ask.reply ? 'text-ink-fg' : 'text-ink-fg-3')}>
        <span className="text-ink-fg-3">助手：</span>
        {ask.reply ?? '正在看……'}
      </p>
    </div>
  ) : null

  // 待确认那一行：收件人和渠道，写明「还没发出」
  const armLine = (
    <AnimatePresence initial={false}>
      {armed ? (
        <motion.div
          key="arm"
          initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, transition: m.reduced ? m.fade : m.tween('arm') }}
          transition={m.reduced ? m.fade : m.tween('arm')}
          className={cn(
            'flex items-center gap-2 rounded-[var(--r-ctl)] bg-coral/[0.12] text-ink-fg-1',
            compact ? 'px-2 py-1 text-micro' : 'px-2.5 py-1.5 text-meta'
          )}
        >
          <span className="shrink-0 font-medium text-coral">还没发出</span>
          <span className="min-w-0 flex-1 truncate">{recipientLine(drafts)}</span>
          {!compact ? (
            <span className="shrink-0 text-ink-fg-3">
              <kbd className="font-mono">↵</kbd> 确认 · <kbd className="font-mono">Esc</kbd> 退回
            </span>
          ) : null}
        </motion.div>
      ) : null}
    </AnimatePresence>
  )

  const exits = (
    <div className={cn('flex shrink-0 items-center', compact ? 'gap-0.5' : 'gap-1')}>
      {[
        { o: EXIT_ASK, k: undefined },
        { o: EXIT_EDIT, k: 'E' },
        { o: EXIT_LATER, k: 'S' }
      ].map(({ o, k }) => (
        <button
          key={o.id}
          type="button"
          data-option={o.id}
          disabled={!interactive || rejudging}
          onClick={press(
            o.id === 'later' ? (card.options.find((x) => x.id === 'later')?.id ?? 'later') : o.id
          )}
          className={cn(
            'inline-flex items-center whitespace-nowrap rounded-[6px] text-ink-fg-2',
            compact ? 'h-6 px-1.5 text-micro' : 'h-7 px-2 text-meta',
            interactive && 'hover:bg-ink-fg/[0.06] hover:text-ink-fg',
            (o.id === 'ask' && inputMode === 'ask') ||
              (o.id === 'edit' && (inputMode === 'note' || draftEditing))
              ? 'bg-ink-fg/[0.06] text-ink-fg'
              : null
          )}
        >
          {o.label}
          {k && !compact ? <Kbd>{k}</Kbd> : null}
        </button>
      ))}
    </div>
  )

  const input = (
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
      aria-label="自由输入"
      className={cn(
        'min-w-0 flex-1 rounded-[var(--r-ctl)] border bg-ink-fg/[0.03] text-ink-fg outline-none placeholder:text-ink-fg-3',
        compact ? 'h-6 px-2 text-micro' : 'h-8 px-2.5 text-meta',
        inputMode ? 'border-coral/60' : 'border-ink-border/45 focus:border-coral/60'
      )}
    />
  )

  return (
    <article
      className={cn(
        'dk-card relative flex flex-col overflow-hidden rounded-[var(--r-card)] border',
        'border-ink-border/70 bg-ink-3 dark:border-ink-border/45 dark:bg-ink-2',
        compact ? 'p-3' : 'px-4 pb-3.5 pt-3.5',
        className
      )}
      style={height ? { height } : undefined}
      data-card={card.id}
      data-armed={armed ? 'true' : undefined}
      data-stale={stale ? 'true' : undefined}
      aria-label={card.question}
    >
      {/* 待确认：整张牌一圈强调色描边，一眼看出「还没发」 */}
      <motion.span
        aria-hidden
        className="pointer-events-none absolute inset-0 z-10 rounded-[inherit] shadow-[inset_0_0_0_1.5px_rgb(var(--c-accent))]"
        initial={false}
        animate={{ opacity: armed ? 1 : 0 }}
        transition={m.reduced ? m.fade : m.tween('arm')}
      />

      {stale ? (
        <div
          className={cn(
            'mb-2.5 flex gap-2 rounded-[var(--r-ctl)] bg-warn/[0.12] text-ink-fg-1',
            compact ? '-mx-1 -mt-1 px-2 py-1.5 text-micro' : '-mx-1 -mt-1 px-2.5 py-2 text-meta'
          )}
        >
          <TriangleAlert size={compact ? 12 : 14} className="mt-px shrink-0 text-warn" />
          <div className="min-w-0">
            <p className={cn('font-medium text-ink-fg', compact && 'truncate')}>
              {card.stale!.reason}
            </p>
            {!compact ? <p className="text-ink-fg-2">{card.stale!.basis}</p> : null}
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
        <header className="flex min-w-0 items-center gap-2 text-micro text-ink-fg-3">
          <span className="inline-flex shrink-0 items-center gap-1 rounded-[5px] bg-ink-fg/[0.06] px-1.5 py-0.5 text-ink-fg-2">
            <KindIcon size={11} />
            {DECISION_KIND_LABEL[card.kind]}
          </span>
          <span className="min-w-0 flex-1 truncate">
            {card.source.matter} · {compact ? '' : `${card.source.via} · `}
            {formatAgo(card.source.minutesAgo)}
          </span>
          {washKey ? <span className="shrink-0 text-ai">助手更新 · 刚刚</span> : null}
        </header>

        <h3
          className={cn(
            'font-semibold text-ink-fg',
            compact ? 'mt-1.5 line-clamp-2 text-aux' : 'mt-2 text-[16px] leading-[24px]'
          )}
        >
          {card.question}
        </h3>

        {compact ? (
          <p className="mt-1 truncate text-micro text-ink-fg-2">
            {card.kind === 'send' && drafts.length ? recipientLine(drafts) : card.context[0]}
          </p>
        ) : (
          <>
            <div className="mt-1 space-y-0.5 text-meta text-ink-fg-2">
              {card.context.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
            {!sourcesInBody ? (
              <div className="mt-2">
                <LinkChips links={card.links} />
              </div>
            ) : null}
          </>
        )}

        {!compact ? (
          <div ref={bodyRef} className="dk-scroll mt-3 min-h-0 flex-1 space-y-2 overflow-y-auto">
            {askBlock}
            {card.why && !stale && (body === null || card.kind === 'approve') ? (
              <p className="text-meta text-ink-fg-2">
                <span className="text-ink-fg-3">为什么推荐「{primary.label}」：</span>
                {card.why}
              </p>
            ) : null}
            {body}
            {sourcesInBody ? (
              <div>
                <p className="mb-0.5 px-2 text-micro text-ink-fg-3">来源</p>
                <SourceRows links={card.links} />
              </div>
            ) : null}
          </div>
        ) : (
          <div className="min-h-0 flex-1">
            {ask ? (
              <p className="mt-1 line-clamp-2 text-micro text-ink-fg-1">
                <span className="text-ink-fg-3">助手：</span>
                {ask.reply ?? '正在看……'}
              </p>
            ) : null}
          </div>
        )}
      </motion.div>

      <div className={cn('relative shrink-0', compact ? 'mt-1.5' : 'mt-3')}>
        <div className={cn('absolute inset-x-0 bottom-full', compact ? 'mb-1' : 'mb-2')}>
          {armLine}
        </div>
        <div className={cn('flex flex-wrap items-center', compact ? 'gap-1.5' : 'gap-2')}>
          <OptionButton
            option={primary}
            primary
            badge={stale ? undefined : '推荐'}
            label={<SwapLabel text={primaryLabel} />}
            keyHint="↵"
            pressed={activePress === primary.id}
            dimmed={activePress !== null && activePress !== primary.id}
            disabled={!interactive || rejudging}
            compact={compact}
            onPress={press(primary.id)}
            onPointerState={pointer(primary.id)}
          />
          {rest.map((o, i) => (
            <OptionButton
              key={o.id}
              option={o}
              keyHint={String(i + 2)}
              label={
                card.kind === 'review' && o.id === 'pick' && pickMode
                  ? '完成选择'
                  : card.kind === 'send' && o.id === 'one-by-one' && expanded
                    ? '收起'
                    : undefined
              }
              pressed={activePress === o.id}
              dimmed={(activePress !== null && activePress !== o.id) || armed || (stale && !armed)}
              disabled={!interactive || rejudging}
              compact={compact}
              onPress={press(o.id)}
              onPointerState={pointer(o.id)}
              onHover={(over) => setHovered(over ? o.id : (h) => (h === o.id ? null : h))}
            />
          ))}
        </div>
        <div className={cn('flex items-center', compact ? 'mt-1.5 gap-1' : 'mt-2.5 gap-2')}>
          {compact ? inputMode ? input : <span className="flex-1" /> : input}
          {exits}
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
            <AssistantMark state="checking" size={compact ? 22 : 32} label="助手正在重新判断" />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </article>
  )
}
