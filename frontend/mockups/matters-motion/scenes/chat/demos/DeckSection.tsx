// 第 3 段：审批牌堆批掉一张。
// 现在：真实的 ApprovalDeck。批掉第一张后整副牌堆重挂，位置回到第一张，计数硬换。
// 改后：牌堆不重挂，位置保持；剩下的牌用 layout 弹簧补位，计数用 CountSwap 跳动。
// 两栏里的审批卡是同一个组件（SimpleApprovalCard），内容、按钮出现的条件、按钮出现后 400 毫秒内
// 点击无效的保护都不动；右栏只换牌堆外壳，不加拖动、抛出、键盘作答和待确认。
// 脚本里的「批准」是对卡上真实的批准按钮做一次点击，所以走的是和用户点击同一条审批回应通路。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { MessagePrimitive, useAuiState } from '@assistant-ui/react'

import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import { useKeymapPresence } from '@shared/hooks/useKeymapShortcut'
import { partAwaitsApproval } from '@shared/assistant/runtime/toolPhase'
import type { TurnStagePart } from '@shared/assistant/runtime/useTurnStage'
import { deckStep } from '@shared/assistant/tools/approvalKeyboard'

import { useLabMotion, useReplay } from '../../../lab'
import { CountSwap } from '../../rhythm/exports'
import { DECK_INITIAL, deckMessages, type DeckState } from '../data'
import { ChatHarness, getAssistantPartComponents, type ApprovalResponse } from '../host'
import { BUBBLE_CLASS } from '../replicas'
import { useStepper } from '../stepper'
import { Caption, Compare, Pane, Section, StepBar } from '../ui'

const STEPS = ['三张待批准', '批准当前这张', '下一项', '批准当前这张', '批准最后一张'] as const

type Action = 'approve' | 'next' | null
const ACTIONS: readonly Action[] = [null, 'approve', 'next', 'approve', 'approve']

/** 计数「待批准 (1 / 3)」：沿用多语言模板，两个数字换成 CountSwap */
function Counter({ current, total }: { current: number; total: number }): React.JSX.Element {
  const { t } = useTranslation()
  const tpl = t('chat.approvalDeck.counter', {
    current: '\u0001',
    total: '\u0002',
    interpolation: { escapeValue: false }
  })
  const [head = '', rest = ''] = tpl.split('\u0001')
  const [mid = '', tail = ''] = rest.split('\u0002')
  return (
    <>
      {head}
      <CountSwap value={current} />
      {mid}
      <CountSwap value={total} />
      {tail}
    </>
  )
}

