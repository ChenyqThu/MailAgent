// 牌堆状态机。和界面分开：界面（DecisionDeck）只订阅状态和事件，真人操作、键盘、拖动、
// 外部自动演示都调用同一组动作方法，所以「今天」工作台和托盘弹窗可以直接复用。
//
//   const deck = createDeckStore({ cards })
//   deck.on((e) => { if (e.type === 'queue') log(e) })   // 监听事件
//   deck.append(card)                                    // 新卡到来（加到底部）
//   deck.primary({ via: 'auto' })                        // 和按 Enter 完全相同
//
// 定时器（待确认退回、撤销窗口、逐封发送、重新判断）经注入的 clock 调度，毫秒都是 1× 值；
// useDeck() 注入的 clock 会按实验台速度换算，所以慢放对牌堆的节拍同样生效。

import type { DecisionOption, OutboundDraft } from '../../fixtures'
import {
  type DeckCard,
  type DeckDirection,
  type DeckEntry,
  type DeckVia,
  type DragRelease,
  EXIT_LATER,
  type OptionRole,
  type RejudgeOutcome,
  describeDrafts,
  findOption,
  optionRole,
  orderedOptions
} from './model'

// ── 类型 ──────────────────────────────────────────────────────────────────

export interface DeckClock {
  /** rawMs（1× 毫秒）后执行一次，返回取消函数 */
  after(rawMs: number, fn: () => void): () => void
}

export interface DeckTiming {
  /** 撤销窗口（undo 令牌） */
  undoMs: number
  /** 待确认多久不操作就退回 */
  armMs: number
  /** 重新判断、回答提问的假装耗时 */
  rejudgeMs: number
  /** 批量发送相邻两封的间隔 */
  batchGapMs: number
  /** 「已发送」「已撤销」等结果停留多久再收起 */
  lingerMs: number
}

export const DEFAULT_TIMING: DeckTiming = {
  undoMs: 5000,
  armMs: 4000,
  rejudgeMs: 1600,
  batchGapMs: 1400,
  lingerMs: 2200
}

export type PendingPhase = 'window' | 'sending' | 'sent' | 'stopped' | 'undone'

/** 一次对外动作：确认后先排队，窗口期内可以撤销，之后逐封发送 */
export interface PendingSend {
  id: string
  entry: DeckEntry
  option: DecisionOption
  drafts: OutboundDraft[]
  phase: PendingPhase
  /** 窗口期总长与剩余（1× 毫秒） */
  totalMs: number
  leftMs: number
  /** 已经发出的草稿 id */
  sent: string[]
}

export interface HistoryItem {
  id: string
  entry: DeckEntry
  option: DecisionOption
  direction: DeckDirection
  /** 对外动作对应的排队项 */
  pendingId?: string
  /** 自由输入的内容 */
  note?: string
}

export interface DeckNotice {
  id: number
  text: string
  tone: 'info' | 'ok' | 'warn'
}

export type EditMode = 'draft' | 'note' | 'ask'

export interface DeckState {
  /** [0] 是前牌 */
  queue: DeckEntry[]
  /** 已处理（作答、放一边、发送都算；撤销会减回去） */
  handled: number
  /** 待确认：只有对外动作的卡会进入 */
  armed: { key: string; optionId: string } | null
  /** 正在改：草稿、给助手的话、提问 */
  editing: { key: string; mode: EditMode } | null
  /** 正在重新判断的卡 */
  rejudging: Record<string, true>
  /** 「先问个问题」：问了什么，助手答了什么 */
  asks: Record<string, { question: string; reply?: string }>
  /** 审阅改动卡：每一项是否接受（缺省全部接受） */
  picks: Record<string, boolean[]>
  /** 审阅改动卡：是否处于逐项选择 */
  pickMode: Record<string, boolean>
  /** 批量卡：是否展开逐封查看 */
  expanded: Record<string, boolean>
  /** 改过的草稿正文，键为 `${entry.key}/${draft.id}` */
  draftEdits: Record<string, string>
  /** 对外动作的排队与发送 */
  pending: PendingSend[]
  /** 撤销栈，最后一项是最近一次作答 */
  history: HistoryItem[]
  /** 牌堆顶部的一句状态 */
  notice: DeckNotice | null
}

