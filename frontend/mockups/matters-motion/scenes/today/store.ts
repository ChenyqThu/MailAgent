// 「今天」页的统一状态。牌堆、运行、简报、快速添加、今天的截止、顶部助手标记都从这一份推出来：
//
//   - 牌堆是共享层的状态机（createDecisionDeckStore），出口是 deck/ 的模拟实现，定时器都接在页面时钟上；
//   - 每个在跑的任务是一个 run/ 的 RunEngine，速度和可见性由页面同步；
//   - 跨区的连带变化都在这里接线：运行问我 → 牌堆底部加一张卡；回答这张卡 → 运行继续；
//     运行完成 → 待审阅，稍后来一张「确认关闭」卡；关闭 → 任务已解决、离开列表；
//     「让助手去 Notion 里找」→ 列表里多一件在跑的任务；发出给林若溪的回复 → 17:00 的截止打勾。
//   - 顶部的标记状态和状态句由 deriveTop() 从同一份状态算出来。
//
// 真人操作和自动演示调用的是同一组方法（deck 的 primary / setAside / promote，本文件的
// submitQuick / startProposals / setBriefing ……），演示没有另一套动画。
// 纯 TypeScript，不依赖 React。

import type { AssistantState } from '@shared/agent-activity'

import type { AssistantTask, RunOutput } from '../../fixtures'
import { matterById } from '../../fixtures'
import {
  type DecisionDeckStore,
  type DeckCard,
  type DeckClock,
  type DeckEvent,
  type DeckState,
  type DeckTiming,
  type SimTiming,
  createDecisionDeckStore,
  createSimActions,
  toDecisionModel
} from '../deck/api'
import { type RunSnapshot, type RunVariant, RunEngine } from '../run/api'
import { PageClock } from './clock'
import {
  INITIAL_STATIC_TASKS,
  MORNING_CARDS,
  closeCardFor,
  closeCardId,
  findDataVariant,
  genericVariant,
  guessMatter,
  isCloseCard,
  isReviewPrep,
  reviewPrepVariant,
  runQuestionCard,
  splitInput
} from './data'

// ── 类型 ──────────────────────────────────────────────────────────────────

export interface PageTask {
  id: string
  title: string
  matterId: string
  /** live：有运行引擎；static：fixtures 里的静态任务（等待他人、待审阅） */
  kind: 'live' | 'static'
  engine?: RunEngine
  variant?: RunVariant
  static?: AssistantTask
  origin: 'initial' | 'quick-add' | 'deck'
  /** 由哪张卡的作答生出来（撤销时据此撤回） */
  originKey?: string
  /** 关闭卡上选了「关闭」：先显示「已解决」，停一会儿再离开列表 */
  resolved?: boolean
  /** 正在离开列表（淡出中） */
  leaving?: boolean
  /** 运行问我的那张卡被放一边了 */
  askAside?: boolean
}

export interface Proposal {
  id: string
  title: string
  matterId: string
  /** 「5 步 · 前三步并行」 */
  plan: string
}

export interface QuickState {
  draft: string
  phase: 'idle' | 'splitting' | 'proposed'
  proposals: Proposal[]
  /** 输入框下面的一句结果（例如「2 件已放到稍后」） */
  note: { id: number; text: string } | null
}

export type DeadlineState = 'open' | 'working' | 'done' | 'declined' | 'review'

export interface PageNotice {
  id: number
  text: string
  tone: 'info' | 'ok' | 'warn'
}

export interface TodayState {
  tasks: PageTask[]
  quick: QuickState
  briefing: { expanded: boolean; revealed: boolean; playKey: number }
  /** 刚完成的任务：顶部标记短暂显示「完成」 */
  lastDone: { id: number; taskId: string; outputs: number } | null
  /** 截止的状态（按 AGENDA 的 id） */
  deadlines: Record<string, DeadlineState>
  /** 牌堆区的一句页面级提示（例如「不能撤销：任务已经跑完」），比牌堆自己的提示新时显示 */
  notice: PageNotice | null
  /** 任务行展开 */
  expanded: Record<string, boolean>
  /** 页面被冻结（演示的「暂停」） */
  frozen: boolean
  /** 运行快照变化时加一：React 侧据此重渲染 */
  tick: number
}

export interface TodayEnv {
  speed: number
  visible: boolean
  focusDwell: number
  minToolMs: number
  splitMs: number
  closeDelay: number
  doneHold: number
  resolvedLinger: number
  leaveMs: number
}