/** 改后的牌堆外壳：版面和 ApprovalDeck 一致，牌堆不重挂，补位走 layout 弹簧 */
function DeckAfter({
  indices,
  partComponents
}: {
  indices: readonly number[]
  partComponents: React.ComponentProps<typeof MessagePrimitive.Parts>['components']
}): React.JSX.Element {
  const { t } = useTranslation()
  const m = useLabMotion()
  const deckRef = useRef<HTMLDivElement | null>(null)
  const activeCardRef = useRef<HTMLDivElement | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [dir, setDir] = useState<1 | -1>(1)
  const maxIndex = Math.max(0, indices.length - 1)
  const safeIndex = Math.min(activeIndex, maxIndex)
  if (activeIndex !== safeIndex) setActiveIndex(safeIndex)

  const activePartIndex = indices[safeIndex] ?? indices[0] ?? 0
  useKeymapPresence(['approvalPrev', 'approvalNext'], indices.length > 1)

  // 翻到头时刚点的按钮会变成禁用，焦点停在上面就收不到 ← / →，所以把焦点交回卡片
  useEffect(() => {
    const active = document.activeElement
    if (!(active instanceof HTMLButtonElement) || !active.disabled) return
    if (!deckRef.current?.contains(active)) return
    activeCardRef.current
      ?.querySelector<HTMLElement>('[data-approval-card]')
      ?.focus({ preventScroll: true })
  }, [activePartIndex])

  const remainingBelow = Math.min(2, indices.length - 1)
  const canPrev = safeIndex > 0
  const canNext = safeIndex < maxIndex
  const goPrev = (): void => {
    setDir(-1)
    setActiveIndex((prev) => Math.max(0, Math.min(prev, maxIndex) - 1))
  }
  const goNext = (): void => {
    setDir(1)
    setActiveIndex((prev) => Math.min(maxIndex, Math.min(prev, maxIndex) + 1))
  }
  const spring = m.reduced ? m.instant : m.spring('layout')

  return (
    <div
      ref={deckRef}
      data-testid="approval-deck-after"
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
          <Counter current={safeIndex + 1} total={indices.length} />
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

      <motion.div
        layout={!m.reduced}
        transition={spring}
        className={cn(
          'relative',
          remainingBelow === 2 ? 'pb-3' : remainingBelow === 1 ? 'pb-1.5' : ''
        )}
      >
        <AnimatePresence initial={false}>
          {remainingBelow >= 2 && (
            <motion.div
              key="ghost-2"
              layout={!m.reduced}
              aria-hidden="true"
              data-testid="approval-deck-ghost"
              className="pointer-events-none absolute inset-x-0 bottom-3 top-0"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={m.reduced ? m.fade : spring}
            >
              <div className="h-full translate-y-3 scale-[0.97] rounded-[var(--r-card)] border border-ink-border-soft bg-ink-2/70" />
            </motion.div>
          )}
          {remainingBelow >= 1 && (
            <motion.div
              key="ghost-1"
              layout={!m.reduced}
              aria-hidden="true"
              data-testid="approval-deck-ghost"
              className={cn(
                'pointer-events-none absolute inset-x-0 top-0',
                remainingBelow === 2 ? 'bottom-3' : 'bottom-1.5'
              )}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={m.reduced ? m.fade : spring}
            >
              <div className="h-full translate-y-1.5 scale-[0.985] rounded-[var(--r-card)] border border-ink-border-soft bg-ink-2/70" />
            </motion.div>
          )}
        </AnimatePresence>
        {/* 换牌：新卡马上挂载并可点（400 毫秒保护从按钮出现起算），只做一小段平移和淡入，时长是 morph 令牌。
            🔴 下面这个 key 不能去掉：误触保护（useApproveGuard 的 400 毫秒）靠审批卡重新挂载才会
            重新计时。当前卡按片段序号作 key，换到下一张就是一次新的挂载，保护从新卡出现起重新起算；
            去掉 key（或改成跨卡不变的值）后，同一个审批卡实例会被复用，上一张已经走完的计时直接
            延续到新卡，新卡出现的瞬间就能被误点批准。左栏的真实牌堆是靠 ApprovalDeck 自己的 key
            （第一个待批片段序号）得到同样的重新挂载，两栏行为一致。 */}
        <motion.div
          key={`approval-${activePartIndex}`}
          ref={activeCardRef}
          layout={m.reduced ? false : 'position'}
          className="relative z-10 [&>*]:my-0"
          initial={m.reduced ? false : { opacity: 0.65, x: dir * 10, scale: 0.99 }}
          animate={{ opacity: 1, x: 0, scale: 1 }}
          transition={m.reduced ? m.instant : m.tween('morph')}
        >
          <MessagePrimitive.PartByIndex index={activePartIndex} components={partComponents} />
        </motion.div>
      </motion.div>
    </div>
  )
}

/** 改后的助手消息：连续两张以上待批准成堆（和聊天侧同一个判据），堆用 DeckAfter */
function DeckAfterMessage(): React.JSX.Element {
  const parts = useAuiState((s) => s.message.parts) as readonly TurnStagePart[]
  const comps = useMemo(() => getAssistantPartComponents(), [])
  const pending = parts.map((p) => p.type === 'tool-call' && partAwaitsApproval(p))

  const nodes: React.ReactNode[] = []
  for (let i = 0; i < parts.length; ) {
    if (!pending[i]) {
      nodes.push(<MessagePrimitive.PartByIndex key={`part-${i}`} index={i} components={comps} />)
      i += 1
      continue
    }
    let j = i
    while (j + 1 < parts.length && pending[j + 1]) j += 1
    const run = Array.from({ length: j - i + 1 }, (_, k) => i + k)
    if (run.length >= 2) {
      // key 固定：第一张被批掉后牌堆不重挂，当前位置保持
      nodes.push(<DeckAfter key="deck" indices={run} partComponents={comps} />)
    } else {
      nodes.push(<MessagePrimitive.PartByIndex key={`part-${i}`} index={i} components={comps} />)
    }
    i = j + 1
  }

  return (
    <MessagePrimitive.Root className="group mb-4 flex w-full flex-col items-start">
      <div className={BUBBLE_CLASS}>{nodes}</div>
    </MessagePrimitive.Root>
  )
}

