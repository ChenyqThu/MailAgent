import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { MessagePrimitive } from '@assistant-ui/react'

import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import { useKeymapPresence } from '@shared/hooks/useKeymapShortcut'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'

import { deckStep } from '../approvalKeyboard'

const DECK_TRANSITION_MS = 220
const DECK_TRANSITION_EASING = 'cubic-bezier(0.215, 0.61, 0.355, 1)'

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
  const prevPartIndexRef = useRef<number | null>(null)

  const [activeIndex, setActiveIndex] = useState(0)
  const maxIndex = Math.max(0, indices.length - 1)
  const safeIndex = Math.min(activeIndex, maxIndex)
  if (activeIndex !== safeIndex) {
    setActiveIndex(safeIndex)
  }

  const activePartIndex = indices[safeIndex] ?? indices[0] ?? 0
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
    const prev = prevPartIndexRef.current
    prevPartIndexRef.current = activePartIndex
    if (reduce || prev === null || prev === activePartIndex) return
    const direction = activePartIndex > prev ? 1 : -1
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
  }, [activePartIndex, reduce])

  if (indices.length === 0) return null

  const remainingBelow = Math.min(2, indices.length - 1)
  const canPrev = safeIndex > 0
  const canNext = safeIndex < maxIndex

  const goPrev = (): void => {
    setActiveIndex((prev) => Math.max(0, Math.min(prev, maxIndex) - 1))
  }
  const goNext = (): void => {
    setActiveIndex((prev) => Math.min(maxIndex, Math.min(prev, maxIndex) + 1))
  }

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
          {t('chat.approvalDeck.counter', {
            current: safeIndex + 1,
            total: indices.length
          })}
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
          <div
            aria-hidden="true"
            data-testid="approval-deck-ghost"
            className="pointer-events-none absolute inset-x-0 bottom-3 top-0 translate-y-3 scale-[0.97] rounded-[var(--r-card)] border border-ink-border-soft bg-ink-2/70"
          />
        )}
        {remainingBelow >= 1 && (
          <div
            aria-hidden="true"
            data-testid="approval-deck-ghost"
            className={cn(
              'pointer-events-none absolute inset-x-0 top-0 translate-y-1.5 scale-[0.985] rounded-[var(--r-card)] border border-ink-border-soft bg-ink-2/70',
              remainingBelow === 2 ? 'bottom-3' : 'bottom-1.5'
            )}
          />
        )}
        <div ref={activeCardRef} className="relative z-10 [&>*]:my-0">
          <MessagePrimitive.PartByIndex
            key={`approval-${activePartIndex}`}
            index={activePartIndex}
            components={partComponents}
          />
        </div>
      </div>
    </div>
  )
}
