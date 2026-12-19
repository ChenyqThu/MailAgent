// 简报条：「今天」页最上面的一条。收起是一行（助手标记 + 一句话），展开是简报正文。
// 两种内容：晨间简报（今天最重要的三件事、等待回答的决策、今天的会议、昨天助手完成的事）和
// 补课（离开期间的新事，入口是「逐张过」）。
//
// 受控：expanded（展开）、revealed（按段显现是否已经结束或被跳过）、playKey（变化即重播显现）都可以由外部控制和监听。
// 动效：
//   - 展开和收起：panel 弹簧。背景层单独做 layout 动画（transform），正文淡入淡出（收起时先淡出，再收高度）；
//     下面的内容要被平滑推开，把它们放进 <BriefingPushDown>，并让简报条和它们处在同一个 <LayoutGroup> 里。
//   - 正文按段显现：<Reveal>，取 reveal 令牌；点击、按键、滚动立即全部显示。
//   - 减少动效：背景和下方内容直接到位，正文 120 ms 淡入淡出，按段显现换成一次显示。
//
//   <LayoutGroup>
//     <BriefingBar kind="morning" briefing={MORNING_BRIEFING} onAction={…} />
//     <BriefingPushDown>…今天的其余内容…</BriefingPushDown>
//   </LayoutGroup>

import { AnimatePresence, motion } from 'motion/react'
import { ArrowRight, Check, ChevronDown, History, Sunrise } from 'lucide-react'

import { cn } from '@shared/lib/cn'

import { formatAgo, matterById } from '../../fixtures'
import type { Briefing, CatchUp, CatchUpItem, MeetingPrep } from '../../fixtures'
import { useLabMotion } from '../../lab'
import { AssistantMark, MarkLabel } from '../../parts/AssistantMark'
import { Reveal, RevealSegment } from './Reveal'
import { Chip, PressButton } from './ui'
import { useControllable } from './useControllable'
import { useState } from 'react'

export type BriefingAction =
  /** 点了某件事的「下一步」按钮 */
  | { type: 'next-step'; itemId: string; decisionId?: string }
  /** 点了「逐张过」：按顺序过决策卡 */
  | { type: 'review-decisions'; source: 'morning' | 'catchup'; count: number }
  /** 点了某场会议 */
  | { type: 'open-meeting'; meetingId: string }
  /** 点了补课里的某一条 */
  | { type: 'open-item'; itemId: string; decisionId?: string }

export type RevealEndReason = 'finished' | 'skipped'

export type BriefingContent =
  | { kind: 'morning'; briefing: Briefing }
  | { kind: 'catchup'; catchUp: CatchUp }

interface BriefingBarOwnProps {
  /** 受控：是否展开 */
  expanded?: boolean
  /** 非受控时的初始展开状态，缺省收起 */
  defaultExpanded?: boolean
  onExpandedChange?: (expanded: boolean) => void
  /** 受控：按段显现是否已经结束（播完或被跳过）。为 true 时展开直接显示全文，不再播放 */
  revealed?: boolean
  /** 显现结束时调用：finished 播完，skipped 被用户跳过。受控时由外部把 revealed 改成 true */
  onRevealedChange?: (revealed: boolean, reason: RevealEndReason) => void
  /** 变化即重播显现（非受控时同时把「已显现」清零；受控时请同时把 revealed 改回 false） */
  playKey?: number
  onAction?: (action: BriefingAction) => void
  /**
   * 覆盖「需要我」的计数（标记上的数字和「逐张过」的张数）。组合页里应当从牌堆取，
   * 和牌堆、顶部状态句说同一个数；缺省按简报内容算。
   */
  count?: number
  /**
   * 不画助手标记，换成一个简报图标。页面顶部已经有全局的助手标记时用，免得同一个计数出现两遍。
   */
  hideMark?: boolean
  className?: string
}

export type BriefingBarProps = BriefingBarOwnProps & BriefingContent

