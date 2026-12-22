// 决策牌堆状态机（契约 3.5 到 3.7）。和界面分开：界面只订阅状态和事件，真人操作、键盘、拖动、
// 脚本演示都调用同一组方法，用 via 区分。
//
// 状态机自己不碰后端：作答、放一边、撤销、对外发送、停止其余、重新判断、提问都经调用方给的
// DecisionActions。可选出口没提供时，对应的方法不动，对应的选项不可用（见 selectors.ts）。
// 所有计时经注入的 clock 调度。出口是异步的，返回时先确认牌堆还活着、也没被 reset 过，
// 再动状态，所以出口晚到、牌堆已卸载都不会改状态或通知监听者。

import { DECK_TIMING_DEFAULTS, MOTION_TOKENS } from '@shared/lib/motion-tokens'

import { draftParams, type NoticeParams, stopParams } from './notices'
import {
  draftsOf,
  editModeOf,
  isOptionAvailable,
  orderedOptions,
  picksOf,
  primaryOption
} from './selectors'
import type {
  DecisionActions,
  DecisionCardModel,
  DecisionChoice,
  DecisionDeckStore,
  DecisionDraft,
  DecisionDeckStoreOptions,
  DecisionOptionModel,
  DecisionResult,
  DeckActOpts,
  DeckClock,
  DeckDirection,
  DeckEditMode,
  DeckEntry,
  DeckEvent,
  DeckHistoryItem,
  DeckNotice,
  DeckNoticeCode,
  DeckPending,
  DeckState,
  DeckTiming,
  DeckVia,
  OutboundProgress,
  RejudgeOutcome
} from './types'

/**
 * 不在 options 里、由牌面按能力显示的三个通用出口，以及自由输入作答用的选项 id。
 * choose 收到 ask、edit 时进入对应的编辑；later 在卡片没有自己的放一边选项时用 LATER_EXIT。
 */
export const DECK_EXIT_IDS = { ask: 'ask', edit: 'edit', later: 'later', note: 'note' } as const

/** 选中 id 为它的选项时，作答带上卡片的 ruleScope（「以后都这样」，原型 store.ts:385） */
export const RULE_OPTION_ID = 'always'

/** 卡片没有自己的放一边选项时用它。label 为空，界面按 id 取文案 */
export const LATER_EXIT: DecisionOptionModel = {
  id: DECK_EXIT_IDS.later,
  label: '',
  tone: 'quiet',
  role: 'later'
}

/** 自由输入作答。label 为空，界面按 id 取文案 */
export const NOTE_OPTION: DecisionOptionModel = {
  id: DECK_EXIT_IDS.note,
  label: '',
  tone: 'default',
  role: 'commit'
}

/** 撤销栈保留最近多少次作答 */
const HISTORY_LIMIT = 30
/** 撤销条按整秒倒数 */
const SECOND_MS = 1000

const realClock: DeckClock = {
  after(ms, fn) {
    const id = setTimeout(fn, ms)
    return () => clearTimeout(id)
  }
}

function defaultTiming(): DeckTiming {
  return {
    answerDelayMs: MOTION_TOKENS.undo.duration,
    armMs: DECK_TIMING_DEFAULTS.armMs,
    armSettleMs: DECK_TIMING_DEFAULTS.armSettleMs,
    lingerMs: DECK_TIMING_DEFAULTS.lingerMs
  }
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

/** 牌面看得到的内容是否相同。dto 是读模型原文，不在牌面上，不参与比较 */
function sameFace(a: DecisionCardModel, b: DecisionCardModel): boolean {
  return JSON.stringify({ ...a, dto: undefined }) === JSON.stringify({ ...b, dto: undefined })
}

/** 出口同步抛异常也转成被拒绝的 Promise，和异步失败走同一条路 */
function invoke<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return fn()
  } catch (error) {
    return Promise.reject(error)
  }
}

const FAILED: Exclude<DecisionResult, { status: 'ok' }> = { status: 'failed' }

