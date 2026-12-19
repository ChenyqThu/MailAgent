// 第 5 段：时间线收起。
// 现在：回合结束时整块一次折叠（真实 TurnProcessGroup 加真实的步骤卡）。
// 改后：回合结束时，可见的步骤先按 deal 的间隔依次淡出，再折叠。正文开始时的收起不变，仍然立即收起；
// 右栏的时间线是照着 TurnProcessGroup 的版面写的，步骤卡仍是同一批真实组件。
// 为了对比只看收起，两栏都隐藏回合头像行；时间线只有三步，没有触发聊天侧「只显示最近三步」的滚动窗口。

import { useEffect, useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { motion } from 'motion/react'
import { ChevronRight } from 'lucide-react'
import { MessagePrimitive, useAuiState } from '@assistant-ui/react'

import { CollapsibleRegion } from '@shared/components/ui/collapsible'
import { cn } from '@shared/lib/cn'
import { extractReasoningHeading } from '@shared/assistant/runtime/reasoningSummary'
import { deriveToolPhase, isToolPhaseSettled } from '@shared/assistant/runtime/toolPhase'
import type { TurnStagePart } from '@shared/assistant/runtime/useTurnStage'
import { ProcessTimelineContext } from '@shared/assistant/tools/generic/processTimelineContext'
import { segmentAssistantParts } from '@shared/assistant/tools/generic/turnProcessSegments'
import { formatToolDuration, useToolElapsed } from '@shared/assistant/tools/generic/useToolElapsed'
import { narrateToolCall, summarizeToolActions } from '@shared/assistant/tools/toolNarration'

import { useLabMotion, useLabSequence, useReplay } from '../../../lab'
import { useStagger } from '../../rhythm/exports'
import { FOLD_STEPS, foldMessages } from '../data'
import { ChatHarness, getAssistantPartComponents, useKeepAlive } from '../host'
import { BUBBLE_CLASS } from '../replicas'
import { useStepper } from '../stepper'
import { Caption, Compare, Pane, Section, StepBar } from '../ui'

function isPartRunning(part: TurnStagePart): boolean {
  if (part.type === 'reasoning') return part.status?.type === 'running'
  if (part.type === 'tool-call') return !isToolPhaseSettled(deriveToolPhase(part))
  return false
}

function ElapsedAfter({ live }: { live: boolean }): React.JSX.Element | null {
  const elapsed = useToolElapsed(live)
  if (live || elapsed === null) return null
  return (
    <span className="shrink-0 font-mono text-meta tabular-nums text-ink-fg-3">
      {formatToolDuration(elapsed)}
    </span>
  )
}

/** 改后的过程时间线：版面同 TurnProcessGroup；回合结束的收起前，步骤按 deal 间隔淡出 */
function ProcessAfter({
  foldableIndices,
  hasFollowingContent,
  partComponents
}: {
  foldableIndices: readonly number[]
  hasFollowingContent: boolean
  partComponents: React.ComponentProps<typeof MessagePrimitive.Parts>['components']
}): React.JSX.Element {
  const { t } = useTranslation()
  const m = useLabMotion()
  const seq = useLabSequence()
  const stagger = useStagger()
  const contentId = useId()
  const parts = useAuiState((s) => s.message.parts) as readonly TurnStagePart[]
  const msgStatusType = useAuiState((s) => s.message.status?.type)

  const groupParts = useMemo(
    () =>
      foldableIndices.map((idx) => parts[idx]).filter((p): p is TurnStagePart => p !== undefined),
    [foldableIndices, parts]
  )
  const hasLivePart = groupParts.some(isPartRunning)
  const running = hasLivePart || (msgStatusType === 'running' && !hasFollowingContent)
  const settled = !running

  const [open, setOpen] = useState(!settled)
  const [fading, setFading] = useState(false)
  const [prevSettled, setPrevSettled] = useState(settled)
  if (prevSettled !== settled) {
    setPrevSettled(settled)
    setFading(false)
    if (!settled) {
      setOpen(true)
    } else if (hasFollowingContent || m.reduced) {
      // 正文开始，或减少动效：和现在一样立即收起
      setOpen(false)
    } else {
      // 回合结束：先淡出，淡出完成后再收起（见下面的计时）
      setFading(true)
    }
  }
  // 淡出完成后再收起：最后一项的延迟加一次淡出时长
  const fadeTotalMs =
    stagger.delay(Math.max(0, foldableIndices.length - 1)) + m.tokens.morph.duration
  useEffect(() => {
    if (!fading) return
    return seq.after(fadeTotalMs, () => setOpen(false))
  }, [fading, fadeTotalMs, seq])

  const liveSummary = ((): string => {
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
  })()
  const settledSummary = ((): string => {
    const base = t('chat.processTimeline.settledSummary', { count: foldableIndices.length })
    const tools = summarizeToolActions(groupParts, t)
    return tools ? `${base} · ${tools}` : base
  })()

  return (
    <div data-testid="turn-process-group-after" className="my-1 min-w-0">
      <button
        type="button"
        onClick={() => {
          setFading(false)
          setOpen((o) => !o)
        }}
        aria-expanded={open}
        aria-controls={contentId}
        className="inline-flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors duration-fast hover:bg-ink-3/60"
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
          <span className="min-w-0 truncate text-aux text-ink-fg-2" title={settledSummary}>
            {settledSummary}
          </span>
        )}
        <ElapsedAfter live={running} />
      </button>
      <ProcessTimelineContext.Provider value={true}>
        <CollapsibleRegion
          expanded={open}
          id={contentId}
          bodyClassName="ml-2 border-l border-ink-border-soft pl-3 py-1 space-y-1"
        >
          <div className="space-y-1">
            {foldableIndices.map((idx, i) => (
              <motion.div
                key={`proc-${idx}`}
                initial={false}
                animate={{ opacity: fading ? 0 : 1 }}
                transition={
                  m.reduced
                    ? m.instant
                    : fading
                      ? m.tween('morph', { delay: stagger.delay(i) })
                      : m.instant
                }
              >
                <div className="timeline-step-enter">
                  <MessagePrimitive.PartByIndex index={idx} components={partComponents} />
                </div>
              </motion.div>
            ))}
          </div>
        </CollapsibleRegion>
      </ProcessTimelineContext.Provider>
    </div>
  )
}

