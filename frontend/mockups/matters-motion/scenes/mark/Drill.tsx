// 切换演练区：点任一状态，标记从当前状态过渡过去；「按真实流程走一遍」自动切一遍。
// 右边的读数在每次切换期间用 rAF 量标记框，证明位置和大小没动。

import { useCallback, useEffect, useRef, useState } from 'react'
import { Minus, Play, Plus } from 'lucide-react'

import { AssistantMark, type AssistantMarkSize, type AssistantState } from '@shared/agent-activity'
import { cn } from '@shared/lib/cn'

import {
  ASSISTANT_STATES,
  ASSISTANT_STATE_NAME,
  assistantLabel,
  markKnobs
} from '../../parts/AssistantMark'
import {
  useFocusStage,
  useKnobs,
  useLabMotion,
  useLabSequence,
  useReplay,
  useStageKeydown
} from '../../lab'
import { Segmented, useLoopOwner } from './shared'
import { sceneKnobs } from './tokens'

interface Beat {
  state: AssistantState
  detail?: string
  count?: number
  /** 这一步的说明，给人看 */
  note: string
}

/** 真实流程：休息、查看中、执行中、写稿中、等我、执行中、完成、休息 */
const FLOW: readonly Beat[] = [
  { state: 'resting', note: '早上打开，没有事' },
  { state: 'checking', note: '晨间简报在跑' },
  { state: 'running', detail: '正在读相关邮件', note: '开始一个任务，第一步' },
  { state: 'drafting', note: '起草回复' },
  { state: 'waiting', count: 2, note: '草稿好了，等人决定' },
  { state: 'running', detail: '正在整理评审材料', note: '回答之后继续' },
  { state: 'done', detail: '3 份产出', note: '全部完成，勾一下，随后回到休息' }
]

const SIZE_OPTIONS: ReadonlyArray<{ value: AssistantMarkSize; label: string }> = [
  { value: 16, label: '16' },
  { value: 22, label: '22' },
  { value: 32, label: '32' },
  { value: 48, label: '48' }
]

export interface DemoState {
  cur: AssistantState
  detail: string | undefined
  count: number
  setCur(s: AssistantState): void
  setDetail(d: string | undefined): void
  setCount(updater: number | ((c: number) => number)): void
}