export interface ActOpts {
  via?: DeckVia
  /** 拖动松手时的位置和速度 */
  drag?: DragRelease
}

export type DeckEvent =
  /** 本地作答（非对外动作）：卡片抛出，可 Z 撤销 */
  | {
      type: 'answer'
      entry: DeckEntry
      option: DecisionOption
      role: Extract<OptionRole, 'answer' | 'later'>
      direction: DeckDirection
      via: DeckVia
      drag?: DragRelease
      note?: string
      /** 「以后都这样」生成的规则适用范围 */
      rule?: string
    }
  /** 对外动作进入待确认 */
  | { type: 'arm'; entry: DeckEntry; option: DecisionOption; via: DeckVia }
  | { type: 'disarm'; entry: DeckEntry; reason: 'esc' | 'timeout' | 'switch' }
  /** 对外动作确认：卡片抛出，进入撤销窗口 */
  | {
      type: 'queue'
      entry: DeckEntry
      option: DecisionOption
      pending: PendingSend
      direction: DeckDirection
      via: DeckVia
      drag?: DragRelease
    }
  | { type: 'send'; pending: PendingSend; draft: OutboundDraft; index: number; total: number }
  | { type: 'sent'; pending: PendingSend }
  | {
      type: 'stop'
      pending: PendingSend
      sent: OutboundDraft[]
      unsent: OutboundDraft[]
    }
  /** 撤销：卡片回到前牌 */
  | {
      type: 'undo'
      entry: DeckEntry
      item: HistoryItem
      outbound: boolean
      via: DeckVia
    }
  | { type: 'undo-refused'; reason: string }
  /** J / K：只换前牌 */
  | { type: 'cycle'; dir: 1 | -1; from: DeckEntry; to: DeckEntry; via: DeckVia }
  /** 新卡：加到底部（只有计数跳一下）或调到最前 */
  | { type: 'arrive'; entry: DeckEntry; at: 'bottom' | 'front'; moved: boolean }
  | { type: 'stale'; entry: DeckEntry }
  | { type: 'rejudge-start'; entry: DeckEntry; via: DeckVia }
  | {
      type: 'rejudged'
      entry: DeckEntry
      outcome: RejudgeOutcome
      /** 撤下时是否是前牌（界面据此决定要不要播撤下动画） */
      wasFront: boolean
    }
  /** 不离开牌堆的按键（逐项选择、逐封查看、改一下）：界面只播「按下」 */
  | { type: 'press'; entry: DeckEntry; option: DecisionOption; via: DeckVia }
  | { type: 'edit'; entry: DeckEntry; mode: EditMode }
  | { type: 'ask'; entry: DeckEntry; question: string }
  | { type: 'reply'; entry: DeckEntry; reply: string }
  | { type: 'empty' }
  | { type: 'reset'; queue: DeckEntry[] }

export interface DeckStore {
  getState(): DeckState
  /** 状态订阅（给 useSyncExternalStore） */
  subscribe(listener: () => void): () => void
  /** 事件订阅：作答、排队、发送、撤销……返回取消函数 */
  on(listener: (e: DeckEvent) => void): () => void

  // 外部驱动
  /** 换一副牌（重置一切，包括排队中的发送） */
  reset(cards: readonly DeckCard[]): void
  /** 新卡到来：缺省加到底部，前牌不动 */
  append(card: DeckCard, at?: 'bottom' | 'front'): DeckEntry
  /** 把某张卡调到最前（不在牌堆里就新发一张） */
  promote(cardId: string, fallback?: DeckCard): void
  /** 替换一张卡的内容（例如让它过期） */
  replaceCard(key: string, card: DeckCard): void
  /** 换时长参数（调参面板改了之后） */
  setTiming(timing: Partial<DeckTiming>): void

