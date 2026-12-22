// 牌堆状态机测试用的假时钟、可控出口和卡片工厂。

import { vi } from 'vitest'

import { createDecisionDeckStore } from '../../../src/shared/decisions/store'
import { DECK_TIMING_DEFAULTS } from '../../../src/shared/lib/motion-tokens'
import type {
  DecisionActions,
  DecisionCardModel,
  DecisionDeckStore,
  DecisionOptionModel,
  DecisionResult,
  DeckClock,
  DeckEvent,
  DeckTiming,
  OutboundProgress,
  RejudgeOutcome
} from '../../../src/shared/decisions/types'

export interface FakeClock extends DeckClock {
  advance(ms: number): void
  pending(): number
}

export function fakeClock(): FakeClock {
  let now = 0
  let id = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  return {
    after(ms, fn) {
      const own = ++id
      timers.set(own, { at: now + ms, fn })
      return () => timers.delete(own)
    },
    advance(ms) {
      const end = now + ms
      for (;;) {
        let next: [number, { at: number; fn: () => void }] | null = null
        for (const entry of timers) {
          if (entry[1].at <= end && (!next || entry[1].at < next[1].at)) next = entry
        }
        if (!next) break
        timers.delete(next[0])
        now = next[1].at
        next[1].fn()
      }
      now = end
    },
    pending: () => timers.size
  }
}

export interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** 让已经 resolve 的出口回调跑完 */
export function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

export const OK: DecisionResult = { status: 'ok' }

/** 每个出口都是 vi.fn；缺省立即返回 ok。没列在 omit 里的可选出口都提供 */
export function makeActions(omit: readonly (keyof DecisionActions)[] = []): DecisionActions & {
  answer: ReturnType<typeof vi.fn<DecisionActions['answer']>>
  setAside: ReturnType<typeof vi.fn<NonNullable<DecisionActions['setAside']>>>
  undo: ReturnType<typeof vi.fn<NonNullable<DecisionActions['undo']>>>
  confirmOutbound: ReturnType<typeof vi.fn<NonNullable<DecisionActions['confirmOutbound']>>>
  stopRest: ReturnType<typeof vi.fn<NonNullable<DecisionActions['stopRest']>>>
  rejudge: ReturnType<typeof vi.fn<NonNullable<DecisionActions['rejudge']>>>
  ask: ReturnType<typeof vi.fn<NonNullable<DecisionActions['ask']>>>
} {
  const all = {
    answer: vi.fn<DecisionActions['answer']>(async () => ({ status: 'ok', receipt: 'r-answer' })),
    setAside: vi.fn<NonNullable<DecisionActions['setAside']>>(async () => OK),
    undo: vi.fn<NonNullable<DecisionActions['undo']>>(async () => OK),
    confirmOutbound: vi.fn<NonNullable<DecisionActions['confirmOutbound']>>(async () => ({
      status: 'ok',
      undoMs: 5000,
      receipt: 'r-send'
    })),
    stopRest: vi.fn<NonNullable<DecisionActions['stopRest']>>(async () => OK),
    rejudge: vi.fn<NonNullable<DecisionActions['rejudge']>>(
      async (): Promise<RejudgeOutcome> => ({ kind: 'update', reason: '判断不变', patch: {} })
    ),
    ask: vi.fn<NonNullable<DecisionActions['ask']>>(async () => ({ reply: '依据在邮件里' }))
  }
  for (const key of omit) delete (all as Partial<typeof all>)[key]
  return all
}

/** 所有出口的调用次数之和（省略掉的出口不在对象上） */
export function exitCalls(actions: DecisionActions): number {
  return Object.values(actions).reduce(
    (n: number, fn) => n + (fn as ReturnType<typeof vi.fn>).mock.calls.length,
    0
  )
}

export function opt(
  id: string,
  role: DecisionOptionModel['role'],
  extra: Partial<DecisionOptionModel> = {}
): DecisionOptionModel {
  return { id, label: id, tone: 'default', role, ...extra }
}

export function card(id: string, extra: Partial<DecisionCardModel> = {}): DecisionCardModel {
  return {
    id,
    kind: 'answer',
    bucket: 'waiting',
    urgency: 'info',
    answerable: 'yes',
    answerableReason: null,
    source: { matterTitle: '季度方案评审', via: '测试', sinceMs: 0 },
    matterId: 'MAT-0001',
    title: `卡片 ${id}`,
    context: ['背景'],
    links: [],
    recommendedId: 'yes',
    options: [opt('yes', 'commit'), opt('no', 'commit', { tone: 'quiet' })],
    freeText: true,
    ...extra
  }
}

/** 单封邮件回复卡 */
export function sendCard(id: string, extra: Partial<DecisionCardModel> = {}): DecisionCardModel {
  return card(id, {
    kind: 'send',
    recommendedId: 'send',
    options: [opt('send', 'outbound'), opt('edit-send', 'edit-send'), opt('no', 'commit')],
    drafts: [{ id: `${id}-d1`, channel: 'email', to: ['林若溪'], cc: ['沈嘉禾'], body: '草稿' }],
    ...extra
  })
}

/** 三封邮件的批量卡 */
export function batchCard(id: string): DecisionCardModel {
  return card(id, {
    kind: 'send',
    recommendedId: 'send-all',
    options: [opt('send-all', 'outbound'), opt('one-by-one', 'expand'), opt('no', 'commit')],
    drafts: [
      { id: 'd-fang', channel: 'email', to: ['方语桐'], body: '一' },
      { id: 'd-qiao', channel: 'email', to: ['乔子默'], body: '二' },
      { id: 'd-ye', channel: 'email', to: ['叶知秋'], body: '三' }
    ]
  })
}

/** frontGuardMs 用产品缺省 */
export const TIMING: DeckTiming = {
  answerDelayMs: 0,
  frontGuardMs: DECK_TIMING_DEFAULTS.frontGuardMs,
  lingerMs: 2200
}

/** 发完牌、已经过了 frontGuardMs 的牌堆 */
export function makeDeck(
  cards: readonly DecisionCardModel[],
  actions: DecisionActions,
  timing: Partial<DeckTiming> = {}
): { deck: DecisionDeckStore; clock: FakeClock; events: DeckEvent[] } {
  const clock = fakeClock()
  const deck = createDecisionDeckStore({ cards, actions, clock, timing: { ...TIMING, ...timing } })
  clock.advance(TIMING.frontGuardMs)
  const events: DeckEvent[] = []
  deck.on((e) => events.push(e))
  return { deck, clock, events }
}

export function frontId(deck: DecisionDeckStore): string | undefined {
  return deck.getState().queue[0]?.card.id
}

export function ids(deck: DecisionDeckStore): string[] {
  return deck.getState().queue.map((e) => e.card.id)
}

export type Report = (progress: OutboundProgress) => void