export function Drill({
  cur,
  detail,
  count,
  setCur,
  setDetail,
  setCount
}: DemoState): React.JSX.Element {
  const m = useLabMotion()
  const seq = useLabSequence()
  const k = useKnobs(sceneKnobs)
  const mk = useKnobs(markKnobs)
  const focusStage = useFocusStage()
  const { owner, setOwner } = useLoopOwner()

  const [size, setSize] = useState<AssistantMarkSize>(48)
  const [step, setStep] = useState<number | null>(null)

  const select = useCallback(
    (s: AssistantState, d?: string) => {
      seq.cancel()
      setStep(null)
      setCur(s)
      setDetail(d)
    },
    [seq, setCur, setDetail]
  )

  const runFlow = useCallback(() => {
    setOwner('drill')
    seq.run(async ({ wait }) => {
      for (let i = 0; i < FLOW.length; i++) {
        const b = FLOW[i]!
        setStep(i)
        setCur(b.state)
        setDetail(b.detail)
        if (b.count !== undefined) setCount(b.count)
        // 「完成」之后由标记自己回到休息（autoRest），这里多等一会儿看它回来
        await wait(b.state === 'done' ? mk.doneHold + 600 : k.flowHold)
      }
      setStep(null)
      setCur('resting')
      setDetail(undefined)
    })
  }, [seq, setOwner, k.flowHold, mk.doneHold])

  useReplay(runFlow)
  useStageKeydown((e) => {
    const n = Number(e.key)
    if (Number.isInteger(n) && n >= 1 && n <= ASSISTANT_STATES.length) {
      setOwner('drill')
      select(ASSISTANT_STATES[n - 1]!)
      e.preventDefault()
    } else if (e.key === 'f' || e.key === 'F') {
      runFlow()
      e.preventDefault()
    }
  })

  // 量标记框：每次状态或尺寸变化后的 2.6 s（1× 下）里逐帧量，记录相对第一帧的最大偏移
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [dev, setDev] = useState<{ w: number; h: number; max: number }>({ w: 0, h: 0, max: 0 })
  const watch = `${cur}|${size}|${count}|${detail ?? ''}`
  useEffect(() => {
    const frame = hostRef.current?.querySelector<HTMLElement>('[data-aa-frame]')
    if (!frame) return
    let raf = 0
    let base: DOMRect | null = null
    let max = 0
    const t0 = performance.now()
    const budget = 2600 / m.speed
    const tick = (): void => {
      const r = frame.getBoundingClientRect()
      if (!base) base = r
      max = Math.max(
        max,
        Math.abs(r.left - base.left),
        Math.abs(r.top - base.top),
        Math.abs(r.width - base.width),
        Math.abs(r.height - base.height)
      )
      setDev({ w: r.width, h: r.height, max })
      if (performance.now() - t0 < budget) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [watch, m.speed])

  const isDrillOwner = owner === 'drill'
  const label = assistantLabel(cur, { count, detail })

  return (
    <div
      className={cn('mk-panel rounded-[var(--r-card)] border border-ink-border/50 p-3.5', isDrillOwner && 'mk-owner')}
      onPointerDown={() => setOwner('drill')}
    >
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="切换到">
        {ASSISTANT_STATES.map((s, i) => (
          <button
            key={s}
            type="button"
            data-state-btn={s}
            aria-pressed={cur === s}
            onClick={() => {
              select(s)
              focusStage()
            }}
            className={cn(
              'flex h-7 items-center gap-1.5 rounded-[var(--r-ctl)] border px-2 text-meta',
              cur === s
                ? 'border-coral/70 bg-ink-3 text-ink-fg'
                : 'border-ink-border/60 text-ink-fg-2 hover:bg-ink-2 hover:text-ink-fg'
            )}
          >
            {ASSISTANT_STATE_NAME[s]}
            <kbd className="font-mono text-micro text-ink-fg-3">{i + 1}</kbd>
          </button>
        ))}
        <button
          type="button"
          data-flow-btn=""
          onClick={() => {
            runFlow()
            focusStage()
          }}
          className="ml-auto flex h-7 items-center gap-1.5 rounded-[var(--r-ctl)] border border-coral/60 px-2.5 text-meta text-ink-fg hover:bg-ink-2"
        >
          <Play size={12} />
          按真实流程走一遍
          <kbd className="font-mono text-micro text-ink-fg-3">F</kbd>
        </button>
      </div>

      <div className="mt-3 grid grid-cols-[1fr_auto] items-center gap-4 rounded-[var(--r-ctl)] bg-ink-0/60 px-5 py-6">
        <div ref={hostRef} className="min-w-0" data-drill-mark="">
          <AssistantMark
            state={cur}
            size={size}
            label={label}
            count={cur === 'waiting' ? count : undefined}
            still={!isDrillOwner}
            autoRest
            onRest={() => {
              setCur('resting')
              setDetail(undefined)
            }}
          />
        </div>
        <dl className="shrink-0 text-right text-micro text-ink-fg-3">
          <dt className="sr-only">标记框</dt>
          <dd className="tabular-nums" data-bbox-readout="" data-bbox-dev={dev.max.toFixed(2)}>
            标记框 {dev.w.toFixed(0)} × {dev.h.toFixed(0)} px
          </dd>
          <dd className="tabular-nums">切换期间最大偏移 {dev.max.toFixed(2)} px</dd>
        </dl>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-meta text-ink-fg-2">
        <div className="flex items-center gap-2">
          尺寸
          <Segmented<AssistantMarkSize> value={size} options={SIZE_OPTIONS} onChange={setSize} label="标记尺寸" />
        </div>
        <div className="flex items-center gap-2">
          等我的数量
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="减一"
              data-count-dec=""
              onClick={() => setCount((c) => Math.max(1, c - 1))}
              className="grid h-6 w-6 place-items-center rounded-[var(--r-ctl)] border border-ink-border/60 hover:bg-ink-2"
            >
              <Minus size={12} />
            </button>
            <span className="w-5 text-center tabular-nums text-ink-fg">{count}</span>
            <button
              type="button"
              aria-label="加一"
              data-count-inc=""
              onClick={() => setCount((c) => Math.min(120, c + 1))}
              className="grid h-6 w-6 place-items-center rounded-[var(--r-ctl)] border border-ink-border/60 hover:bg-ink-2"
            >
              <Plus size={12} />
            </button>
          </div>
        </div>
        <p className="ml-auto text-micro text-ink-fg-3" aria-live="polite">
          {step !== null ? `流程 ${step + 1} / ${FLOW.length}：${FLOW[step]!.note}` : '数字键 1 到 8 切换状态，F 走一遍流程'}
        </p>
      </div>
    </div>
  )
}

export { FLOW }