  // 与真人操作相同的入口
  next(opts?: ActOpts): void
  prev(opts?: ActOpts): void
  /** 按选项 id 作答前牌（含出口 ask / edit / later 和过期卡的 rejudge） */
  choose(optionId: string, opts?: ActOpts): void
  /** Enter：待确认时确认，过期卡重新判断，否则选推荐项 */
  primary(opts?: ActOpts): void
  /** 数字键：1 是主按钮，其后依次是其余选项 */
  pickIndex(n: number, opts?: ActOpts): void
  /** S：放一边 */
  setAside(opts?: ActOpts): void
  /** E：改一下（对外卡改草稿，其余卡写一句给助手的话） */
  edit(): void
  /** 先问个问题 */
  ask(): void
  /** 前牌进入或退出编辑（自由输入框获得焦点时用 'note'） */
  setEditing(mode: EditMode | null): void
  /** Esc：退出待确认，或退出编辑 */
  escape(): void
  /** 确认待确认的对外动作 */
  confirm(opts?: ActOpts): void
  /** Z：撤销上一次作答 */
  undo(opts?: ActOpts): void
  /** 撤销某一次排队（撤销条上的按钮） */
  undoPending(pendingId: string): void
  /** 批量发送：停止其余 */
  stopRest(pendingId: string): void
  /** 提交自由输入（提问或给助手的话） */
  submitNote(text: string): void
  setDraftBody(key: string, draftId: string, body: string): void
  togglePick(key: string, index: number): void
  /** 清掉所有定时器（组件卸载时） */
  dispose(): void
}

// ── 实现 ──────────────────────────────────────────────────────────────────

const realClock: DeckClock = {
  after(rawMs, fn) {
    const id = window.setTimeout(fn, rawMs)
    return () => window.clearTimeout(id)
  }
}

export interface CreateDeckOptions {
  cards: readonly DeckCard[]
  clock?: DeckClock
  timing?: Partial<DeckTiming>
}

function emptyState(queue: DeckEntry[]): DeckState {
  return {
    queue,
    handled: 0,
    armed: null,
    editing: null,
    rejudging: {},
    asks: {},
    picks: {},
    pickMode: {},
    expanded: {},
    draftEdits: {},
    pending: [],
    history: [],
    notice: null
  }
}

function omit<T>(rec: Record<string, T>, key: string): Record<string, T> {
  if (!(key in rec)) return rec
  const next = { ...rec }
  delete next[key]
  return next
}

/** 改过的草稿替换进卡里 */
export function draftsOf(state: DeckState, entry: DeckEntry): OutboundDraft[] {
  return (entry.card.drafts ?? []).map((d) => {
    const body = state.draftEdits[`${entry.key}/${d.id}`]
    return body === undefined ? d : { ...d, body }
  })
}

/** 审阅改动卡当前勾选了哪些（缺省全选） */
export function picksOf(state: DeckState, entry: DeckEntry): boolean[] {
  const n = entry.card.changes?.length ?? 0
  return state.picks[entry.key] ?? Array.from({ length: n }, () => true)
}

