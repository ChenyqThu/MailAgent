// 运行可视化：助手正在做什么、做到哪了、卡在哪。
// 规格：spec §6.3、§6.7、§8.5、§8.10。

import { useEffect, useState } from 'react'
import { Pause, Play, RotateCcw } from 'lucide-react'

import { cn } from '@shared/lib/cn'

import { TASKS } from '../../fixtures'
import { useKnobs, useReplay, type SceneMeta } from '../../lab'
import { MatterInfoCard } from './MatterInfoCard'
import { RunPanel } from './RunPanel'
import { TaskRow } from './TaskRow'
import { useRunSimulation } from './sim/useRunSimulation'
import { RUN_VARIANTS, runVariant, type RunVariantId } from './sim/variants'
import { taskModelOf, useRunView } from './sim/view'
import { knobs } from './tokens'
import './run-scene.css'

export const meta: SceneMeta = {
  id: 'run',
  title: '运行可视化',
  order: 30,
  summary: '步骤图标变形、唯一的流光、工具调用折叠、完成时清单收起成摘要、字段留痕。',
  tokens: ['morph', 'shimmer', 'wash', 'deal', 'swap', 'layout'],
  stage: { width: 'fluid' }
}

const PHASE_NAME = {
  idle: '未开始',
  running: '运行中',
  'needs-me': '等我回答',
  stalled: '这一步卡住了',
  blocked: '受阻',
  failed: '失败',
  done: '已完成'
} as const

/** 每种生命线状态挑一行静态任务；「进行中」那一行由实时运行顶上 */
const STATIC_ROWS = [
  't-quote-compare', // 建议
  't-fapiao', // 稍后
  't-reply-lin', // 需要我
  't-wait-wang', // 等待他人
  't-budget-sync', // 受阻或暂停
  't-board-pull', // 进行中 · 卡住
  't-pilot-check', // 待审阅
  't-weekly-notes' // 已解决
]
  .map((id) => TASKS.find((t) => t.id === id))
  .filter((t): t is NonNullable<typeof t> => t !== undefined)

export default function RunScene(): React.JSX.Element {
  const k = useKnobs(knobs)
  const [variantId, setVariantId] = useState<RunVariantId>('normal')
  const [rowOpen, setRowOpen] = useState(false)
  const variant = runVariant(variantId)

  const sim = useRunSimulation(variant, {
    autoStart: true,
    focusDwell: k.focusDwell,
    minToolMs: k.toolMin
  })
  const { snapshot: snap } = sim
  const view = useRunView(snap, k.doneHold)

  useReplay(() => sim.restart())
  useEffect(() => setRowOpen(false), [snap.epoch])

  const pick = (id: RunVariantId): void => {
    setVariantId(id)
    sim.reset(runVariant(id))
    sim.start()
  }

  const outcome =
    snap.phase === 'done' ? 'done' : snap.phase === 'blocked' || snap.phase === 'failed' ? 'blocked' : 'open'
  const live = taskModelOf(variant.script.title, view, snap.run.outputs.length)
  const finished = snap.started && ['done', 'blocked', 'failed', 'needs-me'].includes(snap.phase)
  const toggleLabel = finished
    ? snap.phase === 'needs-me'
      ? '等我回答'
      : '已结束'
    : !snap.started
      ? '开始'
      : snap.paused
        ? '继续'
        : '暂停'
  const toggleDisabled = finished

  return (
    <div className="run-scene mx-auto max-w-[1080px]" data-run-scene="">
      {/* 控制条 */}
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
        <button
          type="button"
          data-run-toggle=""
          disabled={toggleDisabled}
          onClick={sim.toggle}
          className="flex h-7 items-center gap-1.5 rounded-[var(--r-ctl)] bg-coral px-3 text-meta font-medium text-accent-fg transition-colors hover:bg-coral-hover disabled:opacity-40"
        >
          {toggleLabel === '暂停' ? <Pause size={12} /> : <Play size={12} />}
          {toggleLabel}
        </button>
        <button
          type="button"
          data-run-reset=""
          onClick={() => sim.reset()}
          className="flex h-7 items-center gap-1.5 rounded-[var(--r-ctl)] border border-ink-border/60 px-2.5 text-meta text-ink-fg-1 hover:bg-ink-fg/5"
        >
          <RotateCcw size={12} />
          重置
        </button>
        <div
          role="radiogroup"
          aria-label="运行变体"
          className="flex gap-0.5 rounded-[var(--r-ctl)] bg-ink-fg/6 p-0.5"
        >
          {RUN_VARIANTS.map((v) => (
            <button
              key={v.id}
              type="button"
              role="radio"
              aria-checked={v.id === variantId}
              data-variant={v.id}
              onClick={() => pick(v.id)}
              className={cn(
                'h-6 rounded-[6px] px-2.5 text-meta transition-colors',
                v.id === variantId
                  ? 'bg-ink-3 text-ink-fg shadow-[0_1px_2px_rgb(0_0_0/0.25)] dark:bg-ink-4'
                  : 'text-ink-fg-2 hover:text-ink-fg'
              )}
            >
              {v.label}
            </button>
          ))}
        </div>
        <span data-run-phase="" className="ml-auto text-micro tabular-nums text-ink-fg-3">
          {snap.paused ? '已暂停' : PHASE_NAME[snap.phase]}
        </span>
      </div>
      <p className="mb-4 text-meta text-ink-fg-2">{variant.hint}</p>

      {/* 运行面板 + 事项信息卡 */}
      <div className="run-layout">
        <RunPanel sim={sim} />
        <aside className="run-aside relative">
          <MatterInfoCard run={snap.run} matterId={variant.script.matterId} outcome={outcome} />
          <p className="mt-2 px-1 text-micro text-ink-fg-3">
            运行中某几步会改事项的字段：被改的字段高亮一次后淡出，旁边留下「助手更新」。
          </p>
        </aside>
      </div>

      {/* 任务行 */}
      <section className="relative mt-8" aria-label="任务行">
        <h2 className="mb-1 px-2 text-meta font-medium text-ink-fg">任务行</h2>
        <p className="mb-2 px-2 text-micro text-ink-fg-3">
          「助手正在做」列表里的单行形态，覆盖生命线的每种状态。第一行跟着上面的运行走，点开是同一个运行面板。
        </p>
        <ul className="space-y-0.5" data-task-list="">
          <TaskRow
            task={live}
            expanded={rowOpen}
            onToggle={() => setRowOpen((v) => !v)}
          >
            <RunPanel sim={sim} chrome={false} />
          </TaskRow>
          {STATIC_ROWS.map((t) => (
            <TaskRow key={t.id} task={t} />
          ))}
        </ul>
      </section>
    </div>
  )
}