function useDeckPane(): {
  state: DeckState
  messages: ReturnType<typeof deckMessages>
  onApproval: (r: ApprovalResponse) => void
  reset: () => void
} {
  const [state, setState] = useState<DeckState>(DECK_INITIAL)
  const onApproval = useCallback((r: ApprovalResponse): void => {
    const id = r.id.replace(/^apr-/, '')
    setState((s) => ({ ...s, [id]: r.approved ? 'approved' : 'rejected' }))
  }, [])
  const reset = useCallback((): void => setState(DECK_INITIAL), [])
  const messages = useMemo(() => deckMessages(state), [state])
  return { state, messages, onApproval, reset }
}

function click(root: HTMLElement | null, selector: string): void {
  root?.querySelector<HTMLElement>(selector)?.click()
}

export function DeckSection(): React.JSX.Element {
  const st = useStepper([2400, 2200, 2200, 2200, 1500])
  useReplay(st.play)
  const left = useDeckPane()
  const right = useDeckPane()
  const leftRef = useRef<HTMLDivElement>(null)
  const rightRef = useRef<HTMLDivElement>(null)

  // 重置或重新走一遍：两栏的牌堆都回到三张待批准
  const { reset: resetLeft } = left
  const { reset: resetRight } = right
  useEffect(() => {
    resetLeft()
    resetRight()
  }, [st.epoch, resetLeft, resetRight])

  // 每进入一步，对两栏的真实按钮各点一次
  useEffect(() => {
    const action = ACTIONS[st.step]
    if (action === null || action === undefined) return
    const selector =
      action === 'approve' ? '[data-approval-approve]' : 'button[aria-label="下一项"]'
    for (const root of [leftRef.current, rightRef.current]) click(root, selector)
  }, [st.step])

  return (
    <Section
      id="deck"
      title="审批牌堆批掉一张"
      desc="批掉一张之后，剩下的牌怎么补位，计数怎么换，当前位置留在哪里。"
      onFirstView={st.play}
    >
      <StepBar stepper={st} labels={STEPS} jumpable={false} />
      <Compare
        left={
          <Pane side="now" title="现在" badge="真实组件" minHeight={250}>
            <div ref={leftRef} className="chat-no-presence">
              <ChatHarness
                key={st.epoch}
                id="deck-now"
                status="ready"
                messages={left.messages}
                onApproval={left.onApproval}
              />
            </div>
          </Pane>
        }
        right={
          <Pane side="after" title="改后" badge="真实审批卡，牌堆外壳照抄" minHeight={250}>
            <div ref={rightRef} className="chat-no-presence">
              <ChatHarness
                key={st.epoch}
                id="deck-after"
                status="ready"
                messages={right.messages}
                Assistant={DeckAfterMessage}
                onApproval={right.onApproval}
              />
            </div>
          </Pane>
        }
      />
      <Caption>
        脚本里的「批准」是点卡上真实的批准按钮，所以也可以自己点：按钮刚出现的 400
        毫秒内用鼠标点击无效，两栏是同一份审批卡，这条保护一样。
        右栏的保护之所以仍然有效，是因为当前这张审批卡按片段序号作
        key，换到下一张就是重新挂载，防误触从新卡出现起重新计时。
        右栏不加拖动、抛出、键盘作答和待确认，作答只能经卡上的按钮。这一段不能跳步，只能单步或自动走。两栏都隐藏了回合头像行。
      </Caption>
    </Section>
  )
}
