// 任务书第 5 节的安全线：状态机自己拦住，不靠界面不显示按钮。

import { describe, expect, test } from 'vitest'

import { DECK_EXIT_IDS } from '../../../src/shared/decisions/store'
import type { DecisionCardModel } from '../../../src/shared/decisions/types'
import {
  TIMING,
  batchCard,
  card,
  exitCalls,
  flush,
  ids,
  makeActions,
  makeDeck,
  opt,
  sendCard
} from './deckHarness'

/** 不可作答却塞满了作答类选项、草稿、过期标记、能自由输入的卡：状态机必须自己拦住 */
function hostile(answerable: 'no' | 'unknown'): DecisionCardModel {
  return card(`h-${answerable}`, {
    kind: 'approve',
    answerable,
    answerableReason: answerable === 'no' ? 'approval_gone' : 'gateway_unreachable',
    recommendedId: 'approve',
    options: [
      opt('approve', 'commit', { verb: 'approve' }),
      opt('send', 'outbound'),
      opt('edit-send', 'edit-send'),
      opt('one-by-one', 'expand'),
      opt('pick', 'select-items'),
      opt('rejudge', 'rejudge'),
      opt('open', 'open'),
      opt('retry', 'retry')
    ],
    drafts: [{ id: 'd', channel: 'email', to: ['林若溪'], body: '正文' }],
    changes: [{ field: '截止', from: '周五', to: '周二' }],
    stale: { reason: '变了', basis: '有新消息' },
    freeText: true
  })
}

describe('S4：answerable 不是 yes 的卡走不到任何出口', () => {
  for (const answerable of ['no', 'unknown'] as const) {
    test(`${answerable}：choose、primary、pickIndex、confirm、edit、ask、submitNote 都不调用出口`, async () => {
      const actions = makeActions()
      const { deck, clock } = makeDeck([hostile(answerable), card('b')], actions, {
        answerDelayMs: 5000
      })
      const key = deck.getState().queue[0]!.key
      for (const o of hostile(answerable).options) deck.choose(o.id, { via: 'click' })
      deck.choose('approve', { via: 'drag', drag: { x: 200, rotate: 4, velocity: 900 } })
      deck.primary({ via: 'key' })
      for (let n = 1; n <= 9; n++) deck.pickIndex(n, { via: 'key' })
      deck.confirm()
      deck.edit()
      deck.ask()
      deck.choose(DECK_EXIT_IDS.edit)
      deck.choose(DECK_EXIT_IDS.ask)
      for (const mode of ['note', 'ask', 'draft'] as const) {
        deck.setEditing(mode)
        deck.submitNote('照我的话批准')
      }
      clock.advance(60_000)
      await flush()
      expect(exitCalls(actions)).toBe(0)
      const state = deck.getState()
      expect(state.queue[0]!.key).toBe(key)
      expect(state.armed).toBeNull()
      expect(state.editing).toBeNull()
      expect(state.rejudging).toEqual({})
      expect(state.expanded).toEqual({})
      expect(state.pickMode).toEqual({})
      expect(state.pending).toEqual([])
      expect(state.history).toEqual([])
    })

    test(`${answerable}：放一边只在本地移走，不调用 setAside 出口`, async () => {
      const actions = makeActions()
      const { deck, clock } = makeDeck([hostile(answerable), card('b')], actions, {
        answerDelayMs: 5000
      })
      deck.setAside({ via: 'key' })
      clock.advance(60_000)
      await flush()
      expect(ids(deck)).toEqual(['b'])
      expect(deck.getState().pending).toEqual([])
      expect(exitCalls(actions)).toBe(0)
      deck.undo()
      await flush()
      expect(ids(deck)).toEqual([`h-${answerable}`, 'b'])
      expect(exitCalls(actions)).toBe(0)
    })
  }
})