export type TodayEvent =
  /** 任务进入列表（快速添加或作答生出来的） */
  | { type: 'task-added'; ids: string[]; origin: PageTask['origin'] }
  /** 「去回答」：那张卡调到了最前 */
  | { type: 'go-answer'; decisionId: string }
  | { type: 'reset' }

export interface TopStatus {
  mark: AssistantState
  label: string
  count?: number
  /** 在跑的任务数（不含停在「需要我」的） */
  doing: number
  waiting: number
}

// ── 实现 ──────────────────────────────────────────────────────────────────

const DEFAULT_ENV: TodayEnv = {
  speed: 1,
  visible: true,
  focusDwell: 900,
  minToolMs: 400,
  splitMs: 900,
  closeDelay: 1800,
  doneHold: 1600,
  resolvedLinger: 1400,
  leaveMs: 220
}

function initialTasks(): PageTask[] {
  return INITIAL_STATIC_TASKS.map((t) => ({
    id: t.id,
    title: t.title,
    matterId: t.matterId,
    kind: 'static',
    static: t,
    origin: 'initial'
  }))
}

function initialState(): TodayState {
  return {
    tasks: initialTasks(),
    quick: { draft: '', phase: 'idle', proposals: [], note: null },
    briefing: { expanded: false, revealed: false, playKey: 0 },
    lastDone: null,
    deadlines: { 'dl-lin': 'open', 'dl-review': 'open' },
    notice: null,
    expanded: {},
    frozen: false,
    tick: 0
  }
}

export interface TodayStore {
  getState(): TodayState
  subscribe(fn: () => void): () => void
  on(fn: (e: TodayEvent) => void): () => void
  readonly deck: DecisionDeckStore
  readonly clock: PageClock

  /** 同步实验台的速度、可见性和场景旋钮 */
  setEnv(env: Partial<TodayEnv>): void
  /** 牌堆状态机的时长，和模拟出口的时长 */
  setDeckTiming(timing: Partial<DeckTiming>, sim: SimTiming): void
  /** 冻结页面时钟和全部运行（演示的「暂停」） */
  setFrozen(frozen: boolean): void

  /** 回到早上的样子 */
  reset(): void

  // 简报
  setBriefing(expanded: boolean): void
  setRevealed(revealed: boolean): void
  /** 「逐张过」：收起简报 */
  reviewDecisions(): void

  // 快速添加
  setDraft(text: string): void
  submitQuick(): void
  startProposals(ids: readonly string[]): void
  laterProposals(ids: readonly string[]): void
  cancelQuick(): void

  // 任务
  toggleExpanded(taskId: string, open?: boolean): void
  /** 任务行上的「去回答」：牌堆里那张卡调到最前 */
  goAnswer(decisionId: string): void
  /** 某个运行的快照（live 任务） */
  snapshotOf(taskId: string): RunSnapshot | null
  /** 运行问我的卡属于哪件任务 */
  taskForQuestion(decisionId: string): PageTask | undefined

  /** 组件挂载 / 卸载（StrictMode 下会走两遍，两者对称） */
  attach(): void
  detach(): void

  /** Z 之前先问：上一次作答能不能撤（已经有结果的不能撤）。能撤返回 null */
  undoBlocker(): string | null
  /** 显示一句页面级提示 */
  say(text: string, tone?: PageNotice['tone']): void

  dispose(): void
}