function FoldAfterMessage(): React.JSX.Element {
  const parts = useAuiState((s) => s.message.parts) as readonly TurnStagePart[]
  const comps = useMemo(() => getAssistantPartComponents(), [])
  const segments = useMemo(() => segmentAssistantParts(parts), [parts])
  return (
    <MessagePrimitive.Root className="group mb-4 flex w-full flex-col items-start">
      <div className={BUBBLE_CLASS}>
        {segments.map((seg) =>
          seg.kind === 'process' ? (
            <ProcessAfter
              key={seg.key}
              foldableIndices={seg.foldableIndices}
              hasFollowingContent={seg.hasFollowingContent}
              partComponents={comps}
            />
          ) : (
            <MessagePrimitive.PartByIndex
              key={`part-${seg.index}`}
              index={seg.index}
              components={comps}
            />
          )
        )}
      </div>
    </MessagePrimitive.Root>
  )
}

export function FoldSection(): React.JSX.Element {
  const st = useStepper([2200, 2400, 2400, 3200])
  useReplay(st.play)
  const { messages: baseMessages, running } = useMemo(() => foldMessages(st.step), [st.step])
  const messages = useKeepAlive(baseMessages, running)
  const status = running ? 'streaming' : 'ready'

  return (
    <Section
      id="fold"
      title="时间线收起"
      desc="回合结束时，过程时间线怎么收成一行摘要。"
      onFirstView={st.play}
    >
      <StepBar stepper={st} labels={FOLD_STEPS} />
      <Compare
        left={
          <Pane side="now" title="现在" badge="真实组件" minHeight={170}>
            <div className="chat-no-presence">
              <ChatHarness key={st.epoch} id="fold-now" status={status} messages={messages} />
            </div>
          </Pane>
        }
        right={
          <Pane side="after" title="改后" badge="真实步骤卡，时间线外壳照抄" minHeight={170}>
            <div className="chat-no-presence">
              <ChatHarness
                key={st.epoch}
                id="fold-after"
                status={status}
                messages={messages}
                Assistant={FoldAfterMessage}
              />
            </div>
          </Pane>
        }
      />
      <Caption>
        这一段只演没有正文的回合：过程走完、回合结束，才轮到收起。正文开始时的收起两栏都是立即收起，没有变化。
        左右两栏都隐藏了回合头像行，免得干扰对比。
      </Caption>
    </Section>
  )
}