export function createDecisionDeckStore({
  cards,
  actions,
  clock = realClock,
  timing: initialTiming
}: DecisionDeckStoreOptions): DecisionDeckStore {
  let serial = 0
  let noticeId = 0
  /** reset 一次加一；出口返回时代数不同就丢弃 */
  let generation = 0
  let disposed = false
  /** 进入待确认后过了 armSettleMs 才为真；计时挂在 'arm' 组，离开待确认时一并清掉 */
  let armSettled = false
  const newKey = (card: DecisionCardModel): string => `${card.id}#${++serial}`
  const entriesOf = (list: readonly DecisionCardModel[]): DeckEntry[] =>
    list.map((card) => ({ key: newKey(card), card }))

  let timing: DeckTiming = { ...defaultTiming(), ...initialTiming }
  let state: DeckState = emptyState(entriesOf(cards))
  const stateListeners = new Set<() => void>()
  const eventListeners = new Set<(e: DeckEvent) => void>()

  /** 本牌堆生命周期内不再加回的卡片 id：出口接下了作答（ok）或来源已变（conflict） */
  const retired = new Set<string>()
  /**
   * 放一边的卡片 id：本地放一边（没有 setAside 出口，或卡片不可作答），或 setAside 出口已返回 ok。
   * 和 retired 一样不加回；不同的是 promote 可以点名取回
   */
  const asideIds = new Set<string>()
  /** 已抛出、之后某次 sync 里来源没再列出的卡片 id。同 id 再出现时是一张新卡（见 sync） */
  const vanished = new Set<string>()
  /** 出口还没返回时就按了撤销的作答，出口返回 ok 后接着撤销 */
  const undoRequested = new Map<string, DeckVia>()
  /** 正在等撤销、停止其余返回的作答，防止重复调用 */
  const inFlight = new Set<string>()
  /** 普通作答 id → 作答时那条通知的 id。提交成功后没有 undo 出口时，用来撤掉还写着「Z 撤销」的那条 */
  const answerNotice = new Map<string, number>()

  /** 定时器分组：作答 id、'arm' */
  const timers = new Map<string, Set<() => void>>()
  const schedule = (group: string, ms: number, fn: () => void): void => {
    let bucket = timers.get(group)
    if (!bucket) {
      bucket = new Set()
      timers.set(group, bucket)
    }
    const owned = bucket
    const cancel = clock.after(ms, () => {
      owned.delete(cancel)
      fn()
    })
    owned.add(cancel)
  }
  const clearGroup = (group: string): void => {
    const bucket = timers.get(group)
    if (!bucket) return
    for (const cancel of bucket) cancel()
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
  const notice = (
    code: DeckNoticeCode,
    tone: DeckNotice['tone'] = 'info',
    params?: NoticeParams
  ): DeckNotice =>
    params ? { id: ++noticeId, code, tone, params } : { id: ++noticeId, code, tone }

  /** 包一层出口返回后的回调：调用出口时记下代数，返回时牌堆已卸载或已换牌就什么都不做 */
  const whileAlive = <A extends unknown[]>(fn: (...args: A) => void): ((...args: A) => void) => {
    const born = generation
    return (...args) => {
      if (disposed || born !== generation) return
      fn(...args)
    }
  }

  const front = (): DeckEntry | undefined => state.queue[0]

  /** 离开待确认（换牌、放一边、选别的选项、卡片内容变了） */
  const dropArm = (reason: 'esc' | 'timeout' | 'switch'): void => {
    const armed = state.armed
    if (!armed) return
    clearGroup('arm')
    const entry = state.queue.find((e) => e.key === armed.key)
    set({ armed: null, notice: notice('disarmed', 'info', { reason }) })
    if (entry) emit({ type: 'disarm', entry, reason })
  }

  /** 撤销栈变了以后，丢掉已经不能再撤销的普通作答记录 */
  const withHistory = (
    history: DeckHistoryItem[],
    pending: DeckPending[] = state.pending
  ): Pick<DeckState, 'history' | 'pending'> => {
    const kept = history.slice(-HISTORY_LIMIT)
    const refs = new Set(kept.map((h) => h.pendingId))
    return {
      history: kept,
      pending: pending.filter((p) => p.outbound || p.phase !== 'done' || refs.has(p.id))
    }
  }
  const withoutHistoryOf = (pendingId: string): DeckHistoryItem[] =>
    state.history.filter((h) => h.pendingId !== pendingId)

  const afterLeave = (): void => {
    if (state.queue.length === 0) emit({ type: 'empty' })
  }

  const getPending = (id: string): DeckPending | undefined => state.pending.find((p) => p.id === id)
  const patchPending = (id: string, patch: Partial<DeckPending>): DeckPending | undefined => {
    let out: DeckPending | undefined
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

  /** 卡片回到前牌（撤销、出口失败）。原来的前牌退到第二张 */
  const toFront = (entry: DeckEntry): DeckEntry[] => [
    entry,
    ...state.queue.filter((e) => e.key !== entry.key)
  ]

  // ── 作答 ────────────────────────────────────────────────────────────────

  /** 普通作答和放一边：卡片立即抛出；要交给出口的记一条作答，窗口结束后交出 */
  const throwCard = (
    entry: DeckEntry,
    option: DecisionOptionModel,
    role: 'commit' | 'later',
    opts: DeckActOpts,
    note?: string
  ): void => {
    const card = entry.card
    const direction: DeckDirection = role === 'later' ? 'left' : 'right'
    const rule = option.id === RULE_OPTION_ID ? card.ruleScope : undefined
    const choice: DecisionChoice = { optionId: option.id }
    if (option.verb) choice.verb = option.verb
    if (option.pickIndex !== undefined) choice.pickIndex = option.pickIndex
    if (note !== undefined) choice.note = note
    if (rule !== undefined) choice.rule = rule

    const params: NoticeParams = {}
    if (role === 'commit' && card.kind === 'review' && option.id === card.recommendedId) {
      const picks = picksOf(state, entry)
      if (picks.length > 0) {
        choice.acceptedChanges = picks
        const picked = picks.filter(Boolean).length
        // 逐项选择后主按钮的含义变成「接受所选 N 项」（原型 store.ts:733）
        if (picked < picks.length) Object.assign(params, { picked, total: picks.length })
      }
    }

    // 不可作答的卡、没有 setAside 出口时的放一边，都只在本地移走（S4、契约 3.4）
    const viaExit =
      card.answerable === 'yes' && (role === 'commit' || actions.setAside !== undefined)
    const delay = timing.answerDelayMs
    const pending: DeckPending | undefined = viaExit
      ? {
          id: `p${++serial}`,
          entry,
          option,
          choice,
          outbound: false,
          drafts: [],
          phase: delay > 0 ? 'window' : 'committing',
          totalMs: delay,
          leftMs: delay,
          sent: []
        }
      : undefined
    if (!viaExit) asideIds.add(card.id)

    const item: DeckHistoryItem = { id: `h${++serial}`, entry, option, direction }
    if (pending) item.pendingId = pending.id
    if (note !== undefined) item.note = note

    const next =
      role === 'later'
        ? notice('set-aside', 'info', option.hint ? { hint: option.hint } : undefined)
        : rule
          ? notice('answered', 'ok', { rule })
          : note !== undefined
            ? notice('answered', 'ok', { note })
            : notice('answered', 'ok', { label: option.label, optionId: option.id, ...params })
    if (pending) answerNotice.set(pending.id, next.id)
    set({
      queue: state.queue.filter((e) => e.key !== entry.key),
      handled: state.handled + 1,
      armed: null,
      editing: null,
      ...withHistory([...state.history, item], pending ? [...state.pending, pending] : undefined),
      notice: next
    })
    const event: DeckEvent = {
      type: 'answer',
      entry,
      option,
      role,
      direction,
      via: opts.via ?? 'click'
    }
    if (opts.drag) event.drag = opts.drag
    if (note !== undefined) event.note = note
    if (rule !== undefined) event.rule = rule
    emit(event)
    if (pending) {
      if (pending.phase === 'window') schedule(pending.id, delay, () => commit(pending.id))
      else commit(pending.id)
    }
    afterLeave()
  }

  /** 普通作答交给出口：answer，或放一边的 setAside */
  const commit = (id: string): void => {
    const p = getPending(id)
    if (!p || p.outbound || (p.phase !== 'window' && p.phase !== 'committing')) return
    clearGroup(id)
    const cur = p.phase === 'committing' ? p : patchPending(id, { phase: 'committing', leftMs: 0 })!
    emit({ type: 'commit', pending: cur })
    const card = cur.entry.card
    const setAside = actions.setAside
    invoke(() =>
      cur.option.role === 'later' && setAside ? setAside(card) : actions.answer(card, cur.choice)
    ).then(
      whileAlive((result: DecisionResult) => settle(id, result)),
      whileAlive(() => settle(id, FAILED))
    )
  }

  /** 出口返回 conflict、failed：撤掉这次作答；failed 的卡片回到前牌 */
  const fail = (p: DeckPending, result: Exclude<DecisionResult, { status: 'ok' }>): void => {
    clearGroup(p.id)
    undoRequested.delete(p.id)
    answerNotice.delete(p.id)
    const card = p.entry.card
    const params: NoticeParams = { title: card.title }
    if (result.message) params.message = result.message
    const ended: DeckPending = { ...p, phase: result.status }
    if (result.status === 'conflict') {
      retired.add(card.id)
      set({
        pending: state.pending.filter((x) => x.id !== p.id),
        history: withoutHistoryOf(p.id),
        handled: Math.max(0, state.handled - 1),
        notice: notice('conflict', 'warn', params)
      })
      emit({ type: 'settled', pending: ended })
      return
    }
    if (state.armed) dropArm('switch')
    set({
      queue: toFront(p.entry),
      pending: state.pending.filter((x) => x.id !== p.id),
      history: withoutHistoryOf(p.id),
      handled: Math.max(0, state.handled - 1),
      editing: null,
      notice: notice('failed', 'warn', params)
    })
    emit({ type: 'settled', pending: ended })
    emit({ type: 'arrive', entry: p.entry, at: 'front', moved: false })
  }

  /** 出口返回（普通作答和对外动作共用） */
  const settle = (id: string, result: DecisionResult): void => {
    const p = getPending(id)
    if (!p || p.phase !== 'committing') {
      // 对外动作的进度回报可能先于 confirmOutbound 返回：只补上凭据
      if (p && result.status === 'ok' && result.receipt !== undefined) {
        patchPending(id, { receipt: result.receipt })
      }
      takeUndoRequest(id)
      return
    }
    if (result.status !== 'ok') {
      fail(p, result)
      return
    }
    if (!p.outbound && p.option.role === 'later') asideIds.add(p.entry.card.id)
    else retired.add(p.entry.card.id)
    const patch: Partial<DeckPending> = {}
    if (result.receipt !== undefined) patch.receipt = result.receipt
    const undoMs = result.undoMs ?? 0
    if (p.outbound && undoMs > 0) {
      Object.assign(patch, { phase: 'window', totalMs: undoMs, leftMs: undoMs })
    } else {
      patch.phase = 'done'
    }
    const next = patchPending(id, patch)!
    // 撤销栈已经挤掉这一条时，它不能再撤销，不必留着
    if (!next.outbound) set(withHistory(state.history))
    // 已经交出、又没有 undo 出口：Z 撤不回了，还挂着的那条「… · Z 撤销」撤掉，不再误导。
    // 后来又有了别的通知就不动它
    const noticeId = answerNotice.get(id)
    answerNotice.delete(id)
    if (
      !next.outbound &&
      !actions.undo &&
      noticeId !== undefined &&
      state.notice?.id === noticeId
    ) {
      set({ notice: null })
    }
    if (next.phase === 'window') {
      set({
        notice: notice('queued', 'warn', {
          ...draftParams(next.drafts),
          seconds: Math.ceil(undoMs / SECOND_MS)
        })
      })
      tick(id)
    }
    emit({ type: 'settled', pending: next })
    takeUndoRequest(id)
  }

  /** 出口返回前按下的撤销：出口有了下文（返回或先回报 sending）就立即处理，不留在表里（契约 3.7 第 6 条） */
  const takeUndoRequest = (id: string): void => {
    const via = undoRequested.get(id)
    if (via === undefined) return
    undoRequested.delete(id)
    const p = getPending(id)
    if (!p) return
    // 和 Z 在逐封发送中的处理一致：改成停止其余后，这条不再留在撤销栈里
    if (p.outbound && p.phase === 'sending' && actions.stopRest) {
      set({ history: withoutHistoryOf(id) })
    }
    undoPendingById(id, via)
  }

  // ── 对外动作 ────────────────────────────────────────────────────────────

  const arm = (entry: DeckEntry, option: DecisionOptionModel, opts: DeckActOpts): void => {
    clearGroup('arm')
    set({
      armed: { key: entry.key, optionId: option.id },
      editing:
        state.editing?.key === entry.key && state.editing.mode === 'draft' ? state.editing : null,
      notice: notice('armed', 'warn', draftParams(draftsOf(state, entry)))
    })
    schedule('arm', timing.armMs, () => {
      if (state.armed?.key === entry.key) dropArm('timeout')
    })
    // 按住 Enter 的重复、双击的第二下不能把「待确认」和「确认」连成一次（契约 3.7 第 1 条）
    armSettled = timing.armSettleMs <= 0
    if (!armSettled) {
      schedule('arm', timing.armSettleMs, () => {
        armSettled = true
      })
    }
    emit({ type: 'arm', entry, option, via: opts.via ?? 'click' })
  }

  /** 待确认后的确认：牌面上唯一的一次确认（契约 3.7） */
  const confirm = (opts: DeckActOpts = {}): void => {
    const armed = state.armed
    const entry = front()
    if (!armed || !entry || armed.key !== entry.key) return
    // 刚进入待确认：不调用出口、不发事件、不改通知，仍在待确认
    if (!armSettled) return
    const confirmOutbound = actions.confirmOutbound
    const option = entry.card.options.find((o) => o.id === armed.optionId)
    if (
      !confirmOutbound ||
      !option ||
      option.role !== 'outbound' ||
      !isOptionAvailable(entry.card, option, actions)
    ) {
      dropArm('switch')
      return
    }
    clearGroup('arm')
    const drafts = draftsOf(state, entry)
    const choice: DecisionChoice = { optionId: option.id }
    if (option.verb) choice.verb = option.verb
    const draftBodies: Record<string, string> = {}
    for (const d of entry.card.drafts ?? []) {
      const body = state.draftEdits[`${entry.key}/${d.id}`]
      if (body !== undefined) draftBodies[d.id] = body
    }
    if (Object.keys(draftBodies).length > 0) choice.draftBodies = draftBodies
    const pending: DeckPending = {
      id: `p${++serial}`,
      entry,
      option,
      choice,
      outbound: true,
      drafts,
      phase: 'committing',
      totalMs: 0,
      leftMs: 0,
      sent: []
    }
    const item: DeckHistoryItem = {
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
      ...withHistory([...state.history, item], [...state.pending, pending]),
      // 「待确认……还没有发出」不能留到出口返回之后；出口返回再给「已排队」
      notice: null
    })
    const event: DeckEvent = {
      type: 'queue',
      entry,
      option,
      pending,
      direction: 'right',
      via: opts.via ?? 'click'
    }
    if (opts.drag) event.drag = opts.drag
    emit(event)
    emit({ type: 'commit', pending })
    const report = whileAlive((progress: OutboundProgress) => onProgress(pending.id, progress))
    invoke(() => confirmOutbound(entry.card, choice, report)).then(
      whileAlive((result: DecisionResult) => settle(pending.id, result)),
      whileAlive(() => settle(pending.id, FAILED))
    )
    afterLeave()
  }

  /** 撤销条倒数：先走掉不足一秒的零头，之后每秒一跳。只用于显示，到零也不发出 */
  const tick = (id: string): void => {
    const p = getPending(id)
    if (!p || p.phase !== 'window' || p.leftMs <= 0) return
    const step = p.leftMs % SECOND_MS || SECOND_MS
    schedule(id, step, () => {
      const cur = getPending(id)
      if (!cur || cur.phase !== 'window') return
      patchPending(id, { leftMs: Math.max(0, cur.leftMs - step) })
      tick(id)
    })
  }

  const onProgress = (id: string, progress: OutboundProgress): void => {
    const p = getPending(id)
    if (!p || !p.outbound) return
    if (p.phase === 'undone' || p.phase === 'sent' || p.phase === 'stopped') return
    switch (progress.type) {
      case 'sending': {
        clearGroup(id)
        const draft = p.drafts.find((d) => d.id === progress.draftId)
        const sent = p.sent.includes(progress.draftId) ? p.sent : [...p.sent, progress.draftId]
        const next = patchPending(id, { phase: 'sending', sent, leftMs: 0 })!
        if (draft) {
          emit({ type: 'send', pending: next, draft, index: progress.index, total: progress.total })
        }
        takeUndoRequest(id)
        return
      }
      case 'sent': {
        const next = patchPending(id, { phase: 'sent', sent: p.drafts.map((d) => d.id) })!
        set({ notice: notice('sent', 'ok', draftParams(p.drafts)) })
        emit({ type: 'sent', pending: next })
        linger(id)
        return
      }
      case 'stopped': {
        clearGroup(id)
        const sent = p.drafts.filter((d) => progress.sent.includes(d.id))
        const unsent = p.drafts.filter((d) => progress.unsent.includes(d.id))
        const next = patchPending(id, { phase: 'stopped', sent: sent.map((d) => d.id) })!
        set({ notice: notice('stopped-rest', 'warn', stopParams(sent, unsent)) })
        emit({ type: 'stop', pending: next, sent, unsent })
        linger(id)
        return
      }
      case 'conflict':
        fail(p, {
          status: 'conflict',
          ...(progress.message ? { message: progress.message } : {})
        })
        return
      case 'failed': {
        const result: Exclude<DecisionResult, { status: 'ok' }> = progress.message
          ? { status: 'failed', message: progress.message }
          : FAILED
        // 一封都没发出时卡片回到牌堆；发出过的收不回，只提示
        if (p.sent.length === 0) {
          retired.delete(p.entry.card.id)
          vanished.delete(p.entry.card.id)
          fail(p, result)
          return
        }
        clearGroup(id)
        const next = patchPending(id, { phase: 'failed' })!
        const params: NoticeParams = {
          title: p.entry.card.title,
          sentCount: p.sent.length,
          unsentCount: p.drafts.length - p.sent.length
        }
        if (progress.message) params.message = progress.message
        set({ notice: notice('failed', 'warn', params) })
        emit({ type: 'settled', pending: next })
        linger(id)
        return
      }
    }
  }

  // ── 撤销 ────────────────────────────────────────────────────────────────

  const restore = (item: DeckHistoryItem, outbound: boolean, via: DeckVia): void => {
    if (state.armed) dropArm('switch')
    retired.delete(item.entry.card.id)
    asideIds.delete(item.entry.card.id)
    vanished.delete(item.entry.card.id)
    const params: NoticeParams = outbound
      ? { what: 'drafts', ...draftParams(draftsOf(state, item.entry)) }
      : { what: 'option', label: item.option.label, optionId: item.option.id }
    set({
      queue: toFront(item.entry),
      handled: Math.max(0, state.handled - 1),
      armed: null,
      editing: null,
      history: state.history.filter((h) => h.id !== item.id),
      notice: notice('undone', 'info', params)
    })
    emit({ type: 'undo', entry: item.entry, item, outbound, via })
  }

  const restoreOf = (pendingId: string, outbound: boolean, via: DeckVia): void => {
    const item = state.history.find((h) => h.pendingId === pendingId)
    if (item) restore(item, outbound, via)
  }

  const refuse = (p: DeckPending | undefined, drafts: DecisionDraft[] = p?.drafts ?? []): void => {
    if (!p || p.outbound) {
      set({ notice: notice('undo-refused', 'warn', { reason: 'sent', ...draftParams(drafts) }) })
      emit({ type: 'undo-refused', reason: 'sent' })
      return
    }
    set({ notice: notice('undo-refused', 'warn', { reason: 'committed' }) })
    emit({ type: 'undo-refused', reason: 'committed' })
  }

  const undoExitOf = (p: DeckPending): DecisionActions['undo'] =>
    (p.outbound ? actions.undoOutbound : undefined) ?? actions.undo

  /** 已经交给出口的作答，调用 undo 出口；返回 ok 才把卡片放回 */
  const callUndo = (p: DeckPending, via: DeckVia): void => {
    const undo = undoExitOf(p)
    if (!undo) {
      refuse(p)
      return
    }
    const flightKey = `undo:${p.id}`
    if (inFlight.has(flightKey)) return
    inFlight.add(flightKey)
    const done = whileAlive((result: DecisionResult) => {
      inFlight.delete(flightKey)
      const cur = getPending(p.id)
      if (!cur) return
      if (result.status !== 'ok') {
        refuse(cur)
        return
      }
      clearGroup(p.id)
      if (cur.outbound) {
        patchPending(p.id, { phase: 'undone' })
        restoreOf(p.id, true, via)
        linger(p.id)
        return
      }
      set({ pending: state.pending.filter((x) => x.id !== p.id) })
      restoreOf(p.id, false, via)
    })
    invoke(() => undo(p.entry.card, p.receipt)).then(done, () => done(FAILED))
  }

  const requestStop = (p: DeckPending): void => {
    const stopRest = actions.stopRest
    if (!stopRest) return
    const flightKey = `stop:${p.id}`
    if (inFlight.has(flightKey)) return
    inFlight.add(flightKey)
    // 停下的结果（已发、没发）由出口经 report 回报 stopped；这里只处理出口失败
    const done = whileAlive((result: DecisionResult) => {
      inFlight.delete(flightKey)
      if (result.status === 'ok') return
      const params: NoticeParams = { title: p.entry.card.title }
      if (result.message) params.message = result.message
      set({ notice: notice('failed', 'warn', params) })
    })
    invoke(() => stopRest(p.entry.card, p.receipt)).then(done, () => done(FAILED))
  }

  /** 撤销某一次作答（撤销条上的按钮、Z 的对外动作部分） */
  const undoPendingById = (id: string, via: DeckVia): void => {
    const p = getPending(id)
    if (!p) return
    switch (p.phase) {
      case 'window':
        if (p.outbound) {
          callUndo(p, via)
          return
        }
        // 普通作答的窗口还没交给出口：直接放回，不调用出口
        clearGroup(id)
        set({ pending: state.pending.filter((x) => x.id !== id) })
        restoreOf(id, false, via)
        return
      case 'committing':
        if (!undoExitOf(p)) {
          refuse(p)
          return
        }
        undoRequested.set(id, via)
        return
      case 'done':
        if (p.outbound) {
          refuse(p)
          return
        }
        callUndo(p, via)
        return
      case 'sending':
        // 逐封发送中：已发的收不回，能撤的只有其余
        if (actions.stopRest) requestStop(p)
        else refuse(p)
        return
      default:
        refuse(p)
    }
  }

  const undo = (opts: DeckActOpts = {}): void => {
    const via = opts.via ?? 'key'
    if (state.armed) dropArm('switch')
    const item = state.history[state.history.length - 1]
    if (!item) {
      set({ notice: notice('nothing-to-undo') })
      emit({ type: 'undo-refused', reason: 'nothing' })
      return
    }
    if (!item.pendingId) {
      restore(item, false, via)
      return
    }
    const p = getPending(item.pendingId)
    if (!p) {
      refuse(undefined, draftsOf(state, item.entry))
      return
    }
    if (p.outbound && p.phase === 'sending' && actions.stopRest) {
      requestStop(p)
      set({ history: state.history.filter((h) => h.id !== item.id) })
      return
    }
    undoPendingById(p.id, via)
  }

  // ── 重新判断与提问 ──────────────────────────────────────────────────────

  const applyRejudge = (key: string, outcome: RejudgeOutcome): void => {
    const cur = state.queue.find((e) => e.key === key)
    const rejudging = omit(state.rejudging, key)
    if (!cur) {
      set({ rejudging })
      return
    }
    const wasFront = state.queue[0]?.key === cur.key
    if (outcome.kind === 'withdraw') {
      if (state.armed?.key === cur.key) dropArm('switch')
      set({
        rejudging,
        queue: state.queue.filter((e) => e.key !== cur.key),
        editing: state.editing?.key === cur.key ? null : state.editing,
        notice: notice('rejudge-withdrawn', 'ok', { reason: outcome.reason })
      })
      emit({ type: 'rejudged', entry: cur, outcome, wasFront })
      afterLeave()
      return
    }
    const card: DecisionCardModel = { ...cur.card, ...outcome.patch }
    delete card.stale
    const updated: DeckEntry = { key: cur.key, card }
    if (state.armed?.key === cur.key) dropArm('switch')
    set({
      rejudging,
      queue: state.queue.map((e) => (e.key === cur.key ? updated : e)),
      notice: notice('rejudge-updated', 'ok', { reason: outcome.reason })
    })
    emit({ type: 'rejudged', entry: updated, outcome, wasFront })
  }

  const rejudge = (entry: DeckEntry, opts: DeckActOpts): void => {
    const run = actions.rejudge
    if (!run || state.rejudging[entry.key]) return
    set({
      rejudging: { ...state.rejudging, [entry.key]: true },
      armed: null,
      notice: notice('rejudging')
    })
    emit({ type: 'rejudge-start', entry, via: opts.via ?? 'click' })
    invoke(() => run(entry.card)).then(
      whileAlive((outcome: RejudgeOutcome) => applyRejudge(entry.key, outcome)),
      whileAlive(() => {
        set({
          rejudging: omit(state.rejudging, entry.key),
          notice: notice('failed', 'warn', { title: entry.card.title })
        })
      })
    )
  }

  const askAssistant = (entry: DeckEntry, question: string): void => {
    const ask = actions.ask
    if (!ask) return
    set({
      editing: null,
      asks: { ...state.asks, [entry.key]: { question } },
      notice: notice('asked')
    })
    emit({ type: 'ask', entry, question })
    invoke(() => ask(entry.card, question)).then(
      whileAlive(({ reply }: { reply: string }) => {
        const cur = state.queue.find((e) => e.key === entry.key)
        set({ asks: { ...state.asks, [entry.key]: { question, reply } } })
        if (cur) emit({ type: 'reply', entry: cur, reply })
      }),
      whileAlive(() => {
        set({ notice: notice('failed', 'warn', { title: entry.card.title }) })
      })
    )
  }

  // ── 动作 ────────────────────────────────────────────────────────────────

  /** 进入编辑。每种编辑都要有对应的能力，不可作答的卡一律不进（S4） */
  const startEdit = (entry: DeckEntry, mode: DeckEditMode): void => {
    const card = entry.card
    const allowed =
      card.answerable === 'yes' &&
      (mode === 'ask'
        ? actions.ask !== undefined
        : mode === 'note'
          ? card.freeText
          : (card.drafts?.length ?? 0) > 0 && actions.confirmOutbound !== undefined)
    if (!allowed) return
    if (state.armed && mode !== 'draft') dropArm('switch')
    set({ editing: { key: entry.key, mode } })
    emit({ type: 'edit', entry, mode })
  }

  const choose = (optionId: string, opts: DeckActOpts = {}): void => {
    const entry = front()
    if (!entry) return
    const via = opts.via ?? 'click'
    if (state.rejudging[entry.key]) return
    const card = entry.card
    if (optionId === DECK_EXIT_IDS.ask) {
      startEdit(entry, 'ask')
      return
    }
    if (optionId === DECK_EXIT_IDS.edit) {
      const mode = editModeOf(card, actions)
      if (mode) startEdit(entry, mode)
      return
    }
    const option =
      card.options.find((o) => o.id === optionId) ??
      (optionId === LATER_EXIT.id ? LATER_EXIT : undefined)
    if (!option || !isOptionAvailable(card, option, actions)) return
    // 只有再次选中正在待确认的那一个选项才算确认；选了别的（含同卡另一个对外选项）先退出待确认
    const confirming = state.armed?.key === entry.key && state.armed.optionId === option.id
    if (state.armed && !confirming) dropArm('switch')
    switch (option.role) {
      case 'rejudge':
        rejudge(entry, opts)
        return
      case 'outbound':
        if (confirming) confirm(opts)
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
      case 'select-items':
        set({ pickMode: { ...state.pickMode, [entry.key]: !state.pickMode[entry.key] } })
        emit({ type: 'press', entry, option, via })
        return
      case 'open':
      case 'retry':
        // 去来源、重新请求读模型都由界面接 onOpen、onRetry；牌堆只播「按下」
        emit({ type: 'press', entry, option, via })
        return
      case 'later':
      case 'commit':
        throwCard(entry, option, option.role, opts)
        return
    }
  }

  const cycle = (dir: 1 | -1, opts: DeckActOpts): void => {
    if (state.queue.length < 2) return
    if (state.armed) dropArm('switch')
    const q = state.queue
    const queue = dir === 1 ? [...q.slice(1), q[0]!] : [q[q.length - 1]!, ...q.slice(0, -1)]
    set({ queue, editing: null })
    emit({ type: 'cycle', dir, from: q[0]!, to: queue[0]!, via: opts.via ?? 'key' })
  }

  const append = (card: DecisionCardModel, at: 'bottom' | 'front' = 'bottom'): DeckEntry => {
    const entry = { key: newKey(card), card }
    if (at === 'front' && state.armed) dropArm('switch')
    set({
      queue: at === 'front' ? [entry, ...state.queue] : [...state.queue, entry],
      editing: at === 'front' ? null : state.editing
    })
    emit({ type: 'arrive', entry, at, moved: false })
    return entry
  }

  const replaceCard = (key: string, card: DecisionCardModel): void => {
    const cur = state.queue.find((e) => e.key === key)
    if (!cur) return
    const entry = { key, card }
    const becameStale = card.stale !== undefined && cur.card.stale === undefined
    // 待确认不能落在变了的内容上
    if (state.armed?.key === key && !sameFace(cur.card, card)) dropArm('switch')
    set({
      queue: state.queue.map((e) => (e.key === key ? entry : e)),
      notice:
        becameStale && card.stale
          ? notice('stale', 'warn', { basis: card.stale.basis })
          : state.notice
    })
    if (becameStale) emit({ type: 'stale', entry })
  }

  /** 撤销窗口里的普通作答，卡片从查询结果里消失：取消，不调用出口，按 conflict 提示 */
  const cancelWindow = (p: DeckPending): void => {
    clearGroup(p.id)
    set({
      pending: state.pending.filter((x) => x.id !== p.id),
      history: withoutHistoryOf(p.id),
      handled: Math.max(0, state.handled - 1),
      notice: notice('conflict', 'warn', { title: p.entry.card.title })
    })
    emit({ type: 'settled', pending: { ...p, phase: 'conflict' } })
  }

  /** 卡片已经抛出、还没回到牌堆：撤销窗口里、提交中、已交出、放一边 */
  const isThrown = (cardId: string): boolean =>
    retired.has(cardId) ||
    asideIds.has(cardId) ||
    state.pending.some(
      (p) =>
        p.entry.card.id === cardId &&
        p.phase !== 'undone' &&
        p.phase !== 'conflict' &&
        p.phase !== 'failed'
    )

  /** 这张卡还有没结束的作答：撤销窗口里、提交中、逐封发送中 */
  const unfinished = (cardId: string): boolean =>
    state.pending.some(
      (p) =>
        p.entry.card.id === cardId &&
        (p.phase === 'window' || p.phase === 'committing' || p.phase === 'sending')
    )

  /**
   * 同 id 的卡作为新卡回来：解除「已抛出」，去掉上一次已经结束的作答记录和撤销栈里的条目，
   * 否则 isThrown 仍拦着它，Z 也会去撤上一次。已处理数不动。
   * 只在再次出现时清，消失时不清：卡消失后，上一次作答仍可撤销。
   */
  const forget = (cardId: string): void => {
    retired.delete(cardId)
    asideIds.delete(cardId)
    vanished.delete(cardId)
    const ended = state.pending.filter((p) => p.entry.card.id === cardId)
    for (const p of ended) clearGroup(p.id)
    set({
      pending: state.pending.filter((p) => p.entry.card.id !== cardId),
      history: state.history.filter((h) => h.entry.card.id !== cardId)
    })
  }

  const sync = (list: readonly DecisionCardModel[]): void => {
    const incoming = list.filter((c) => c.bucket === 'waiting')
    const byId = new Map(incoming.map((c) => [c.id, c]))

    for (const p of state.pending) {
      if (!p.outbound && p.phase === 'window' && !byId.has(p.entry.card.id)) cancelWindow(p)
    }

    // 已抛出、作答都已结束的卡，这次来源没列出：记下它消失过。作答没结束的不记，免得来源抖动出两张
    const thrownIds = new Set([
      ...retired,
      ...asideIds,
      ...state.pending.map((p) => p.entry.card.id)
    ])
    for (const id of thrownIds) {
      if (!byId.has(id) && isThrown(id) && !unfinished(id)) vanished.add(id)
    }

    const leaving = state.queue.filter((e) => !byId.has(e.card.id))
    if (leaving.length > 0) {
      const gone = new Set(leaving.map((e) => e.key))
      if (state.armed && gone.has(state.armed.key)) dropArm('switch')
      const frontKey = state.queue[0]?.key
      set({
        queue: state.queue.filter((e) => !gone.has(e.key)),
        editing: state.editing && gone.has(state.editing.key) ? null : state.editing
      })
      for (const entry of leaving) emit({ type: 'leave', entry, wasFront: entry.key === frontKey })
    }

    for (const entry of state.queue) {
      const next = byId.get(entry.card.id)
      if (next && !sameFace(entry.card, next)) replaceCard(entry.key, next)
    }

    const present = new Set(state.queue.map((e) => e.card.id))
    for (const card of incoming) {
      if (present.has(card.id)) continue
      if (vanished.has(card.id) && !unfinished(card.id)) forget(card.id)
      if (isThrown(card.id)) continue
      present.add(card.id)
      append(card, 'bottom')
    }

    if (leaving.length > 0) afterLeave()
  }

  const store: DecisionDeckStore = {
    actions,
    getState: () => state,
    subscribe(listener) {
      stateListeners.add(listener)
      return () => stateListeners.delete(listener)
    },
    on(listener) {
      eventListeners.add(listener)
      return () => eventListeners.delete(listener)
    },

    reset(list = cards) {
      clearAll()
      generation += 1
      retired.clear()
      asideIds.clear()
      vanished.clear()
      undoRequested.clear()
      inFlight.clear()
      state = emptyState(entriesOf(list))
      for (const l of stateListeners) l()
      emit({ type: 'reset', queue: state.queue })
    },
    sync,
    append,
    promote(cardId, fallback) {
      const idx = state.queue.findIndex((e) => e.card.id === cardId)
      if (idx === 0) return
      if (idx < 0) {
        // 有没结束的作答：不动，否则读模型刷新前再点一次「回答」就出第二张
        if (!fallback || unfinished(cardId)) return
        // 放一边的卡点名取回：作为新卡加到最前，那次放一边不再算已处理，也不再能撤销
        if (asideIds.has(cardId)) {
          forget(cardId)
          set({ handled: Math.max(0, state.handled - 1) })
        }
        // 已经作答并提交、按冲突撤下的卡不再出现
        if (isThrown(cardId)) return
        append(fallback, 'front')
        return
      }
      if (state.armed) dropArm('switch')
      const entry = state.queue[idx]!
      set({ queue: [entry, ...state.queue.filter((e) => e.key !== entry.key)], editing: null })
      emit({ type: 'arrive', entry, at: 'front', moved: true })
    },
    replaceCard,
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
      const option = primaryOption(entry.card, actions)
      if (option) choose(option.id, opts)
    },
    pickIndex(n, opts = {}) {
      const entry = front()
      if (!entry) return
      const option = orderedOptions(entry.card, actions)[n - 1]
      if (option) choose(option.id, opts)
    },
    setAside(opts = {}) {
      const entry = front()
      if (!entry) return
      const own = entry.card.options.find((o) => o.role === 'later')
      choose((own ?? LATER_EXIT).id, opts)
    },
    edit() {
      if (front()) choose(DECK_EXIT_IDS.edit)
    },
    ask() {
      if (front()) choose(DECK_EXIT_IDS.ask)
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
    undoPending: (id) => undoPendingById(id, 'click'),
    stopRest(id) {
      const p = getPending(id)
      if (!p || !actions.stopRest) return
      if (p.phase === 'window' || p.phase === 'committing') {
        undoPendingById(id, 'click')
        return
      }
      if (p.phase === 'sending') requestStop(p)
    },
    submitNote(text) {
      const entry = front()
      const editing = state.editing
      const trimmed = text.trim()
      if (!entry || !editing || editing.key !== entry.key || !trimmed) return
      if (entry.card.answerable !== 'yes') return
      if (editing.mode === 'ask') {
        askAssistant(entry, trimmed)
        return
      }
      if (editing.mode !== 'note' || !entry.card.freeText) return
      if (state.armed) dropArm('switch')
      throwCard(entry, NOTE_OPTION, 'commit', { via: 'key' }, trimmed)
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
    dispose() {
      if (disposed) return
      // 窗口里还没交出的普通作答立即交给出口，不丢弃（契约 3.6）
      for (const p of state.pending) {
        if (!p.outbound && p.phase === 'window') commit(p.id)
      }
      clearAll()
      disposed = true
    }
  }
  return store
}
