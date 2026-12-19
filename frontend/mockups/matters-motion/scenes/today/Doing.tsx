// 「助手正在做」：快速添加 + 任务行列表。
//
// 跨区移动用 GSAP Flip（spec §8.11）：任务从快速添加的拆解结果移进列表、新任务插到最上面时其余行让位、
// 已解决的行淡出后其余行补位，都在同一次 Flip 里完成。做法是在渲染阶段（DOM 还是旧的）拍一张 Flip 状态，
// 提交之后 Flip.from()；拆解结果的行和对应的任务行用同一个 data-flip-id，所以看起来是同一行移了过去。
// 行的高度和左右边界和任务行一致，Flip 只需要平移，不做缩放。
// 减少动效：不移动，新行 120 ms 淡入，离开的行 120 ms 淡出。

import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { CornerDownLeft, Plus } from 'lucide-react'

import { cn } from '@shared/lib/cn'
import { Flip, gsap } from '@shared/lib/gsap'

import { type TaskStatus } from '../../fixtures'
import { useFocusStage, useKnobs, useLabMotion } from '../../lab'
import { AssistantMark } from '../../parts/AssistantMark'
import { useStagger } from '../rhythm/exports'
import {
  RunPanel,
  type RunEngine,
  type RunSimulation,
  type RunSnapshot,
  SwapLine,
  TaskRow,
  type TaskRowModel,
  runKnobs,
  taskModelOf,
  useRunView
} from '../run/api'
import {
  matterTitle,
  type PageTask,
  type Proposal,
  type TodayState,
  type TodayStore
} from './store'
import { knobs } from './tokens'

// ── 运行 → RunPanel 要的 sim 形状 ─────────────────────────────────────────

function useEngineSim(engine: RunEngine): RunSimulation {
  const snapshot = useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot)
  return useMemo<RunSimulation>(
    () => ({
      snapshot,
      start: () => engine.start(),
      pause: () => engine.pause(),
      resume: () => engine.resume(),
      toggle: () => engine.toggle(),
      reset: (v) => engine.reset(v),
      restart: () => {
        engine.reset()
        engine.start()
      },
      answer: () => engine.answer(),
      on: (type, fn) => engine.on(type, fn),
      now: () => engine.now(),
      engine
    }),
    [engine, snapshot]
  )
}

// ── 任务行 ────────────────────────────────────────────────────────────────

const RESOLVED = (model: TaskRowModel): TaskRowModel => ({
  ...model,
  status: 'resolved',
  line: '已解决 · 刚刚',
  mark: 'resting',
  step: undefined,
  count: undefined,
  outputs: undefined
})

function LiveTaskRow({
  task,
  expanded,
  store,
  onGoAnswer
}: {
  task: PageTask
  expanded: boolean
  store: TodayStore
  onGoAnswer(decisionId: string): void
}): React.JSX.Element {
  const rk = useKnobs(runKnobs)
  const sim = useEngineSim(task.engine!)
  const view = useRunView(sim.snapshot, rk.doneHold)
  let model = taskModelOf(task.title, view, sim.snapshot.run.outputs.length)
  if (model.status === 'needs-me' && task.askAside) {
    model = { ...model, line: '放一边了 · 展开后点「去回答」' }
  }
  if (task.resolved) model = RESOLVED(model)
  return (
    <TaskRow
      task={model}
      expanded={expanded}
      onToggle={() => store.toggleExpanded(task.id)}
      markStill
      className={cn(`tt-${task.id}`, 'td-row')}
    >
      <RunPanel sim={sim} chrome={false} onGoAnswer={onGoAnswer} />
    </TaskRow>
  )
}

function StaticTaskRow({ task }: { task: PageTask }): React.JSX.Element {
  const base = task.static!
  // 「完成」只在刚完成那一刻打勾，之后回到静止（和 live 任务、顶部标记一致）
  const settled: TaskRowModel = base.mark === 'done' ? { ...base, mark: 'resting' } : base
  const model: TaskRowModel = task.resolved ? RESOLVED(base) : settled
  return <TaskRow task={model} markStill className={cn(`tt-${task.id}`, 'td-row')} />
}

