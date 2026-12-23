import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight } from 'lucide-react'
import { MessagePrimitive, useAuiState } from '@assistant-ui/react'

import { cn } from '@shared/lib/cn'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { DUR, EASE_OUT_CSS, MOTION_TOKENS } from '@shared/lib/motion-tokens'
import { CollapsibleRegion } from '@shared/components/ui/collapsible'
import {
  deriveToolPhase,
  isToolPhaseSettled,
  isToolStopped
} from '@shared/assistant/runtime/toolPhase'
import { extractReasoningHeading } from '@shared/assistant/runtime/reasoningSummary'
import type { TurnStagePart } from '@shared/assistant/runtime/useTurnStage'
import { narrateToolCall, summarizeToolActions } from '@shared/assistant/tools/toolNarration'
import { ProcessTimelineContext } from './processTimelineContext'
import { settledDuration, useToolElapsed } from './useToolElapsed'

const MAX_LIVE_VISIBLE_STEPS = 3
/** 滚动窗口的滑动和幽灵层都取 base 档；WAAPI 跑不了弹簧，曲线取 EASE_OUT。 */
const FLIP_GLIDE_MS = DUR.base * 1000
const GHOST_CLEAR_MS = DUR.base * 1000
/** 回合结束收起前，每个可见步骤的淡出时长（fast 档） */
const STEP_EXIT_FADE_MS = DUR.fast * 1000

/** 第 index 个可见步骤的淡出延迟：按 deal 令牌错开，第 maxStagger 项起与前一项同时 */
function stepExitDelay(index: number): number {
  const { stagger, maxStagger } = MOTION_TOKENS.deal
  return Math.min(index, maxStagger - 1) * stagger
}

interface EvictedGhostState {
  readonly indices: readonly number[]
  readonly id: number
}

const EMPTY_GHOST: EvictedGhostState = { indices: [], id: 0 }

function indicesEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

/**
 * Rolling-window FLIP glide: when live steps overflow `MAX_LIVE_VISIBLE_STEPS` and a single step
 * is evicted from the front of the window, temporarily render it in a fading ghost layer above the
 * live list and WAAPI-glide the remaining steps upward from `translateY(h)` to `translateY(0)`.
 * Inactive on initial mount and under `prefers-reduced-motion`.
 */
function useRollingStepGlide(
  visibleIndices: readonly number[],
  hideOlderLiveSteps: boolean
): {
  readonly ghostIndices: readonly number[]
  readonly ghostRef: React.RefObject<HTMLDivElement | null>
  readonly glideRef: React.RefObject<HTMLDivElement | null>
} {
  const reduce = useReducedMotion()
  const ghostRef = useRef<HTMLDivElement | null>(null)
  const glideRef = useRef<HTMLDivElement | null>(null)

  const [prevVisible, setPrevVisible] = useState<readonly number[]>(visibleIndices)
  const [ghost, setGhost] = useState<EvictedGhostState>(EMPTY_GHOST)

  if (!indicesEqual(prevVisible, visibleIndices)) {
    const evicted =
      !reduce && hideOlderLiveSteps && prevVisible.length > 0 && visibleIndices.length > 0
        ? prevVisible.filter((idx) => !visibleIndices.includes(idx))
        : []
    setPrevVisible(visibleIndices)
    if (evicted.length === 1) {
      setGhost({ indices: evicted, id: ghost.id + 1 })
    } else if (ghost.indices.length > 0) {
      setGhost(EMPTY_GHOST)
    }
  } else if ((reduce || !hideOlderLiveSteps) && ghost.indices.length > 0) {
    setGhost(EMPTY_GHOST)
  }

  useLayoutEffect(() => {
    if (reduce || ghost.indices.length === 0) return
    const h = ghostRef.current?.offsetHeight || 28
    const anim = glideRef.current?.animate?.(
      [{ transform: `translateY(${h}px)` }, { transform: 'translateY(0)' }],
      { duration: FLIP_GLIDE_MS, easing: EASE_OUT_CSS }
    )
    const timer = window.setTimeout(() => {
      setGhost(EMPTY_GHOST)
    }, GHOST_CLEAR_MS)
    return (): void => {
      window.clearTimeout(timer)
      anim?.cancel?.()
    }
  }, [ghost, reduce])

  return {
    ghostIndices: reduce ? [] : ghost.indices,
    ghostRef,
    glideRef
  }
}