export function createTodayStore(): TodayStore {
  const clock = new PageClock()
  const deckClock: DeckClock = { after: (ms, fn) => clock.after(ms, fn) }
  let simTiming: SimTiming = { undoMs: 0, rejudgeMs: 0, batchGapMs: 0 }
  const deck = createDecisionDeckStore({
    cards: MORNING_CARDS.map(toDecisionModel),
    actions: createSimActions(deckClock, () => simTiming),
    clock: deckClock,
    timing: { answerDelayMs: 0 }
  })

  let env: TodayEnv = { ...DEFAULT_ENV }
  let state: TodayState = initialState()
  let serial = 0
  let noticeId = 0
  let lastDeckNotice = deck.getState().notice?.id ?? 0
  /** 当前这一轮的定时器：重置时一起取消 */
  let epochTimers: Array<() => void> = []
  const engineOff = new Map<string, () => void>()

  const listeners = new Set<() => void>()
  const eventListeners = new Set<(e: TodayEvent) => void>()

  const set = (patch: Partial<TodayState>): void => {
    state = { ...state, ...patch }
    for (const l of listeners) l()
  }
  const emit = (e: TodayEvent): void => {
    for (const l of eventListeners) l(e)
  }
  const later = (ms: number, fn: () => void): void => {
    epochTimers.push(clock.after(ms, fn))
  }
  const patchTask = (id: string, patch: Partial<PageTask>): void => {
    set({ tasks: state.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) })
  }
  const findTask = (id: string): PageTask | undefined => state.tasks.find((t) => t.id === id)

  const configureEngine = (engine: RunEngine): void => {
    engine.configure({
      speed: env.speed,
      // 冻结和窗口不可见一样：时钟不走，任务行上的状态不变（不会显示成「已暂停」）
      visible: env.visible && !state.frozen,
      focusDwell: env.focusDwell,
      minToolMs: env.minToolMs
    })
  }

  // ── 任务的生灭 ──────────────────────────────────────────────────────────

  const wireEngine = (task: PageTask, engine: RunEngine): void => {
    engineOff.get(task.id)?.()
    const offState = engine.subscribe(() => set({ tick: state.tick + 1 }))
    const offEvents = engine.onAny((e) => {
      switch (e.type) {
        case 'needs-me': {
          const card = runQuestionCard(e.decisionId)
          if (!card) return
          // 新卡到来：加到牌堆底部，前牌不动，只有计数跳一下（spec §8.3）
          if (!deck.getState().queue.some((q) => q.card.id === card.id)) {
            deck.append(toDecisionModel(card))
          }
          patchTask(task.id, { askAside: false })
          return
        }
        case 'done': {
          const id = ++serial
          set({ lastDone: { id, taskId: task.id, outputs: e.outputs.length } })
          later(env.doneHold, () => {
            if (state.lastDone?.id === id) set({ lastDone: null })
          })
          if (isReviewPrep(task.title)) setDeadline('dl-review', 'review')
          // 待审阅之后来一张「确认关闭」卡
          later(env.closeDelay, () => {
            const cur = findTask(task.id)
            if (!cur || cur.resolved) return
            if (deck.getState().queue.some((q) => q.card.id === closeCardId(task.id))) return
            deck.append(toDecisionModel(closeCardFor(task, e.summary, e.outputs)))
          })
          return
        }
        default:
          return
      }
    })
    engineOff.set(task.id, () => {
      offState()
      offEvents()
    })
  }

  const createLive = (
    id: string,
    title: string,
    variant: RunVariant,
    origin: PageTask['origin'],
    originKey?: string
  ): PageTask => {
    const engine = new RunEngine(variant, {
      focusDwell: env.focusDwell,
      minToolMs: env.minToolMs
    })
    const task: PageTask = {
      id,
      title,
      matterId: variant.script.matterId,
      kind: 'live',
      engine,
      variant,
      origin,
      originKey
    }
    configureEngine(engine)
    wireEngine(task, engine)
    return task
  }

  const dropEngine = (task: PageTask): void => {
    engineOff.get(task.id)?.()
    engineOff.delete(task.id)
    task.engine?.detach()
  }

  /** 加到列表最上面并开始跑 */
  const addTasks = (tasks: PageTask[], origin: PageTask['origin']): void => {
    if (tasks.length === 0) return
    set({ tasks: [...tasks, ...state.tasks] })
    for (const t of tasks) {
      t.engine?.start()
      if (isReviewPrep(t.title)) setDeadline('dl-review', 'working')
    }
    emit({ type: 'task-added', ids: tasks.map((t) => t.id), origin })
  }

  const removeTask = (id: string): void => {
    const task = findTask(id)
    if (!task) return
    dropEngine(task)
    const expanded = { ...state.expanded }
    delete expanded[id]
    set({ tasks: state.tasks.filter((t) => t.id !== id), expanded })
  }

  /** 关闭：先显示「已解决」，停一会儿淡出，再离开列表 */
  const resolveTask = (id: string): void => {
    const task = findTask(id)
    if (!task || task.resolved) return
    patchTask(id, { resolved: true, leaving: false })
    if (isReviewPrep(task.title)) setDeadline('dl-review', 'done')
    later(env.resolvedLinger, () => {
      const cur = findTask(id)
      if (!cur?.resolved) return
      patchTask(id, { leaving: true })
      later(env.leaveMs, () => {
        if (findTask(id)?.leaving) removeTask(id)
      })
    })
  }

  const setDeadline = (id: string, s: DeadlineState): void => {
    set({ deadlines: { ...state.deadlines, [id]: s } })
  }

  // ── 牌堆 → 页面 ─────────────────────────────────────────────────────────

  const taskForQuestion = (decisionId: string): PageTask | undefined =>
    state.tasks.find((t) => {
      const snap = t.engine?.getSnapshot()
      return snap?.run.steps.some((s) => s.decisionId === decisionId)
    }) ??
    // 已经答过（运行在继续）：按变体里问过的卡找
    state.tasks.find((t) =>
      t.variant?.script.events.some(
        (e) => e.type === 'step-needs-me' && e.decisionId === decisionId
      )
    )

  const taskForClose = (cardId: string): PageTask | undefined =>
    state.tasks.find((t) => closeCardId(t.id) === cardId)

  /** 回答过的运行提问：撤销时把运行退回到「需要我」 */
  const answeredRuns = new Map<string, string>() // entry key → task id

  const onDeck = (e: DeckEvent): void => {
    switch (e.type) {
      case 'answer': {
        const card = e.entry.card
        const runTask = taskForQuestion(card.id)
        if (runTask && runTask.engine) {
          if (e.role === 'later') {
            patchTask(runTask.id, { askAside: true })
          } else {
            answeredRuns.set(e.entry.key, runTask.id)
            runTask.engine.answer()
          }
          return
        }
        if (isCloseCard(card.id)) {
          const task = taskForClose(card.id)
          if (task && e.option.id === 'close') resolveTask(task.id)
          return
        }
        if (card.id === 'dc-missing-data' && e.option.id === 'find') {
          const id = `t-find-${++serial}`
          addTasks(
            [
              createLive(id, '补齐评审材料的门店流量数据', findDataVariant(id), 'deck', e.entry.key)
            ],
            'deck'
          )
          return
        }
        if (card.id === 'dc-start-quote' && e.option.id === 'start') {
          const id = `t-quote-${++serial}`
          const title = '整理北辰电子的三版报价对比'
          addTasks(
            [createLive(id, title, genericVariant(id, title, serial), 'deck', e.entry.key)],
            'deck'
          )
          return
        }
        if (card.id === 'dc-reply-lin' && e.option.id === 'no') setDeadline('dl-lin', 'declined')
        return
      }
      case 'sent':
        if (e.pending.entry.card.id === 'dc-reply-lin') setDeadline('dl-lin', 'done')
        return
      case 'undo': {
        const card = e.entry.card
        const runTaskId = answeredRuns.get(e.entry.key)
        if (runTaskId) {
          answeredRuns.delete(e.entry.key)
          rewindToQuestion(runTaskId)
          return
        }
        const spawned = state.tasks.find((t) => t.originKey === e.entry.key)
        if (spawned) {
          removeTask(spawned.id)
          return
        }
        if (isCloseCard(card.id)) {
          const task = taskForClose(card.id)
          if (task) patchTask(task.id, { resolved: false, leaving: false })
          if (task && isReviewPrep(task.title)) setDeadline('dl-review', 'review')
          return
        }
        if (card.id === 'dc-reply-lin') setDeadline('dl-lin', 'open')
        if (runTaskFor(card.id)) patchTask(runTaskFor(card.id)!.id, { askAside: false })
        return
      }
      default:
        return
    }
  }
  const runTaskFor = (decisionId: string): PageTask | undefined => taskForQuestion(decisionId)

  /**
   * 撤销「回答运行的提问」：运行退回到停在这一步。引擎不能倒带，所以换一个引擎，
   * 把问我之前的事件一次放完（工具行不做最短停留），停在「需要我」，回答后接原来的后半段。
   */
  const rewindToQuestion = (taskId: string): void => {
    const task = findTask(taskId)
    if (!task?.engine || !task.variant) return
    const script = task.variant.script
    const askAt = script.events.findIndex((ev) => ev.type === 'step-needs-me')
    if (askAt < 0) return
    const head = script.events.slice(0, askAt + 1).map((ev) => ({ ...ev, at: 0 }))
    const variant: RunVariant = { ...task.variant, script: { ...script, events: head } }
    dropEngine(task)
    const engine = new RunEngine(variant, { focusDwell: env.focusDwell, minToolMs: 0 })
    configureEngine(engine)
    engine.configure({ minToolMs: 0 })
    const next: PageTask = { ...task, engine, variant: { ...task.variant } }
    wireEngine(next, engine)
    set({ tasks: state.tasks.map((t) => (t.id === taskId ? next : t)) })
    engine.start()
    configureEngine(engine)
    // 引擎的 variant 是截断的脚本；后半段（resume）照旧
  }

  let offDeck: (() => void) | null = null
  let offDeckState: (() => void) | null = null
  const attach = (): void => {
    if (offDeck) return
    offDeck = deck.on(onDeck)
    offDeckState = deck.subscribe(() => {
      const n = deck.getState().notice?.id ?? 0
      if (n !== lastDeckNotice) {
        lastDeckNotice = n
        // 牌堆有了更新的提示：页面级提示让位
        if (state.notice) set({ notice: null })
      }
    })
    clock.setDetached(false)
    for (const t of state.tasks) t.engine?.attach()
  }
  const detach = (): void => {
    offDeck?.()
    offDeckState?.()
    offDeck = null
    offDeckState = null
    clock.setDetached(true)
    for (const t of state.tasks) t.engine?.detach()
  }

  // ── 对外 ────────────────────────────────────────────────────────────────

  const store: TodayStore = {
    getState: () => state,
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    on(fn) {
      eventListeners.add(fn)
      return () => eventListeners.delete(fn)
    },
    deck,
    clock,

    setEnv(patch) {
      env = { ...env, ...patch }
      clock.setSpeed(env.speed)
      clock.setHidden(!env.visible)
      for (const t of state.tasks) if (t.engine) configureEngine(t.engine)
    },
    setDeckTiming(timing, sim) {
      deck.setTiming(timing)
      simTiming = sim
    },
    setFrozen(frozen) {
      if (frozen === state.frozen) return
      clock.setFrozen(frozen)
      set({ frozen })
      for (const t of state.tasks) if (t.engine) configureEngine(t.engine)
    },

    reset() {
      for (const off of epochTimers) off()
      epochTimers = []
      for (const t of state.tasks) dropEngine(t)
      answeredRuns.clear()
      const frozen = state.frozen
      state = {
        ...initialState(),
        frozen,
        briefing: { ...initialState().briefing, playKey: state.briefing.playKey + 1 }
      }
      for (const l of listeners) l()
      deck.reset(MORNING_CARDS.map(toDecisionModel))
      emit({ type: 'reset' })
    },

    setBriefing(expanded) {
      if (expanded === state.briefing.expanded) return
      set({ briefing: { ...state.briefing, expanded } })
    },
    setRevealed(revealed) {
      set({ briefing: { ...state.briefing, revealed } })
    },
    reviewDecisions() {
      set({ briefing: { ...state.briefing, expanded: false, revealed: true } })
    },

    setDraft(text) {
      if (state.quick.phase === 'splitting') return
      set({ quick: { ...state.quick, draft: text } })
    },
    submitQuick() {
      const items = splitInput(state.quick.draft)
      if (items.length === 0 || state.quick.phase === 'splitting') return
      set({ quick: { ...state.quick, phase: 'splitting', note: null } })
      later(env.splitMs, () => {
        const proposals: Proposal[] = items.map((raw) => {
          const prep = isReviewPrep(raw)
          const id = `t-q${++serial}`
          return {
            id,
            title: prep ? reviewPrepVariant(id).script.title : raw,
            matterId: prep ? 'm-q-review' : guessMatter(raw),
            plan: prep ? '5 步 · 前三步并行' : '3 步 · 前两步并行'
          }
        })
        set({
          quick: {
            draft: '',
            phase: 'proposed',
            proposals: [...state.quick.proposals, ...proposals],
            note: null
          }
        })
      })
    },
    startProposals(ids) {
      const picked = state.quick.proposals.filter((p) => ids.includes(p.id))
      if (picked.length === 0) return
      const rest = state.quick.proposals.filter((p) => !ids.includes(p.id))
      const tasks = picked.map((p, i) => {
        const variant =
          isReviewPrep(p.title) && !state.tasks.some((t) => isReviewPrep(t.title))
            ? reviewPrepVariant(p.id)
            : genericVariant(p.id, p.title, i)
        return createLive(p.id, p.title, variant, 'quick-add')
      })
      set({
        quick: {
          ...state.quick,
          proposals: rest,
          phase: rest.length ? 'proposed' : 'idle',
          note: null
        }
      })
      addTasks(tasks, 'quick-add')
    },
    laterProposals(ids) {
      const picked = state.quick.proposals.filter((p) => ids.includes(p.id))
      if (picked.length === 0) return
      const rest = state.quick.proposals.filter((p) => !ids.includes(p.id))
      const text =
        picked.length === 1
          ? `「${picked[0]!.title}」已放到稍后，明早再提醒`
          : `${picked.length} 件已放到稍后，明早再提醒`
      set({
        quick: {
          ...state.quick,
          proposals: rest,
          phase: rest.length ? 'proposed' : 'idle',
          note: { id: ++noticeId, text }
        }
      })
    },
    cancelQuick() {
      set({ quick: { draft: '', phase: 'idle', proposals: [], note: null } })
    },

    toggleExpanded(taskId, open) {
      const next = open ?? !state.expanded[taskId]
      set({ expanded: { ...state.expanded, [taskId]: next } })
    },
    goAnswer(decisionId) {
      const card = runQuestionCard(decisionId)
      deck.promote(decisionId, card ? toDecisionModel(card) : undefined)
      const task = taskForQuestion(decisionId)
      if (task?.askAside) patchTask(task.id, { askAside: false })
      emit({ type: 'go-answer', decisionId })
    },
    snapshotOf(taskId) {
      return findTask(taskId)?.engine?.getSnapshot() ?? null
    },
    taskForQuestion,

    undoBlocker() {
      const ds = deck.getState()
      const item = ds.history[ds.history.length - 1]
      if (!item) return null
      const runTaskId = answeredRuns.get(item.entry.key)
      if (runTaskId) {
        const phase = findTask(runTaskId)?.engine?.getSnapshot().phase
        if (phase === 'done') return `不能撤销：「${findTask(runTaskId)!.title}」已经跑完`
        if (!findTask(runTaskId)) return '不能撤销：这件任务已经关闭'
        return null
      }
      const spawned = state.tasks.find((t) => t.originKey === item.entry.key)
      if (spawned?.engine?.getSnapshot().phase === 'done') {
        return `不能撤销：「${spawned.title}」已经做完，结果在「助手正在做」里`
      }
      if (isCloseCard(item.entry.card.id) && !taskForClose(item.entry.card.id)) {
        return '不能撤销：任务已经归入「已解决」'
      }
      return null
    },
    say(text, tone = 'info') {
      set({ notice: { id: ++noticeId, text, tone } })
    },

    attach,
    detach,

    dispose() {
      detach()
      for (const off of epochTimers) off()
      for (const t of state.tasks) dropEngine(t)
      deck.dispose()
      clock.dispose()
    }
  }
  return store
}