// ── 快速添加 ──────────────────────────────────────────────────────────────

function QuickAdd({
  store,
  state,
  inputRef,
  onTakeover
}: {
  store: TodayStore
  state: TodayState
  inputRef: React.RefObject<HTMLTextAreaElement | null>
  onTakeover(): void
}): React.JSX.Element {
  const m = useLabMotion()
  const stagger = useStagger()
  const focusStage = useFocusStage()
  const { draft, phase, proposals, note } = state.quick
  const splitting = phase === 'splitting'
  const lines = Math.min(4, Math.max(1, draft.split('\n').length))

  return (
    <div className="relative mb-1.5" data-quick-add="">
      <div
        className={cn(
          'flex items-start gap-2 rounded-[10px] border bg-ink-1 px-2.5 py-[7px] transition-colors dark:bg-ink-0/60',
          'border-ink-border/60 focus-within:border-coral/60'
        )}
      >
        <Plus size={15} className="mt-[3px] shrink-0 text-ink-fg-3" aria-hidden />
        <textarea
          ref={inputRef}
          rows={lines}
          value={draft}
          disabled={splitting}
          aria-label="快速添加"
          placeholder="快速添加：一次可以写几件事，用换行或「；」分开"
          onChange={(e) => {
            onTakeover()
            store.setDraft(e.target.value)
          }}
          onKeyDown={(e) => {
            onTakeover()
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              store.submitQuick()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              e.currentTarget.blur()
              focusStage()
            }
          }}
          className="min-h-[22px] flex-1 resize-none bg-transparent text-aux leading-[22px] text-ink-fg outline-none placeholder:text-ink-fg-3 disabled:opacity-60"
          data-quick-input=""
        />
        {draft.trim() && !splitting ? (
          <button
            type="button"
            onClick={() => store.submitQuick()}
            className="mt-px inline-flex h-[22px] shrink-0 items-center gap-1 rounded-[6px] bg-ink-fg/[0.06] px-1.5 text-micro text-ink-fg-1 hover:bg-ink-fg/10"
          >
            交给助手
            <CornerDownLeft size={11} aria-hidden />
          </button>
        ) : (
          <kbd className="mt-[3px] inline-grid h-4 min-w-4 shrink-0 place-items-center rounded-[4px] bg-ink-fg/[0.07] px-1 font-mono text-[10.5px] leading-none text-ink-fg-3">
            N
          </kbd>
        )}
      </div>

      {/* 拆解中：一行说明，标记静帧（顶部的标记已经在「查看中」呼吸）。
          退场时脱离文档流（popLayout），拆解结果的第一行就在原地淡入，不会先空一行再补位 */}
      <AnimatePresence initial={false} mode="popLayout">
        {splitting ? (
          <motion.div
            key="split"
            className="flex h-9 w-full items-center gap-2.5 px-2 text-meta text-ink-fg-2"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: m.fade }}
            transition={m.fade}
            data-quick-splitting=""
          >
            <span className="grid w-[22px] place-items-center">
              <AssistantMark state="checking" size={16} still />
            </span>
            正在拆成任务
          </motion.div>
        ) : null}
      </AnimatePresence>

      {proposals.length > 0 ? (
        <ul className="mt-0.5" data-proposals="">
          {proposals.map((p, i) => (
            <ProposalRow key={p.id} p={p} index={i} store={store} />
          ))}
        </ul>
      ) : null}
      {proposals.length > 1 ? (
        <motion.div
          className="flex items-center justify-end gap-1.5 px-2 pb-1 pt-0.5"
          // 跟在最后一行拆解结果后面出现
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={stagger.transition(proposals.length)}
        >
          <span className="mr-auto text-micro text-ink-fg-3">拆成了 {proposals.length} 件</span>
          <button
            type="button"
            className="td-btn"
            onClick={() => store.laterProposals(proposals.map((p) => p.id))}
          >
            全部稍后
          </button>
          <button
            type="button"
            className="td-btn td-cta"
            data-start-all=""
            onClick={() => store.startProposals(proposals.map((p) => p.id))}
          >
            全部开始
          </button>
        </motion.div>
      ) : null}

      <AnimatePresence initial={false}>
        {note && proposals.length === 0 && !splitting ? (
          <motion.p
            key={note.id}
            className="px-2 py-1 text-micro text-ink-fg-3"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={m.fade}
          >
            {note.text}
          </motion.p>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

function ProposalRow({
  p,
  index,
  store
}: {
  p: Proposal
  index: number
  store: TodayStore
}): React.JSX.Element {
  // 拆解结果按列表错开规则出现（第 6 项起与第 5 项同时）
  const stagger = useStagger()
  return (
    <motion.li
      data-flip-id={`task-${p.id}`}
      data-proposal={p.id}
      className="flex h-9 items-center gap-2.5 rounded-[var(--r-row)] px-2"
      {...stagger.enterProps(index, 6)}
    >
      <span className="grid w-[22px] shrink-0 place-items-center">
        <span className="h-[9px] w-[9px] rounded-full border-[1.5px] border-ink-fg-3" aria-hidden />
      </span>
      <span className="w-[210px] shrink-0 truncate text-meta font-medium text-ink-fg">
        {p.title}
      </span>
      <span className="min-w-0 flex-1 truncate text-meta text-ink-fg-2">
        {matterTitle(p.matterId)} · {p.plan}
      </span>
      <button type="button" className="td-btn" onClick={() => store.laterProposals([p.id])}>
        稍后
      </button>
      <button
        type="button"
        className="td-btn td-cta"
        data-start={p.id}
        onClick={() => store.startProposals([p.id])}
      >
        开始
      </button>
    </motion.li>
  )
}

// ── 区块 ──────────────────────────────────────────────────────────────────

const SUMMARY_ORDER: ReadonlyArray<[TaskStatus, string]> = [
  ['running', '进行中'],
  ['needs-me', '等我回答'],
  ['waiting-others', '等待他人'],
  ['blocked', '受阻'],
  ['review', '待审阅']
]

function statusOf(task: PageTask): TaskStatus | null {
  if (task.resolved) return null
  if (task.static) return task.static.status
  const snap: RunSnapshot | undefined = task.engine?.getSnapshot()
  if (!snap) return null
  switch (snap.phase) {
    case 'done':
      return 'review'
    case 'needs-me':
      return 'needs-me'
    case 'blocked':
    case 'failed':
      return 'blocked'
    case 'idle':
      return 'suggested'
    default:
      return 'running'
  }
}

export interface DoingSectionProps {
  store: TodayStore
  state: TodayState
  inputRef: React.RefObject<HTMLTextAreaElement | null>
  onTakeover(): void
  /** 步骤上的「去回答」：页面负责镜头和把卡调到最前 */
  onGoAnswer(decisionId: string): void
}

export function DoingSection({
  store,
  state,
  inputRef,
  onTakeover,
  onGoAnswer
}: DoingSectionProps): React.JSX.Element {
  const m = useLabMotion()
  const k = useKnobs(knobs)
  const rootRef = useRef<HTMLElement | null>(null)

  // ── Flip：渲染阶段拍旧状态，提交后播 ──
  const sig = `${state.tasks.map((t) => t.id).join('|')}#${state.quick.proposals.map((p) => p.id).join('|')}`
  const committed = useRef(sig)
  const pending = useRef<Flip.FlipState | null>(null)
  if (sig !== committed.current && pending.current === null && rootRef.current) {
    pending.current = Flip.getState(rootRef.current.querySelectorAll('[data-flip-id]'))
  }

  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    // 任务行的根节点是 TaskRow 的 <li>，用类名找到后打上 flip id
    for (const t of state.tasks) {
      root.querySelector(`.tt-${t.id}`)?.setAttribute('data-flip-id', `task-${t.id}`)
    }
    if (sig === committed.current) return
    const [prevTasks = '', prevProposals = ''] = committed.current.split('#')
    const before = new Set(prevTasks.split('|'))
    const beforeProposals = new Set(prevProposals.split('|'))
    committed.current = sig
    const fs = pending.current
    pending.current = null
    // 目标：所有任务行 + 之前就在的拆解结果行（剩下的几行补位）。
    // 新出现的拆解结果行不交给 Flip：它们自己用 motion 淡入，Flip 结束时会把行内样式还原成
    // 拍状态那一刻的样子（motion 的初始透明度 0），会把行又藏起来
    const rows = Array.from(root.querySelectorAll<HTMLElement>('[data-flip-id^="task-"]')).filter(
      (el) => {
        const pid = el.getAttribute('data-proposal')
        return pid === null || beforeProposals.has(pid)
      }
    )
    const entering = state.tasks.filter((t) => !before.has(t.id)).map((t) => t.id)
    if (m.reduced || !fs) {
      const els = entering
        .map((id) => root.querySelector<HTMLElement>(`.tt-${id}`))
        .filter((el): el is HTMLElement => el !== null)
      if (els.length)
        gsap.fromTo(els, { opacity: 0 }, { opacity: 1, duration: m.gsapSec(120), ease: 'none' })
      return
    }
    Flip.from(fs, {
      targets: rows,
      duration: m.gsapSec(k.flipMs),
      ease: m.gsapEase.standard,
      scale: true,
      // 没有来处的新行（由作答生出来的）：原地淡入，上移一点
      onEnter: (els) =>
        gsap.fromTo(
          els,
          { opacity: 0, y: 8 },
          { opacity: 1, y: 0, duration: m.gsapSec(k.flipMs), ease: m.gsapEase.out }
        )
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig])

  // 离开的行：先淡出（store 在 leaveMs 之后把它移出列表）
  const leaving = state.tasks
    .filter((t) => t.leaving)
    .map((t) => t.id)
    .join('|')
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    // 撤销了关闭（行又回来了）：把淡出过的透明度还原
    for (const t of state.tasks) {
      const el = root.querySelector<HTMLElement>(`.tt-${t.id}`)
      if (!t.leaving && el?.style.opacity === '0') gsap.set(el, { opacity: 1 })
    }
    if (!leaving) return
    const els = leaving
      .split('|')
      .map((id) => root.querySelector<HTMLElement>(`.tt-${id}`))
      .filter((el): el is HTMLElement => el !== null)
    gsap.to(els, {
      opacity: 0,
      duration: m.gsapSec(m.reduced ? 120 : k.leaveMs),
      ease: m.gsapEase.standard
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaving])

  const counts = new Map<TaskStatus, number>()
  for (const t of state.tasks) {
    const s = statusOf(t)
    if (s) counts.set(s, (counts.get(s) ?? 0) + 1)
  }
  const summary = SUMMARY_ORDER.filter(([s]) => counts.get(s))
    .map(([s, label]) => `${label} ${counts.get(s)}`)
    .join(' · ')

  return (
    <section ref={rootRef} aria-label="助手正在做" data-section="doing" className="td-section">
      <div className="mb-2 flex h-7 items-center gap-3">
        <h2 className="shrink-0 text-aux font-medium text-ink-fg">助手正在做</h2>
        <SwapLine
          text={summary || '没有在做的事'}
          className="min-w-0 flex-1"
          textClassName="text-micro"
        />
      </div>

      <QuickAdd store={store} state={state} inputRef={inputRef} onTakeover={onTakeover} />

      <ul className="space-y-0.5" data-task-list="">
        {state.tasks.map((t) =>
          t.kind === 'live' ? (
            <LiveTaskRow
              key={t.id}
              task={t}
              store={store}
              expanded={Boolean(state.expanded[t.id])}
              onGoAnswer={onGoAnswer}
            />
          ) : (
            <StaticTaskRow key={t.id} task={t} />
          )
        )}
      </ul>
    </section>
  )
}
