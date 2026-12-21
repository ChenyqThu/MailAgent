import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { motion } from 'motion/react'
import { MessagePrimitive } from '@assistant-ui/react'

import { CountSwap } from '@shared/agent-activity/CountSwap'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import { useKeymapPresence } from '@shared/hooks/useKeymapShortcut'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import {
  MOTION_CURVES,
  MOTION_TOKEN_CURVE,
  MOTION_TOKENS,
  SPRING_LAYOUT
} from '@shared/lib/motion-tokens'

import { deckStep } from '../approvalKeyboard'

const DECK_TRANSITION_MS = MOTION_TOKENS.morph.duration
const DECK_TRANSITION_EASING = MOTION_CURVES[MOTION_TOKEN_CURVE.morph].css

/** 牌堆三层的位置：0 是最上面能操作的那张，1、2 是垫在下面的两层。 */
const DECK_SLOTS = [
  { y: 0, scale: 1 },
  { y: 6, scale: 0.985 },
  { y: 12, scale: 0.97 }
] as const

export interface ApprovalDeckProps {
  readonly indices: readonly number[]
  readonly partComponents: React.ComponentProps<typeof MessagePrimitive.Parts>['components']
}

/**
 * Stacked interactive deck for `>= 2` contiguous pending approval tool-call parts.
 * Keeps one approval card focused at a time with subtle depth cards peeking below,
 * auto-clamping as items resolve.
 */