const SURFACE = '[--am-cutout:rgb(var(--ink-3))] dark:[--am-cutout:rgb(var(--ink-2))]'

export function BriefingBar(props: BriefingBarProps): React.JSX.Element {
  const m = useLabMotion()
  const {
    expanded: expandedProp,
    defaultExpanded = false,
    onExpandedChange,
    revealed: revealedProp,
    onRevealedChange,
    playKey = 0,
    onAction,
    count,
    hideMark = false,
    className
  } = props
  const [expanded, setExpanded] = useControllable(expandedProp, defaultExpanded, onExpandedChange)

  // 非受控的「已显现」带上 playKey：重播时自动失效
  const [innerRevealed, setInnerRevealed] = useState<{ key: number; revealed: boolean }>({
    key: playKey,
    revealed: false
  })
  const revealed = revealedProp ?? (innerRevealed.key === playKey && innerRevealed.revealed)
  const endReveal = (reason: RevealEndReason): void => {
    setInnerRevealed({ key: playKey, revealed: true })
    onRevealedChange?.(true, reason)
  }

  const isMorning = props.kind === 'morning'
  const label = isMorning
    ? props.briefing.headline
    : `离开期间有 ${props.catchUp.items.length} 件新事`
  const meta = isMorning ? props.briefing.date : props.catchUp.away
  const needMe =
    count ??
    (isMorning ? props.briefing.top.length : props.catchUp.items.filter((i) => i.decisionId).length)
  const reviewCount = count ?? (isMorning ? props.briefing.pendingDecisions : needMe)

  const toggle = (): void => setExpanded(!expanded)
  const t = m.reduced ? m.instant : m.spring('panel')

  return (
    <section
      aria-label={isMorning ? '晨间简报' : '补课'}
      className={cn('relative', SURFACE, className)}
      data-briefing={props.kind}
      data-expanded={expanded ? 'true' : 'false'}
      data-revealed={revealed ? 'true' : 'false'}
    >
      {/* 背景层：只有它做 layout 动画（transform + 圆角修正），文字不会被拉伸 */}
      <motion.div
        layout
        transition={t}
        style={{ borderRadius: 12 }}
        className="pointer-events-none absolute inset-0 border border-ink-border/60 bg-ink-3 shadow-[0_1px_2px_rgb(0_0_0/0.06)] dark:border-ink-border/40 dark:bg-ink-2"
      />

      <div className="relative flex min-h-[48px] items-center gap-2 pl-1 pr-2">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={expanded}
          aria-label={expanded ? '收起简报' : '展开简报'}
          className="rh-focus rh-focus-inset flex h-12 min-w-0 flex-1 items-center gap-3 rounded-[var(--r-card)] px-3 text-left"
        >
          {hideMark ? (
            <span className="flex min-w-0 items-center gap-2">
              <span className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full bg-ink-4/70 text-ink-fg-1">
                {isMorning ? <Sunrise size={13} aria-hidden /> : <History size={13} aria-hidden />}
              </span>
              <MarkLabel text={label} size={22} tone="strong" />
            </span>
          ) : (
            <AssistantMark
              state={needMe > 0 ? 'waiting' : 'resting'}
              size={22}
              count={needMe}
              label={label}
            />
          )}
          <span className="ml-auto shrink-0 text-meta text-ink-fg-3">{meta}</span>
        </button>
        {!isMorning ? (
          <PressButton
            tone="cta"
            size="sm"
            onClick={() =>
              onAction?.({ type: 'review-decisions', source: 'catchup', count: reviewCount })
            }
          >
            逐张过
          </PressButton>
        ) : null}
        <button
          type="button"
          onClick={toggle}
          aria-label={expanded ? '收起简报' : '展开简报'}
          tabIndex={-1}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-[var(--r-ctl)] text-ink-fg-2 hover:bg-ink-4/60 hover:text-ink-fg"
        >
          <motion.span
            className="grid place-items-center"
            animate={{ rotate: expanded ? 180 : 0 }}
            transition={t === m.instant ? m.instant : m.spring('swap')}
          >
            <ChevronDown size={16} />
          </motion.span>
        </button>
      </div>

      {/* 正文：收起时先淡出（仍占着位置），淡出完才收高度——否则下面的内容上来时会和还没褪掉的文字叠在一起 */}
      <AnimatePresence initial={false}>
        {expanded ? (
          <motion.div
            key="body"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={m.fade}
            className="relative px-4 pb-4 pt-1"
          >
            <Reveal
              playKey={playKey}
              disabled={revealed}
              onComplete={() => endReveal('finished')}
              onSkip={() => endReveal('skipped')}
            >
              {props.kind === 'morning' ? (
                <MorningBody briefing={props.briefing} onAction={onAction} />
              ) : (
                <CatchUpBody catchUp={props.catchUp} onAction={onAction} />
              )}
            </Reveal>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </section>
  )
}

/**
 * 简报条下面的内容：包在这里面，简报展开收起时会被平滑推开（只用 transform）。
 * 需要和 BriefingBar 处在同一个 <LayoutGroup> 里。
 */
export function BriefingPushDown({
  className,
  children
}: {
  className?: string
  children?: React.ReactNode
}): React.JSX.Element {
  const m = useLabMotion()
  return (
    <motion.div
      layout="position"
      transition={m.reduced ? m.instant : m.spring('panel')}
      className={className}
    >
      {children}
    </motion.div>
  )
}

// ── 正文 ──────────────────────────────────────────────────────────────

/** 小节标题。不单独成段：和这一节的第一段一起显现，少一拍。 */
function SectionLabel({
  first = false,
  children
}: {
  first?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <h3 className={cn('mb-1 text-micro font-medium text-ink-fg-3', first ? 'mt-1' : 'mt-4')}>
      {children}
    </h3>
  )
}

function matterName(id: string | undefined): string {
  return id ? (matterById(id)?.title ?? '') : ''
}

const MEETING_STATE: Record<MeetingPrep['state'], { label: string; tone: 'ok' | 'warn' | 'fail' }> =
  {
    ready: { label: '已准备', tone: 'ok' },
    preparing: { label: '准备中', tone: 'warn' },
    missing: { label: '缺材料', tone: 'fail' }
  }

function MorningBody({
  briefing,
  onAction
}: {
  briefing: Briefing
  onAction?: (a: BriefingAction) => void
}): React.JSX.Element {
  return (
    <div>
      {briefing.top.map((item, i) => (
        <RevealSegment key={item.id}>
          {i === 0 ? <SectionLabel first>今天最重要的三件事</SectionLabel> : null}
          <div className="flex items-start gap-3 py-2">
            <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-ink-4/70 text-micro font-medium tabular-nums text-ink-fg-1">
              {i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-aux font-medium text-ink-fg">{item.title}</p>
              <p className="mt-0.5 text-meta text-ink-fg-2">
                {item.why}
                <span className="text-ink-fg-3"> · {matterName(item.matterId)}</span>
              </p>
            </div>
            <PressButton
              tone="ghost"
              size="sm"
              className="mt-0.5 max-w-[190px]"
              onClick={() =>
                onAction?.({ type: 'next-step', itemId: item.id, decisionId: item.decisionId })
              }
            >
              <span className="truncate">{item.nextStep}</span>
              <ArrowRight size={12} className="shrink-0" />
            </PressButton>
          </div>
        </RevealSegment>
      ))}

      <RevealSegment className="mt-2 flex items-center gap-3 rounded-[var(--r-ctl)] bg-ink-1 px-3 py-2 dark:bg-ink-0/60">
        <p className="min-w-0 flex-1 text-meta text-ink-fg-1">
          <span className="font-medium tabular-nums text-ink-fg">{briefing.pendingDecisions}</span>{' '}
          张决策卡在等回答
        </p>
        <PressButton
          tone="cta"
          size="sm"
          onClick={() =>
            onAction?.({
              type: 'review-decisions',
              source: 'morning',
              count: briefing.pendingDecisions
            })
          }
        >
          逐张过
        </PressButton>
      </RevealSegment>

      {briefing.meetings.map((mt, i) => {
        const st = MEETING_STATE[mt.state]
        return (
          <RevealSegment key={mt.id}>
            {i === 0 ? <SectionLabel>今天的会议</SectionLabel> : null}
            <div className="flex items-baseline gap-3 py-1.5">
              <span className="w-10 shrink-0 font-mono text-meta tabular-nums text-ink-fg-2">
                {mt.time}
              </span>
              <button
                type="button"
                onClick={() => onAction?.({ type: 'open-meeting', meetingId: mt.id })}
                className="rh-focus min-w-0 flex-1 rounded-[4px] text-left"
              >
                <span className="text-aux text-ink-fg">{mt.title}</span>
                <span className="ml-2 text-meta text-ink-fg-3">{mt.prep}</span>
              </button>
              <Chip tone={st.tone}>{st.label}</Chip>
            </div>
          </RevealSegment>
        )
      })}

      {briefing.yesterday.map((y, i) => (
        <RevealSegment key={y.id}>
          {i === 0 ? <SectionLabel>昨天助手完成的事</SectionLabel> : null}
          <div className="flex items-start gap-2.5 py-1">
            <Check size={13} className="mt-[3px] shrink-0 text-ok" />
            <p className="text-meta text-ink-fg-1">{y.text}</p>
          </div>
        </RevealSegment>
      ))}
    </div>
  )
}

const CATCHUP_KIND: Record<
  CatchUpItem['kind'],
  { label: string; tone: 'accent' | 'neutral' | 'ok' }
> = {
  decision: { label: '待决策', tone: 'accent' },
  message: { label: '新消息', tone: 'neutral' },
  update: { label: '有更新', tone: 'neutral' },
  done: { label: '已完成', tone: 'ok' }
}

function CatchUpBody({
  catchUp,
  onAction
}: {
  catchUp: CatchUp
  onAction?: (a: BriefingAction) => void
}): React.JSX.Element {
  const needMe = catchUp.items.filter((i) => i.decisionId).length
  return (
    <div>
      {catchUp.items.map((it, i) => {
        const k = CATCHUP_KIND[it.kind]
        return (
          <RevealSegment key={it.id}>
            {i === 0 ? <SectionLabel first>{catchUp.away}，期间发生的事</SectionLabel> : null}
            <button
              type="button"
              onClick={() =>
                onAction?.({ type: 'open-item', itemId: it.id, decisionId: it.decisionId })
              }
              className="rh-focus my-1.5 flex w-full items-start gap-3 rounded-[6px] text-left"
            >
              <Chip tone={k.tone} className="mt-0.5 w-[46px] justify-center">
                {k.label}
              </Chip>
              <span className="min-w-0 flex-1">
                <span className="block text-aux text-ink-fg">{it.title}</span>
                <span className="mt-0.5 block text-meta text-ink-fg-2">
                  {it.detail}
                  <span className="text-ink-fg-3">
                    {' '}
                    · {matterName(it.matterId)} · {formatAgo(it.minutesAgo)}
                  </span>
                </span>
              </span>
            </button>
          </RevealSegment>
        )
      })}
      <RevealSegment className="mt-2 flex items-center gap-3 rounded-[var(--r-ctl)] bg-ink-1 px-3 py-2 dark:bg-ink-0/60">
        <p className="min-w-0 flex-1 text-meta text-ink-fg-1">
          其中 <span className="font-medium tabular-nums text-ink-fg">{needMe}</span> 件需要我回答
        </p>
        <PressButton
          tone="cta"
          size="sm"
          onClick={() => onAction?.({ type: 'review-decisions', source: 'catchup', count: needMe })}
        >
          逐张过
        </PressButton>
      </RevealSegment>
    </div>
  )
}
