// 第二节：错开规则。多项同时进入或更新时，每项间隔 deal.stagger，最多错开 deal.maxStagger 项；
// 第 6 项起和第 5 项同一时刻到位。每行右侧标着自己的延迟。

import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'

import { cn } from '@shared/lib/cn'

import { CATCH_UP, DECISIONS, MORNING_BRIEFING } from '../../../fixtures'
import { useKnobs, useLabMotion } from '../../../lab'
import { CountSwap } from '../CountSwap'
import { Section, Well } from '../Section'
import { StaggerItem, useStagger, useStaggeredValue } from '../Stagger'
import { PressButton } from '../ui'
import { knobs } from '../tokens'

const TEXTS: string[] = [
  ...DECISIONS.map((d) => d.question),
  ...CATCH_UP.items.map((i) => i.title),
  ...MORNING_BRIEFING.top.map((t) => t.title),
  ...MORNING_BRIEFING.yesterday.map((y) => y.text)
]
const ROW_TEXT = (i: number): string => TEXTS[i % TEXTS.length] ?? ''

const COUNTS = [3, 8, 20] as const

function DelayTag({ index }: { index: number }): React.JSX.Element {
  const m = useLabMotion()
  const stagger = useStagger()
  const staggered = stagger.staggered(index)
  const d = stagger.delay(index)
  const lastCascade = stagger.max - 1
  const text = m.reduced ? '同时' : staggered ? `+${d} ms` : `随第 ${stagger.max} 项`
  return (
    <span
      data-delay-tag={index}
      className={cn(
        'w-[64px] shrink-0 text-right font-mono text-micro tabular-nums',
        staggered || m.reduced ? 'text-ink-fg-2' : 'text-ink-fg-3',
        index === lastCascade && !m.reduced && 'text-coral'
      )}
    >
      {text}
    </span>
  )
}

function Row({
  index,
  count,
  enter,
  rise,
  flash
}: {
  index: number
  count: number
  enter: boolean
  rise: number
  flash: boolean
}): React.JSX.Element {
  const m = useLabMotion()
  const shown = useStaggeredValue(count, index)
  const first = useRef(true)
  const [flashKey, setFlashKey] = useState(0)
  // 显示值换上的那一刻，行上亮一下（wash）：错开的节拍因此看得见
  const lastShown = useRef(shown)
  if (lastShown.current !== shown) {
    lastShown.current = shown
    if (flash && !first.current) setFlashKey((k) => k + 1)
  }
  first.current = false
  return (
    <StaggerItem
      index={index}
      enter={enter}
      rise={rise}
      data-row={index}
      className="relative flex items-center gap-3 rounded-[var(--r-ctl)] bg-ink-3 px-3 py-[7px] dark:bg-ink-2"
    >
      <AnimatePresence>
        {flashKey > 0 ? (
          <motion.span
            key={flashKey}
            aria-hidden
            className="pointer-events-none absolute inset-0 rounded-[var(--r-ctl)] bg-coral/20"
            initial={{ opacity: 1 }}
            animate={{ opacity: 0 }}
            transition={
              m.reduced
                ? { duration: 0, delay: m.ms(m.tokens.wash.duration) / 1000 } // 减少动效：静态高亮，到时直接去掉
                : m.tween('wash')
            }
            data-flash={index}
          />
        ) : null}
      </AnimatePresence>
      <span className="w-5 shrink-0 text-right font-mono text-micro tabular-nums text-ink-fg-3">
        {index + 1}
      </span>
      <span className="min-w-0 flex-1 truncate text-meta text-ink-fg-1">{ROW_TEXT(index)}</span>
      <span
        className="shrink-0 rounded-full bg-ink-1 px-1.5 text-micro font-medium text-ink-fg-1 dark:bg-ink-0/70"
        data-row-count={index}
        data-shown={shown}
      >
        <CountSwap value={shown} />
      </span>
      <DelayTag index={index} />
    </StaggerItem>
  )
}

export function StaggerSection(): React.JSX.Element {
  const m = useLabMotion()
  const { listRise } = useKnobs(knobs)
  const stagger = useStagger()
  const [n, setN] = useState(8)
  const [run, setRun] = useState(0)
  const [counts, setCounts] = useState<number[]>(() => Array.from({ length: 20 }, () => 2))
  const [updating, setUpdating] = useState(0)
  const [lastKind, setLastKind] = useState<'enter' | 'update' | null>(null)
  // 新挂载的行要不要播进入动画：只有「进入」时要；「更新」补出来的行直接就位
  const [enterMode, setEnterMode] = useState(false)
  const [pending, setPending] = useState<number | null>(null)

  const enterN = (k: number): void => {
    setEnterMode(true)
    setN(k)
    setRun((r) => r + 1)
    setLastKind('enter')
    setUpdating(0)
    setPending(null)
  }
  // 「更新 k 项」：行不够 k 行时先补齐（不播进入），下一拍再让前 k 行的数字 +1
  const updateN = (k: number): void => {
    setEnterMode(false)
    setN((cur) => Math.max(cur, k))
    setLastKind('update')
    setPending(k)
  }
  useEffect(() => {
    if (pending === null) return
    setCounts((c) => c.map((v, i) => (i < pending ? v + 1 : v)))
    setUpdating((u) => u + 1)
    setPending(null)
  }, [pending])

  return (
    <Section
      id="stagger"
      title="错开规则"
      desc="多项同时变化时，每项错开一小拍，最多错开 5 项，其余随第 5 项一起到位。"
      actions={
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <div className="flex items-center gap-1.5">
            <span className="text-micro text-ink-fg-3">进入</span>
            {COUNTS.map((k) => (
              <PressButton key={k} size="sm" onClick={() => enterN(k)} data-act={`enter-${k}`}>
                {k} 项
              </PressButton>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-micro text-ink-fg-3">更新</span>
            {COUNTS.map((k) => (
              <PressButton key={k} size="sm" onClick={() => updateN(k)} data-act={`update-${k}`}>
                {k} 项
              </PressButton>
            ))}
          </div>
        </div>
      }
    >
      <Well>
        <p className="mb-2.5 text-micro text-ink-fg-3">
          {m.reduced
            ? '减少动效：全部同时到位，只做 120 ms 淡入。'
            : `每项 +${stagger.step} ms，最多错开 ${stagger.max} 项；第 ${stagger.max + 1} 项起与第 ${stagger.max} 项同时到位。`}
          {lastKind === 'update' ? '「更新」是行尾的数字依次换上，换上的那一行亮一下。' : null}
        </p>
        <div
          className="max-h-[272px] space-y-1 overflow-y-auto pr-1"
          data-stagger-list
          data-run={run}
          data-updating={updating}
        >
          {/* key 换掉整批：每次「进入」都重新入场。第一次渲染不播，免得页面一加载就在屏幕外播完 */}
          <div key={run} className="space-y-1">
            {Array.from({ length: n }, (_, i) => (
              <Row
                key={i}
                index={i}
                count={counts[i] ?? 0}
                enter={enterMode}
                rise={listRise}
                flash={updating > 0}
              />
            ))}
          </div>
        </div>
      </Well>
    </Section>
  )
}