export function ApprovalDeck({
  indices,
  partComponents
}: ApprovalDeckProps): React.JSX.Element | null {
  const { t } = useTranslation()
  const reduce = useReducedMotion()
  const deckRef = useRef<HTMLDivElement | null>(null)
  const activeCardRef = useRef<HTMLDivElement | null>(null)
  const prevRef = useRef<{ part: number; fills: number } | null>(null)

  // slot 是正在看的那张在牌堆里排第几，part 是它的片段序号。别的牌先结束时按 part 找回正在看的
  // 这张，不把它换掉；正在看的这张自己结束了，才留在原来的 slot 上由后面的牌补上来（fills 加一）。
  const [active, setActive] = useState(() => ({ slot: 0, part: indices[0] ?? 0, fills: 0 }))
  const maxIndex = Math.max(0, indices.length - 1)
  const kept = indices.indexOf(active.part)
  const safeIndex = kept >= 0 ? kept : Math.min(active.slot, maxIndex)
  const activePartIndex = indices[safeIndex] ?? indices[0] ?? 0
  if (active.slot !== safeIndex || active.part !== activePartIndex) {
    setActive({
      slot: safeIndex,
      part: activePartIndex,
      fills: active.fills + (kept >= 0 ? 0 : 1)
    })
  }

  useKeymapPresence(['approvalPrev', 'approvalNext'], indices.length > 1)

  // 翻到头时刚点的那个按钮会变成禁用，焦点停在上面就再也收不到 ← / →。
  useEffect(() => {
    const active = document.activeElement
    if (!(active instanceof HTMLButtonElement) || !active.disabled) return
    if (!deckRef.current?.contains(active)) return
    activeCardRef.current
      ?.querySelector<HTMLElement>('[data-approval-card]')
      ?.focus({ preventScroll: true })
  }, [activePartIndex])

  useLayoutEffect(() => {
    const prev = prevRef.current
    prevRef.current = { part: activePartIndex, fills: active.fills }
    if (reduce || prev === null || prev.part === activePartIndex) return
    // 补上来的牌一挂载就是不透明、可点的：它只有下面那段升上来的位移，不带翻牌的平移和变淡。
    if (prev.fills !== active.fills) return
    const direction = activePartIndex > prev.part ? 1 : -1
    const anim = activeCardRef.current?.animate?.(
      [
        { opacity: 0.65, transform: `translateX(${direction * 10}px) scale(0.99)` },
        { opacity: 1, transform: 'translateX(0) scale(1)' }
      ],
      { duration: DECK_TRANSITION_MS, easing: DECK_TRANSITION_EASING }
    )
    return (): void => {
      anim?.cancel?.()
    }
  }, [activePartIndex, active.fills, reduce])

  if (indices.length === 0) return null

  const remainingBelow = Math.min(2, indices.length - 1)
  const canPrev = safeIndex > 0
  const canNext = safeIndex < maxIndex
  // 一张审批结束后，剩下的每一层从更下面一层的位置升到自己的位置。
  const rise = !reduce && active.fills > 0

  const go = (delta: -1 | 1): void => {
    setActive((prev) => {
      const slot = Math.max(0, Math.min(maxIndex, prev.slot + delta))
      return { ...prev, slot, part: indices[slot] ?? prev.part }
    })
  }
  const goPrev = (): void => go(-1)
  const goNext = (): void => go(1)

  return (
    <div
      ref={deckRef}
      data-testid="approval-deck"
      className="my-1.5 min-w-0"
      onKeyDown={(event) => {
        const step = deckStep(event)
        if (step === null) return
        event.preventDefault()
        event.stopPropagation()
        if (step === -1) goPrev()
        else goNext()
      }}
    >
      <div className="mb-1.5 flex items-center justify-between gap-2 px-0.5">
        <span className="inline-flex items-center rounded-full bg-coral/15 px-2 py-0.5 text-aux font-medium tabular-nums text-coral">
          {/* 多包一层：外层是 flex，文字和数字直接放进去会各成一项，「 / 」两边的空格就没了。 */}
          <span>
            {t('chat.approvalDeck.counter', { current: safeIndex + 1, total: indices.length })
              .split(/(\d+)/)
              .map((piece, i) =>
                i % 2 === 1 ? <CountSwap key={i} value={Number(piece)} /> : piece
              )}
          </span>
        </span>
        <div className="flex items-center gap-1">
          <HoverTip portal text={t('chat.approvalDeck.prev')} shortcut="approvalPrev">
            <button
              type="button"
              onClick={goPrev}
              disabled={!canPrev}
              aria-label={t('chat.approvalDeck.prev')}
              className="grid size-6 place-items-center rounded-md border border-ink-border-soft bg-ink-2 text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronLeft size={14} strokeWidth={2} />
            </button>
          </HoverTip>
          <HoverTip portal text={t('chat.approvalDeck.next')} shortcut="approvalNext">
            <button
              type="button"
              onClick={goNext}
              disabled={!canNext}
              aria-label={t('chat.approvalDeck.next')}
              className="grid size-6 place-items-center rounded-md border border-ink-border-soft bg-ink-2 text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronRight size={14} strokeWidth={2} />
            </button>
          </HoverTip>
        </div>
      </div>

      <div
        className={cn(
          'relative',
          remainingBelow === 2 ? 'pb-3' : remainingBelow === 1 ? 'pb-1.5' : ''
        )}
      >
        {remainingBelow >= 2 && (
          <motion.div
            aria-hidden="true"
            data-testid="approval-deck-ghost"
            className="pointer-events-none absolute inset-x-0 bottom-3 top-0 rounded-[var(--r-card)] border border-ink-border-soft bg-ink-2/70"
            initial={false}
            animate={DECK_SLOTS[2]}
          />
        )}
        {/* 紧贴在下面的这一层和最上面那张按 fills 换 key：每补一次位，各自从更下面一层的位置
            重新升上来。最底下那层不用动：上面那层升走，它就露出来了。 */}
        {remainingBelow >= 1 && (
          <motion.div
            key={`ghost-${active.fills}`}
            aria-hidden="true"
            data-testid="approval-deck-ghost"
            className={cn(
              'pointer-events-none absolute inset-x-0 top-0 rounded-[var(--r-card)] border border-ink-border-soft bg-ink-2/70',
              remainingBelow === 2 ? 'bottom-3' : 'bottom-1.5'
            )}
            initial={rise ? DECK_SLOTS[2] : false}
            animate={DECK_SLOTS[1]}
            transition={SPRING_LAYOUT}
          />
        )}
        {/* 🔴 里面这个按片段序号取的 key 不能去掉：「批准」的 400 毫秒误触保护靠审批卡重新挂载才
            重新计时。换上来的牌必须是一次新的挂载，按钮出现的那一刻就是它能被点到的那一刻。 */}
        <motion.div
          key={`card-${active.fills}`}
          ref={activeCardRef}
          data-testid="approval-deck-active"
          className="relative z-10 [&>*]:my-0"
          initial={rise ? DECK_SLOTS[1] : false}
          animate={DECK_SLOTS[0]}
          transition={SPRING_LAYOUT}
        >
          <MessagePrimitive.PartByIndex
            key={`approval-${activePartIndex}`}
            index={activePartIndex}
            components={partComponents}
          />
        </motion.div>
      </div>
    </div>
  )
}