/** Leaf timer recording run duration silently while active and rendering only the static settled
 *  total so `TurnPresence` above stays the sole live stopwatch. */
function TurnProcessElapsed({
  live,
  title
}: {
  live: boolean
  title: string
}): React.JSX.Element | null {
  const { t, i18n } = useTranslation()
  const elapsed = useToolElapsed(live)
  if (live || elapsed === null) return null
  return (
    <span className="ml-1 shrink-0 text-aux tabular-nums text-ink-fg-3" title={title}>
      {t('chat.processTimeline.elapsed', { duration: settledDuration(elapsed, i18n.language) })}
    </span>
  )
}

function isPartRunning(part: TurnStagePart): boolean {
  if (part.type === 'reasoning') return part.status?.type === 'running'
  if (part.type === 'tool-call') {
    return !isToolStopped(part) && !isToolPhaseSettled(deriveToolPhase(part))
  }
  return false
}

function deriveLiveSummary(
  groupParts: readonly TurnStagePart[],
  t: ReturnType<typeof useTranslation>['t']
): string {
  for (let i = groupParts.length - 1; i >= 0; i -= 1) {
    const part = groupParts[i]
    if (!part) continue
    if (part.type === 'tool-call' && isPartRunning(part) && part.toolName) {
      return narrateToolCall(
        { toolName: part.toolName, args: part.args, argsText: part.argsText },
        t
      )
    }
    if (part.type === 'reasoning' && part.status?.type === 'running') {
      const heading = extractReasoningHeading(part.text)
      if (heading) return t('chat.turnNarration.thinkingHeading', { heading })
    }
  }
  return t('chat.processTimeline.running')
}

export interface TurnProcessGroupProps {
  readonly foldableIndices: readonly number[]
  readonly hasFollowingContent: boolean
  readonly partComponents: React.ComponentProps<typeof MessagePrimitive.Parts>['components']
}

/**
 * Borderless pre-answer process timeline combining interleaved reasoning, brief pre-tool
 * narration, superseded plan updates, and silent read/search tools as one indented list.
 * Expands while active (capped to latest 3 steps with FLIP rolling eviction) and auto-collapses
 * to a concise 1-line summary once final prose starts or the turn ends.
 *
 * 两种收起的节奏不同：回合结束时（后面没有正文）先让可见步骤按 deal 令牌逐个淡出，再收起；
 * 正文开始流式输出时照旧立即收起 —— 等淡出会推迟高度收起，正文会先被推下再弹回。
 * 减少动效时两种都立即收起。
 */