// ── 顶部状态：标记和状态句 ────────────────────────────────────────────────

/**
 * 顶部助手标记由全局状态推出（spec §8.2）：
 * 有未答的卡 → 等我；刚完成一件 → 完成；在拆快速添加 → 查看中；有步骤在跑 → 执行中 / 写稿中 / 卡住；都没有 → 休息。
 */
export function deriveTop(state: TodayState, deck: DeckState): TopStatus {
  const waiting = deck.queue.length
  let doing = 0
  let drafting = 0
  let stuck = 0
  for (const t of state.tasks) {
    const snap = t.engine?.getSnapshot()
    if (!snap || t.resolved) continue
    if (snap.phase === 'running' || snap.phase === 'stalled') {
      doing++
      if (snap.phase === 'stalled') stuck++
      const focus = snap.focusIndex >= 0 ? snap.run.steps[snap.focusIndex] : undefined
      if (focus?.work?.startsWith('正在写')) drafting++
    }
  }
  if (waiting > 0)
    return { mark: 'waiting', label: `${waiting} 件事需要我`, count: waiting, doing, waiting }
  if (state.lastDone) {
    const n = state.lastDone.outputs
    return { mark: 'done', label: n > 0 ? `已完成 · ${n} 份产出` : '已完成', doing, waiting }
  }
  if (state.quick.phase === 'splitting')
    return { mark: 'checking', label: '正在拆成任务', doing, waiting }
  if (doing > 0) {
    const mark: AssistantState =
      stuck === doing ? 'stuck' : drafting === doing ? 'drafting' : 'running'
    return { mark, label: `助手正在做 ${doing} 件事`, doing, waiting }
  }
  return { mark: 'resting', label: '没有事情在等', doing, waiting }
}

export function matterTitle(id: string): string {
  return matterById(id)?.title ?? '零散'
}

export type { RunOutput }
export type { DeckCard }
