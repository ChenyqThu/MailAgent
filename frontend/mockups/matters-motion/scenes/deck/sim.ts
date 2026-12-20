// 原型的模拟出口（契约 3.4、6.3）：作答、放一边、撤销立即返回；对外动作返回撤销窗口，窗口结束后
// 逐封回报发送进度；重新判断和提问等一会儿再返回原卡上写好的结果。
// 所有计时走传进来的时钟（实验台慢放或「今天」的页面时钟），时长每次调用时现取，所以调参面板改了立即生效。

import type {
  DecisionActions,
  DecisionCardModel,
  DecisionResult,
  DeckClock,
  OutboundProgress,
  RejudgeOutcome
} from '@shared/decisions/types'

import { sourceOf, toDecisionModel } from './adapter'
import type { DeckCard } from './model'

export interface SimTiming {
  /** 对外动作的撤销窗口（undo 令牌） */
  undoMs: number
  /** 重新判断、回答提问的假装耗时 */
  rejudgeMs: number
  /** 批量发送相邻两封的间隔 */
  batchGapMs: number
}

/** 一次正在排队或逐封发送的对外动作 */
interface Batch {
  receipt: string
  cardId: string
  drafts: string[]
  sent: string[]
  report: (progress: OutboundProgress) => void
  cancel: (() => void) | null
}

const OK: DecisionResult = { status: 'ok' }

function rejudgeOf(src: DeckCard | undefined): RejudgeOutcome {
  const outcome = src?.rejudge ?? { kind: 'update', reason: '判断不变，卡片已刷新', patch: {} }
  if (outcome.kind === 'withdraw') return outcome
  if (!src) return { kind: 'update', reason: outcome.reason, patch: {} }
  // 原卡套上补丁、去掉过期，再整张转一次：选项回到推荐项在前，草稿的渠道也一并换好
  const next = toDecisionModel({ ...src, ...outcome.patch, stale: undefined, rejudge: undefined })
  const { id: _id, kind: _kind, stale: _stale, ...patch } = next
  return { kind: 'update', reason: outcome.reason, patch }
}

export function createSimActions(clock: DeckClock, timing: () => SimTiming): DecisionActions {
  /** 按凭据；停止其余可能在出口返回之前就来，那时没有凭据，按卡片 id 找 */
  const batches = new Map<string, Batch>()
  let serial = 0

  const later = <T>(ms: number, value: () => T): Promise<T> =>
    new Promise((resolve) => clock.after(ms, () => resolve(value())))

  const find = (card: DecisionCardModel, receipt: string | undefined): Batch | undefined =>
    receipt !== undefined
      ? batches.get(receipt)
      : [...batches.values()].find((b) => b.cardId === card.id)

  const end = (b: Batch): void => {
    b.cancel?.()
    batches.delete(b.receipt)
  }

  const sendNext = (b: Batch): void => {
    const draftId = b.drafts.find((id) => !b.sent.includes(id))
    if (draftId !== undefined) {
      b.sent.push(draftId)
      b.report({ type: 'sending', draftId, index: b.sent.length, total: b.drafts.length })
    }
    if (b.sent.length < b.drafts.length) {
      b.cancel = clock.after(timing().batchGapMs, () => sendNext(b))
      return
    }
    end(b)
    b.report({ type: 'sent' })
  }

  return {
    answer: () => Promise.resolve(OK),
    setAside: () => Promise.resolve(OK),
    undo(card, receipt) {
      const b = find(card, receipt)
      if (b) end(b)
      return Promise.resolve(OK)
    },
    confirmOutbound(card, _choice, report) {
      const undoMs = timing().undoMs
      const b: Batch = {
        receipt: `sim-${++serial}`,
        cardId: card.id,
        drafts: (card.drafts ?? []).map((d) => d.id),
        sent: [],
        report,
        cancel: null
      }
      batches.set(b.receipt, b)
      b.cancel = clock.after(undoMs, () => sendNext(b))
      return Promise.resolve({ status: 'ok', undoMs, receipt: b.receipt })
    },
    stopRest(card, receipt) {
      const b = find(card, receipt)
      if (b) {
        end(b)
        b.report({
          type: 'stopped',
          sent: [...b.sent],
          unsent: b.drafts.filter((id) => !b.sent.includes(id))
        })
      }
      return Promise.resolve(OK)
    },
    rejudge: (card) => later(timing().rejudgeMs, () => rejudgeOf(sourceOf(card))),
    ask: (card) =>
      later(timing().rejudgeMs, () => ({
        reply:
          sourceOf(card)?.reply ??
          `依据是「${card.links[0]?.label ?? card.source.via}」，可以点开核对。`
      }))
  }
}