export function createDeckStore({
  cards,
  clock = realClock,
  timing: initialTiming
}: CreateDeckOptions): DeckStore {
  let serial = 0
  let noticeId = 0
  const newKey = (card: DeckCard): string => `${card.id}#${++serial}`
  const entriesOf = (list: readonly DeckCard[]): DeckEntry[] =>
    list.map((card) => ({ key: newKey(card), card }))

  let timing: DeckTiming = { ...DEFAULT_TIMING, ...initialTiming }
  let state: DeckState = emptyState(entriesOf(cards))
  const stateListeners = new Set<() => void>()
  const eventListeners = new Set<(e: DeckEvent) => void>()

  /** 定时器分组：排队项 id、'arm'、'rejudge:<key>'、'ask:<key>' */
  const timers = new Map<string, Set<() => void>>()
  const schedule = (group: string, rawMs: number, fn: () => void): void => {
    let set = timers.get(group)
    if (!set) {
      set = new Set()
      timers.set(group, set)
    }
    const s = set
    const cancel = clock.after(rawMs, () => {
      s.delete(cancel)
      fn()
    })
    s.add(cancel)
  }
  const clearGroup = (group: string): void => {
    const set = timers.get(group)
    if (!set) return
    for (const c of set) c()
    timers.delete(group)
  }
  const clearAll = (): void => {
    for (const group of [...timers.keys()]) clearGroup(group)
  }

  const set = (patch: Partial<DeckState>): void => {
    state = { ...state, ...patch }
    for (const l of stateListeners) l()
  }
  const emit = (e: DeckEvent): void => {
    for (const l of eventListeners) l(e)
  }
  const notice = (text: string, tone: DeckNotice['tone'] = 'info'): DeckNotice => ({
    id: ++noticeId,
    text,
    tone
  })

  const front = (): DeckEntry | undefined => state.queue[0]

  /** 离开待确认（换牌、放一边、选别的选项时） */
  const dropArm = (reason: 'esc' | 'timeout' | 'switch'): void => {
    const armed = state.armed
    if (!armed) return
    clearGroup('arm')
    const entry = state.queue.find((e) => e.key === armed.key)
    const text =
      reason === 'timeout'
        ? '待确认已退回：几秒内没有确认，什么都没有发出'
        : '已退出待确认，什么都没有发出'
    set({ armed: null, notice: notice(text) })
    if (entry) emit({ type: 'disarm', entry, reason })
  }

  const pushHistory = (item: HistoryItem): HistoryItem[] => [...state.history, item].slice(-30)

  const afterLeave = (): void => {
    if (state.queue.length === 0) emit({ type: 'empty' })
  }

  // ── 作答 ────────────────────────────────────────────────────────────────

  const answerLocal = (
    entry: DeckEntry,
    option: DecisionOption,
    role: 'answer' | 'later',
    opts: ActOpts,
    note?: string
  ): void => {
    const direction: DeckDirection = role === 'later' ? 'left' : 'right'
    const rule = option.id === 'always' ? entry.card.ruleScope : undefined
    const item: HistoryItem = { id: `h${++serial}`, entry, option, direction, note }
    const text =
      role === 'later'
        ? `放一边${option.hint ? `，${option.hint}` : ''} · Z 撤销`
        : rule
          ? `已生成规则：${rule}`
          : note
            ? `已交给助手：「${note}」 · Z 撤销`
            : `已选「${option.label}」 · Z 撤销`
    set({
      queue: state.queue.filter((e) => e.key !== entry.key),
      handled: state.handled + 1,
      armed: null,
      editing: null,
      history: pushHistory(item),
      notice: notice(text, role === 'later' ? 'info' : 'ok')
    })
    emit({
      type: 'answer',
      entry,
      option,
      role,
      direction,
      via: opts.via ?? 'click',
      drag: opts.drag,
      note,
      rule
    })
    afterLeave()
  }

  const arm = (entry: DeckEntry, option: DecisionOption, opts: ActOpts): void => {
    clearGroup('arm')
    set({
      armed: { key: entry.key, optionId: option.id },
      editing:
        state.editing?.key === entry.key && state.editing.mode === 'draft' ? state.editing : null,
      notice: notice(`待确认：${describeDrafts(draftsOf(state, entry))}还没有发出`, 'warn')
    })
    schedule('arm', timing.armMs, () => {
      if (state.armed?.key === entry.key) dropArm('timeout')
    })
    emit({ type: 'arm', entry, option, via: opts.via ?? 'click' })
  }

  const confirm = (opts: ActOpts = {}): void => {
    const armed = state.armed
    const entry = front()
    if (!armed || !entry || armed.key !== entry.key) return
    clearGroup('arm')
    const option = findOption(entry.card, armed.optionId) ?? entry.card.recommended
    const drafts = draftsOf(state, entry)
    const pending: PendingSend = {
      id: `p${++serial}`,
      entry,
      option,
      drafts,
      phase: 'window',
      totalMs: timing.undoMs,
      leftMs: timing.undoMs,
      sent: []
    }
    const item: HistoryItem = {
      id: `h${++serial}`,
      entry,
      option,
      direction: 'right',
      pendingId: pending.id
    }
    set({
      queue: state.queue.filter((e) => e.key !== entry.key),
      handled: state.handled + 1,
      armed: null,
      editing: null,
      pending: [...state.pending, pending],
      history: pushHistory(item),
      notice: notice(
        `已排队：${describeDrafts(drafts)}，${Math.ceil(pending.totalMs / 1000)} 秒后${drafts.length > 1 ? '开始逐封' : ''}发送 · Z 撤销`,
        'warn'
      )
    })
    emit({
      type: 'queue',
      entry,
      option,
      pending,
      direction: 'right',
      via: opts.via ?? 'click',
      drag: opts.drag
    })
    tick(pending.id)
    afterLeave()
  }

  // ── 排队与发送 ──────────────────────────────────────────────────────────

  const getPending = (id: string): PendingSend | undefined => state.pending.find((p) => p.id === id)
  const patchPending = (id: string, patch: Partial<PendingSend>): PendingSend | undefined => {
    let out: PendingSend | undefined
    set({
      pending: state.pending.map((p) => {
        if (p.id !== id) return p
        out = { ...p, ...patch }
        return out
      })
    })
    return out
  }
  const linger = (id: string): void => {
    clearGroup(id)
    schedule(id, timing.lingerMs, () => {
      set({ pending: state.pending.filter((p) => p.id !== id) })
    })
  }

  const tick = (id: string): void => {
    const p = getPending(id)
    if (!p || p.phase !== 'window') return
    // 先走掉不足一秒的零头，之后每秒一跳（数字倒计时）
    const step = p.leftMs % 1000 || 1000
    schedule(id, step, () => {
      const cur = getPending(id)
      if (!cur || cur.phase !== 'window') return
      const left = Math.max(0, cur.leftMs - step)
      patchPending(id, { leftMs: left })
      if (left > 0) tick(id)
      else sendNext(id)
    })
  }

  const sendNext = (id: string): void => {
    const p = getPending(id)
    if (!p || (p.phase !== 'window' && p.phase !== 'sending')) return
    const draft = p.drafts.find((d) => !p.sent.includes(d.id))
    if (!draft) return
    const sent = [...p.sent, draft.id]
    const done = sent.length === p.drafts.length
    const next = patchPending(id, { phase: done ? 'sent' : 'sending', sent })!
    emit({ type: 'send', pending: next, draft, index: sent.length, total: p.drafts.length })
    if (done) {
      set({
        notice: notice(
          p.drafts.length > 1
            ? `已发送 ${p.drafts.length} 封`
            : `已发送：${describeDrafts(p.drafts)}`,
          'ok'
        )
      })
      emit({ type: 'sent', pending: next })
      linger(id)
    } else {
      schedule(id, timing.batchGapMs, () => sendNext(id))
    }
  }

  const stopRest = (id: string): void => {
    const p = getPending(id)
    if (!p) return
    if (p.phase === 'window') {
      undoPending(id)
      return
    }
    if (p.phase !== 'sending') return
    clearGroup(id)
    const sent = p.drafts.filter((d) => p.sent.includes(d.id))
    const unsent = p.drafts.filter((d) => !p.sent.includes(d.id))
    const next = patchPending(id, { phase: 'stopped' })!
    const who = (list: OutboundDraft[]): string => list.flatMap((d) => d.to).join('、')
    set({
      notice: notice(
        `已停止其余：已发 ${sent.length} 封（${who(sent)}），${unsent.length} 封没有发出（${who(unsent)}）`,
        'warn'
      )
    })
    emit({ type: 'stop', pending: next, sent, unsent })
    linger(id)
  }

  // ── 撤销 ────────────────────────────────────────────────────────────────

  const restore = (item: HistoryItem, outbound: boolean, via: DeckVia): void => {
    // 卡片回到前牌；原来的前牌退到第二张
    const queue = [item.entry, ...state.queue.filter((e) => e.key !== item.entry.key)]
    set({
      queue,
      handled: Math.max(0, state.handled - 1),
      armed: null,
      editing: null,
      history: state.history.filter((h) => h.id !== item.id),
      notice: notice(
        outbound
          ? `已撤销：${describeDrafts(draftsOf(state, item.entry))}没有发出，什么都没有发生`
          : `已撤销：「${item.option.label}」，卡片回到最前`
      )
    })
    emit({ type: 'undo', entry: item.entry, item, outbound, via })
  }

  const undoPending = (id: string, via: DeckVia = 'click'): void => {
    const p = getPending(id)
    if (!p) return
    if (p.phase === 'sending') {
      stopRest(id)
      return
    }
    if (p.phase !== 'window') {
      set({ notice: notice(`不能撤销：${describeDrafts(p.drafts)}已经发出`, 'warn') })
      emit({ type: 'undo-refused', reason: '已经发出' })
      return
    }
    clearGroup(id)
    patchPending(id, { phase: 'undone' })
    const item = state.history.find((h) => h.pendingId === id)
    if (item) restore(item, true, via)
    linger(id)
  }

  const undo = (opts: ActOpts = {}): void => {
    const via = opts.via ?? 'key'
    if (state.armed) dropArm('switch')
    const item = state.history[state.history.length - 1]
    if (!item) {
      set({ notice: notice('没有可以撤销的作答') })
      emit({ type: 'undo-refused', reason: '没有可以撤销的作答' })
      return
    }
    if (item.pendingId) {
      const p = getPending(item.pendingId)
      if (!p || p.phase === 'sent') {
        set({
          notice: notice(
            `不能撤销：${describeDrafts(p?.drafts ?? draftsOf(state, item.entry))}已经发出`,
            'warn'
          )
        })
        emit({ type: 'undo-refused', reason: '已经发出' })
        return
      }
      if (p.phase === 'sending') {
        // 逐封发送中：已发的收不回，能撤的只有其余
        stopRest(p.id)
        set({ history: state.history.filter((h) => h.id !== item.id) })
        return
      }
      undoPending(p.id, via)
      return
    }
    restore(item, false, via)
  }

  // ── 重新判断与提问 ──────────────────────────────────────────────────────

  const rejudge = (entry: DeckEntry, opts: ActOpts): void => {
    if (state.rejudging[entry.key]) return
    set({
      rejudging: { ...state.rejudging, [entry.key]: true },
      armed: null,
      notice: notice('助手正在重新判断这张卡')
    })
    emit({ type: 'rejudge-start', entry, via: opts.via ?? 'click' })
    schedule(`rejudge:${entry.key}`, timing.rejudgeMs, () => {
      const cur = state.queue.find((e) => e.key === entry.key)
      const rejudging = omit(state.rejudging, entry.key)
      if (!cur) {
        set({ rejudging })
        return
      }
      const outcome: RejudgeOutcome = cur.card.rejudge ?? {
        kind: 'update',
        reason: '判断不变，卡片已刷新',
        patch: {}
      }
      const wasFront = state.queue[0]?.key === cur.key
      if (outcome.kind === 'withdraw') {
        set({
          rejudging,
          queue: state.queue.filter((e) => e.key !== cur.key),
          editing: state.editing?.key === cur.key ? null : state.editing,
          notice: notice(`已撤下：${outcome.reason}`, 'ok')
        })
        emit({ type: 'rejudged', entry: cur, outcome, wasFront })
        afterLeave()
      } else {
        const card: DeckCard = {
          ...cur.card,
          ...outcome.patch,
          stale: undefined,
          rejudge: undefined
        }
        const updated: DeckEntry = { key: cur.key, card }
        set({
          rejudging,
          queue: state.queue.map((e) => (e.key === cur.key ? updated : e)),
          notice: notice(`已更新：${outcome.reason}`, 'ok')
        })
        emit({ type: 'rejudged', entry: updated, outcome, wasFront })
      }
    })
  }

  // ── 动作 ────────────────────────────────────────────────────────────────

  const choose = (optionId: string, opts: ActOpts = {}): void => {
    const entry = front()
    if (!entry) return
    const via = opts.via ?? 'click'
    if (state.rejudging[entry.key]) return
    const option = findOption(entry.card, optionId)
    if (!option) return
    if (optionId === 'ask') {
      startEdit(entry, 'ask')
      return
    }
    if (optionId === 'edit') {
      startEdit(entry, entry.card.outbound ? 'draft' : 'note')
      return
    }
    const role = optionRole(entry.card, option)
    // 待确认中选了别的：先退出待确认
    if (state.armed && !(role === 'outbound' && state.armed.key === entry.key)) dropArm('switch')
    switch (role) {
      case 'rejudge':
        rejudge(entry, opts)
        return
      case 'outbound':
        if (state.armed?.key === entry.key) confirm(opts)
        else arm(entry, option, opts)
        return
      case 'edit-send':
        emit({ type: 'press', entry, option, via })
        startEdit(entry, 'draft')
        return
      case 'expand':
        set({ expanded: { ...state.expanded, [entry.key]: !state.expanded[entry.key] } })
        emit({ type: 'press', entry, option, via })
        return
      case 'pick':
        set({ pickMode: { ...state.pickMode, [entry.key]: !state.pickMode[entry.key] } })
        emit({ type: 'press', entry, option, via })
        return
      case 'later':
      case 'answer': {
        let chosen = option
        // 审阅卡逐项选择后，主按钮的含义变成「接受所选」
        if (entry.card.kind === 'review' && option.id === entry.card.recommended.id) {
          const picks = picksOf(state, entry)
          const n = picks.filter(Boolean).length
          if (n < picks.length) chosen = { ...option, label: `接受所选 ${n} 项` }
        }
        answerLocal(entry, chosen, role, opts)
        return
      }
    }
  }

  const startEdit = (entry: DeckEntry, mode: EditMode): void => {
    if (state.armed && mode !== 'draft') dropArm('switch')
    set({ editing: { key: entry.key, mode } })
    emit({ type: 'edit', entry, mode })
  }

  const cycle = (dir: 1 | -1, opts: ActOpts): void => {
    if (state.queue.length < 2) return
    if (state.armed) dropArm('switch')
    const q = state.queue
    const queue = dir === 1 ? [...q.slice(1), q[0]!] : [q[q.length - 1]!, ...q.slice(0, -1)]
    set({ queue, editing: null })
    emit({ type: 'cycle', dir, from: q[0]!, to: queue[0]!, via: opts.via ?? 'key' })
  }

  const store: DeckStore = {
    getState: () => state,
    subscribe(listener) {
      stateListeners.add(listener)
      return () => stateListeners.delete(listener)
    },
    on(listener) {
      eventListeners.add(listener)
      return () => eventListeners.delete(listener)
    },

    reset(list) {
      clearAll()
      state = emptyState(entriesOf(list))
      for (const l of stateListeners) l()
      emit({ type: 'reset', queue: state.queue })
    },
    append(card, at = 'bottom') {
      const entry = { key: newKey(card), card }
      if (at === 'front' && state.armed) dropArm('switch')
      set({
        queue: at === 'front' ? [entry, ...state.queue] : [...state.queue, entry],
        editing: at === 'front' ? null : state.editing
      })
      emit({ type: 'arrive', entry, at, moved: false })
      return entry
    },
    promote(cardId, fallback) {
      const idx = state.queue.findIndex((e) => e.card.id === cardId)
      if (idx === 0) return
      if (idx < 0) {
        if (fallback) store.append(fallback, 'front')
        return
      }
      if (state.armed) dropArm('switch')
      const entry = state.queue[idx]!
      set({ queue: [entry, ...state.queue.filter((e) => e.key !== entry.key)], editing: null })
      emit({ type: 'arrive', entry, at: 'front', moved: true })
    },
    replaceCard(key, card) {
      const cur = state.queue.find((e) => e.key === key)
      if (!cur) return
      const entry = { key, card }
      const becameStale = Boolean(card.stale) && !cur.card.stale
      if (becameStale && state.armed?.key === key) dropArm('switch')
      set({
        queue: state.queue.map((e) => (e.key === key ? entry : e)),
        notice: becameStale ? notice(`这张卡过期了：${card.stale!.basis}`, 'warn') : state.notice
      })
      if (becameStale) emit({ type: 'stale', entry })
    },
    setTiming(patch) {
      timing = { ...timing, ...patch }
    },

    next: (opts = {}) => cycle(1, opts),
    prev: (opts = {}) => cycle(-1, opts),
    choose,
    primary(opts = {}) {
      const entry = front()
      if (!entry) return
      if (state.armed?.key === entry.key) {
        confirm(opts)
        return
      }
      choose(orderedOptions(entry.card)[0]!.id, opts)
    },
    pickIndex(n, opts = {}) {
      const entry = front()
      if (!entry) return
      const option = orderedOptions(entry.card)[n - 1]
      if (option) choose(option.id, opts)
    },
    setAside(opts = {}) {
      const entry = front()
      if (!entry) return
      const own = entry.card.options.find((o) => o.id === 'later')
      choose((own ?? EXIT_LATER).id, opts)
    },
    edit() {
      const entry = front()
      if (entry) choose('edit')
    },
    ask() {
      const entry = front()
      if (entry) choose('ask')
    },
    setEditing(mode) {
      const entry = front()
      if (!entry) return
      if (mode === null) {
        if (state.editing) set({ editing: null })
        return
      }
      startEdit(entry, mode)
    },
    escape() {
      if (state.armed) {
        dropArm('esc')
        return
      }
      if (state.editing) set({ editing: null })
    },
    confirm,
    undo,
    undoPending: (id) => undoPending(id, 'click'),
    stopRest,
    submitNote(text) {
      const entry = front()
      const editing = state.editing
      const trimmed = text.trim()
      if (!entry || !editing || editing.key !== entry.key || !trimmed) return
      if (editing.mode === 'ask') {
        set({
          editing: null,
          asks: { ...state.asks, [entry.key]: { question: trimmed } },
          notice: notice('已问助手，回答会写在卡片上')
        })
        emit({ type: 'ask', entry, question: trimmed })
        schedule(`ask:${entry.key}`, timing.rejudgeMs, () => {
          const cur = state.queue.find((e) => e.key === entry.key)
          const reply =
            cur?.card.reply ??
            `依据是「${entry.card.links[0]?.label ?? entry.card.source.via}」，可以点开核对。`
          set({ asks: { ...state.asks, [entry.key]: { question: trimmed, reply } } })
          if (cur) emit({ type: 'reply', entry: cur, reply })
        })
        return
      }
      if (state.armed) dropArm('switch')
      answerLocal(entry, { id: 'note', label: '按我的话做' }, 'answer', { via: 'key' }, trimmed)
    },
    setDraftBody(key, draftId, body) {
      set({ draftEdits: { ...state.draftEdits, [`${key}/${draftId}`]: body } })
    },
    togglePick(key, index) {
      const entry = state.queue.find((e) => e.key === key)
      if (!entry) return
      const picks = [...picksOf(state, entry)]
      picks[index] = !picks[index]
      set({ picks: { ...state.picks, [key]: picks } })
    },
    dispose: clearAll
  }
  return store
}