describe('对外动作只确认一次，也不能少于一次', () => {
  test('数字键、Enter、点击、拖动的第一次都只进入待确认', () => {
    const actions = makeActions()
    const { deck } = makeDeck([sendCard('s')], actions)
    const tries: Array<() => void> = [
      () => deck.pickIndex(1, { via: 'key' }),
      () => deck.primary({ via: 'key' }),
      () => deck.choose('send', { via: 'click' }),
      () => deck.choose('send', { via: 'drag', drag: { x: 220, rotate: 4, velocity: 1200 } })
    ]
    for (const first of tries) {
      first()
      expect(deck.getState().armed?.optionId).toBe('send')
      expect(actions.confirmOutbound).not.toHaveBeenCalled()
      deck.escape()
    }
  })

  test('没有待确认时 confirm 不发出', () => {
    const actions = makeActions()
    const { deck } = makeDeck([sendCard('s')], actions)
    deck.confirm()
    expect(actions.confirmOutbound).not.toHaveBeenCalled()
  })

  test('待确认后第二次按下只确认一次，再按也不会再发', async () => {
    const actions = makeActions()
    const { deck, clock } = makeDeck([sendCard('s'), sendCard('t')], actions)
    deck.primary()
    clock.advance(TIMING.armSettleMs)
    deck.primary()
    deck.primary()
    await flush()
    expect(actions.confirmOutbound).toHaveBeenCalledTimes(1)
    expect(deck.getState().armed?.key).toBe(deck.getState().queue[0]!.key)
    expect(ids(deck)).toEqual(['t'])
  })

  test('待确认中换牌、放一边、选别的选项：退出待确认，确认落不到别的卡上', () => {
    const actions = makeActions()
    const { deck } = makeDeck([sendCard('s'), sendCard('t')], actions)
    deck.primary()
    deck.next()
    expect(deck.getState().armed).toBeNull()
    deck.confirm()
    deck.prev()
    deck.primary()
    deck.choose('edit-send')
    expect(deck.getState().armed).toBeNull()
    expect(actions.confirmOutbound).not.toHaveBeenCalled()
  })

  test('批量卡同样先待确认', () => {
    const actions = makeActions()
    const { deck } = makeDeck([batchCard('b')], actions)
    deck.pickIndex(1)
    expect(actions.confirmOutbound).not.toHaveBeenCalled()
    expect(deck.getState().notice).toMatchObject({ code: 'armed', params: { count: 3 } })
  })
})

describe('进入待确认后 armSettleMs 内不接受确认（G1）', () => {
  test('进入待确认后立即经 confirm、primary、choose、pickIndex 确认：出口一次都没调用，仍在待确认', () => {
    const actions = makeActions()
    const { deck, events } = makeDeck([sendCard('s')], actions)
    deck.primary({ via: 'key' })
    const armed = deck.getState().armed
    const notice = deck.getState().notice
    const eventCount = events.length
    deck.confirm({ via: 'key' })
    deck.primary({ via: 'key' })
    deck.choose('send', { via: 'click' })
    deck.choose('send', { via: 'drag', drag: { x: 220, rotate: 4, velocity: 1200 } })
    deck.pickIndex(1, { via: 'key' })
    expect(actions.confirmOutbound).not.toHaveBeenCalled()
    expect(deck.getState().armed).toBe(armed)
    expect(deck.getState().notice).toBe(notice)
    expect(events).toHaveLength(eventCount)
    expect(ids(deck)).toEqual(['s'])
  })

  test('时钟走过 armSettleMs 之后确认：出口恰好调用一次', () => {
    const actions = makeActions()
    const { deck, clock } = makeDeck([sendCard('s')], actions)
    deck.primary()
    clock.advance(TIMING.armSettleMs - 1)
    deck.primary()
    expect(actions.confirmOutbound).not.toHaveBeenCalled()
    clock.advance(1)
    deck.primary()
    deck.primary()
    expect(actions.confirmOutbound).toHaveBeenCalledTimes(1)
  })

  test('armSettleMs 为 0 时立即确认生效', () => {
    const actions = makeActions()
    const { deck } = makeDeck([sendCard('s')], actions, { armSettleMs: 0 })
    deck.primary()
    deck.primary()
    expect(actions.confirmOutbound).toHaveBeenCalledTimes(1)
  })

  test('这段时间内的确认被忽略后，armMs 到点仍退回待确认，什么都不发', () => {
    const actions = makeActions()
    const { deck, clock } = makeDeck([sendCard('s')], actions)
    deck.primary()
    deck.primary()
    deck.confirm()
    clock.advance(TIMING.armMs)
    expect(deck.getState().armed).toBeNull()
    expect(deck.getState().notice).toMatchObject({
      code: 'disarmed',
      params: { reason: 'timeout' }
    })
    expect(exitCalls(actions)).toBe(0)
  })

  test('退出待确认再进入：重新计时', () => {
    const actions = makeActions()
    const { deck, clock } = makeDeck([sendCard('s')], actions)
    deck.primary()
    clock.advance(TIMING.armSettleMs)
    deck.escape()
    deck.primary()
    deck.primary()
    deck.confirm()
    expect(actions.confirmOutbound).not.toHaveBeenCalled()
    expect(deck.getState().armed).not.toBeNull()
    clock.advance(TIMING.armSettleMs)
    deck.confirm()
    expect(actions.confirmOutbound).toHaveBeenCalledTimes(1)
  })
})