export function TurnProcessGroup({
  foldableIndices,
  hasFollowingContent,
  partComponents
}: TurnProcessGroupProps): React.JSX.Element {
  const { t } = useTranslation()
  const reduce = useReducedMotion()
  const contentId = useId()
  const parts = useAuiState((s) => s.message.parts) as readonly TurnStagePart[]
  const msgStatusType = useAuiState((s) => s.message.status?.type)

  const groupParts = useMemo(
    () =>
      foldableIndices
        .map((idx) => parts[idx])
        .filter((part): part is TurnStagePart => part !== undefined),
    [foldableIndices, parts]
  )

  const hasLivePart = groupParts.some(isPartRunning)
  const running = hasLivePart || (msgStatusType === 'running' && !hasFollowingContent)
  const settled = !running

  const [open, setOpen] = useState(!settled)
  const [prevSettled, setPrevSettled] = useState(settled)
  // 回合结束时的收起分两段：fading = 步骤逐个淡出、open 仍为真；计时结束进 faded 并收起。
  // faded 时步骤留在淡出终态，免得收起途中又放一遍入场动画；用户再展开时回到 none、重放入场。
  const [exitPhase, setExitPhase] = useState<'none' | 'fading' | 'faded'>('none')
  if (prevSettled !== settled) {
    setPrevSettled(settled)
    if (settled && open && !hasFollowingContent && !reduce) {
      setExitPhase('fading')
    } else {
      setExitPhase('none')
      setOpen(!settled)
    }
  } else if (exitPhase === 'fading' && (hasFollowingContent || reduce)) {
    // 淡出途中正文开始了（或切到减少动效）：不再等，立即收起。
    setExitPhase('faded')
    setOpen(false)
  }

  const [showAllLive, setShowAllLive] = useState(false)

  const liveSummary = deriveLiveSummary(groupParts, t)

  const settledSummary = useMemo(() => {
    const stopped = groupParts.some((part) => part.type === 'tool-call' && isToolStopped(part))
    const base = stopped
      ? t('chat.toolStep.statusStopped')
      : t('chat.processTimeline.settledSummary', { count: foldableIndices.length })
    const tools = summarizeToolActions(groupParts, t)
    return tools ? `${base} · ${tools}` : base
  }, [foldableIndices.length, groupParts, t])

  // 淡出和收起期间沿用运行时的窗口：否则回合一结束窗口就放开成全部步骤，先把列表撑高再收起。
  const stepsExiting = exitPhase !== 'none'
  const hideOlderLiveSteps =
    (running || stepsExiting) && foldableIndices.length > MAX_LIVE_VISIBLE_STEPS && !showAllLive
  const visibleIndices = useMemo(
    () =>
      hideOlderLiveSteps ? foldableIndices.slice(-MAX_LIVE_VISIBLE_STEPS) : foldableIndices,
    [foldableIndices, hideOlderLiveSteps]
  )

  const { ghostIndices, ghostRef, glideRef } = useRollingStepGlide(
    visibleIndices,
    hideOlderLiveSteps
  )

  const exitTotalMs = stepExitDelay(visibleIndices.length - 1) + STEP_EXIT_FADE_MS
  useEffect(() => {
    if (exitPhase !== 'fading') return
    const timer = window.setTimeout(() => {
      setExitPhase('faded')
      setOpen(false)
    }, exitTotalMs)
    return (): void => window.clearTimeout(timer)
  }, [exitPhase, exitTotalMs])

  return (
    <div data-testid="turn-process-group" className="my-1 min-w-0">
      <button
        type="button"
        onClick={() => {
          setExitPhase('none')
          setOpen((o) => !o)
        }}
        aria-expanded={open}
        aria-controls={contentId}
        className="inline-flex max-w-full items-center gap-1.5 rounded-[var(--r-tag)] py-1 text-left text-ink-fg-2 transition-colors duration-fast hover:text-ink-fg"
      >
        <ChevronRight
          size={13}
          className={cn(
            'shrink-0 text-ink-fg-3 transition-transform duration-fast',
            open && 'rotate-90'
          )}
        />
        {running ? (
          <span className="min-w-0 truncate text-aux text-ink-fg-3" title={liveSummary}>
            {liveSummary}
          </span>
        ) : (
          <span className="min-w-0 truncate text-aux" title={settledSummary}>
            {settledSummary}
          </span>
        )}
        <TurnProcessElapsed live={running} title={t('chat.toolStep.duration')} />
      </button>

      <ProcessTimelineContext.Provider value={true}>
        <CollapsibleRegion
          expanded={open}
          id={contentId}
          bodyClassName="space-y-0.5 pb-1 pl-[19px]"
        >
          {hideOlderLiveSteps && (
            <button
              type="button"
              onClick={() => setShowAllLive(true)}
              className="mb-1 text-aux text-ink-fg-3 transition-colors duration-fast hover:text-ink-fg-1"
            >
              {t('chat.processTimeline.showAllSteps', { count: foldableIndices.length })}
            </button>
          )}
          <div className="relative">
            {ghostIndices.length > 0 && (
              <div
                ref={ghostRef}
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 opacity-0 transition-opacity duration-base"
              >
                {ghostIndices.map((idx) => (
                  <MessagePrimitive.PartByIndex
                    key={`ghost-${idx}`}
                    index={idx}
                    components={partComponents}
                  />
                ))}
              </div>
            )}
            <div ref={glideRef} className="space-y-0.5">
              {visibleIndices.map((idx, i) => (
                <div
                  key={`proc-${idx}`}
                  className={stepsExiting ? 'timeline-step-exit' : 'timeline-step-enter'}
                  style={
                    stepsExiting
                      ? {
                          animationDuration: `${STEP_EXIT_FADE_MS}ms`,
                          animationDelay: `${stepExitDelay(i)}ms`
                        }
                      : undefined
                  }
                >
                  <MessagePrimitive.PartByIndex index={idx} components={partComponents} />
                </div>
              ))}
            </div>
          </div>
        </CollapsibleRegion>
      </ProcessTimelineContext.Provider>
    </div>
  )
}