describe('同一张卡上两个对外选项：只确认正在待确认的那一个（G4）', () => {
  const twoWay = (): DecisionCardModel =>
    sendCard('s', {
      recommendedId: 'send-a',
      options: [opt('send-a', 'outbound'), opt('send-b', 'outbound'), opt('no', 'commit')]
    })

  const pickB: Array<[string, (deck: ReturnType<typeof makeDeck>['deck']) => void]> = [
    ['choose', (deck) => deck.choose('send-b', { via: 'click' })],
    ['pickIndex', (deck) => deck.pickIndex(2, { via: 'key' })]
  ]

  for (const [how, chooseB] of pickB) {
    test(`A 在待确认时经 ${how} 选 B：退出 A、B 进入待确认并重新计时，确认的是 B`, () => {
      const actions = makeActions()
      const { deck, clock, events } = makeDeck([twoWay()], actions)
      deck.choose('send-a')
      clock.advance(TIMING.armSettleMs)
      expect(deck.getState().armed?.optionId).toBe('send-a')

      chooseB(deck)
      expect(actions.confirmOutbound).not.toHaveBeenCalled()
      expect(deck.getState().armed?.optionId).toBe('send-b')
      expect(events.slice(-2).map((e) => e.type)).toEqual(['disarm', 'arm'])
      expect(events.at(-2)).toMatchObject({ type: 'disarm', reason: 'switch' })

      chooseB(deck)
      expect(actions.confirmOutbound).not.toHaveBeenCalled()
      expect(deck.getState().armed?.optionId).toBe('send-b')

      clock.advance(TIMING.armSettleMs)
      chooseB(deck)
      expect(actions.confirmOutbound).toHaveBeenCalledTimes(1)
      expect(actions.confirmOutbound.mock.calls[0]![1].optionId).toBe('send-b')
      expect(exitCalls(actions)).toBe(1)
    })
  }

  test('A 在待确认时按 Enter：确认的仍是 A', () => {
    const actions = makeActions()
    const { deck, clock } = makeDeck([twoWay()], actions)
    deck.choose('send-a')
    clock.advance(TIMING.armSettleMs)
    deck.primary()
    expect(actions.confirmOutbound).toHaveBeenCalledTimes(1)
    expect(actions.confirmOutbound.mock.calls[0]![1].optionId).toBe('send-a')
  })
})

describe('牌堆不决定何时发出', () => {
  test('撤销窗口倒数到零也不调用任何出口；撤销和停止其余都交给出口', async () => {
    const actions = makeActions()
    const { deck, clock } = makeDeck([batchCard('b')], actions)
    deck.primary()
    clock.advance(TIMING.armSettleMs)
    deck.primary()
    await flush()
    const calls = exitCalls(actions)
    clock.advance(60_000)
    expect(exitCalls(actions)).toBe(calls)
    expect(deck.getState().pending[0]!.phase).toBe('window')
    deck.undoPending(deck.getState().pending[0]!.id)
    expect(actions.undo).toHaveBeenCalledTimes(1)
    expect(deck.getState().pending[0]!.phase).toBe('window')
    await flush()
    expect(deck.getState().pending[0]!.phase).toBe('undone')
  })

  test('undo 出口拒绝：卡片不回来，以出口返回为准', async () => {
    const actions = makeActions()
    actions.undo.mockResolvedValueOnce({ status: 'conflict' })
    const { deck, clock } = makeDeck([sendCard('s')], actions)
    deck.primary()
    clock.advance(TIMING.armSettleMs)
    deck.primary()
    await flush()
    deck.undo()
    await flush()
    expect(ids(deck)).toEqual([])
    expect(deck.getState().pending[0]!.phase).toBe('window')
    expect(deck.getState().notice).toMatchObject({
      code: 'undo-refused',
      params: { reason: 'sent' }
    })
  })
})
