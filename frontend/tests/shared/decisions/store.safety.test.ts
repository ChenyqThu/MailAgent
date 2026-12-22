// 任务书第 5 节的安全线：状态机自己拦住，不靠界面不显示按钮。

import { describe, expect, test } from 'vitest'

import { DECK_EXIT_IDS, createDecisionDeckStore } from '../../../src/shared/decisions/store'
import type { DecisionCardModel } from '../../../src/shared/decisions/types'
import { DECK_TIMING_DEFAULTS } from '../../../src/shared/lib/motion-tokens'
import {
  TIMING,
  batchCard,
  card,
  exitCalls,
  fakeClock,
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
    test(`${answerable}：choose、primary、pickIndex、edit、ask、submitNote 都不调用出口`, async () => {
      const actions = makeActions()
      const { deck, clock } = makeDeck([hostile(answerable), card('b')], actions, {
        answerDelayMs: 5000
      })
      const key = deck.getState().queue[0]!.key
      for (const o of hostile(answerable).options) deck.choose(o.id, { via: 'click' })
      deck.choose('approve', { via: 'drag', drag: { x: 200, rotate: 4, velocity: 900 } })
      deck.primary({ via: 'key' })
      for (let n = 1; n <= 9; n++) deck.pickIndex(n, { via: 'key' })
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

describe('对外动作按一次就交给出口，只交一次', () => {
  const ways: Array<[string, (deck: ReturnType<typeof makeDeck>['deck']) => void]> = [
    ['数字键', (deck) => deck.pickIndex(1, { via: 'key' })],
    ['Enter', (deck) => deck.primary({ via: 'key' })],
    ['点击', (deck) => deck.choose('send', { via: 'click' })]
  ]

  for (const [how, press] of ways) {
    test(`${how}：按一次就发，紧接着的几次不把下一封也发掉`, () => {
      const actions = makeActions()
      const { deck, clock } = makeDeck([sendCard('s'), sendCard('t')], actions)
      press(deck)
      expect(actions.confirmOutbound).toHaveBeenCalledTimes(1)
      expect(actions.confirmOutbound.mock.calls[0]![0].id).toBe('s')

      press(deck)
      clock.advance(TIMING.frontGuardMs - 1)
      press(deck)
      expect(actions.confirmOutbound).toHaveBeenCalledTimes(1)
      expect(ids(deck)).toEqual(['t'])

      clock.advance(1)
      press(deck)
      expect(actions.confirmOutbound).toHaveBeenCalledTimes(2)
      expect(actions.confirmOutbound.mock.calls[1]![0].id).toBe('t')
    })
  }

  test('同一张卡上两个对外选项：发的是按下的那一个', () => {
    const actions = makeActions()
    const { deck } = makeDeck(
      [
        sendCard('s', {
          recommendedId: 'send-a',
          options: [opt('send-a', 'outbound'), opt('send-b', 'outbound'), opt('no', 'commit')]
        })
      ],
      actions
    )
    deck.choose('send-b', { via: 'click' })
    expect(actions.confirmOutbound).toHaveBeenCalledTimes(1)
    expect(actions.confirmOutbound.mock.calls[0]![1].optionId).toBe('send-b')
  })
})

describe('前牌刚换上来或内容刚变：frontGuardMs 内不接受对外动作', () => {
  type Deck = ReturnType<typeof makeDeck>['deck']
  const changes: Array<[string, (deck: Deck) => void]> = [
    ['J 换牌', (deck) => deck.next()],
    ['K 换牌', (deck) => deck.prev()],
    ['前一张放一边', (deck) => deck.setAside()],
    ['点名调到最前', (deck) => deck.promote('t')],
    ['前一张被来源撤下', (deck) => deck.sync([sendCard('t')])],
    [
      '正文被助手重写',
      (deck) =>
        deck.sync([
          sendCard('s', {
            drafts: [{ id: 's-d1', channel: 'email', to: ['林若溪'], body: '重写过' }]
          }),
          sendCard('t')
        ])
    ],
    ['换一副牌', (deck) => deck.reset()]
  ]

  for (const [what, change] of changes) {
    test(`${what}：这段时间里按「发送」不发，也不改状态；过后才发`, () => {
      const actions = makeActions()
      const { deck, clock } = makeDeck([sendCard('s'), sendCard('t')], actions)
      change(deck)
      const before = deck.getState()
      deck.primary({ via: 'key' })
      deck.choose('send', { via: 'click' })
      deck.pickIndex(1, { via: 'key' })
      expect(actions.confirmOutbound).not.toHaveBeenCalled()
      expect(deck.getState()).toBe(before)
      clock.advance(TIMING.frontGuardMs)
      deck.primary({ via: 'key' })
      expect(actions.confirmOutbound).toHaveBeenCalledTimes(1)
    })
  }

  test('刚打开的牌堆同样要等', () => {
    const actions = makeActions()
    const clock = fakeClock()
    const deck = createDecisionDeckStore({ cards: [sendCard('s')], actions, clock })
    deck.primary()
    expect(actions.confirmOutbound).not.toHaveBeenCalled()
    clock.advance(DECK_TIMING_DEFAULTS.frontGuardMs)
    deck.primary()
    expect(actions.confirmOutbound).toHaveBeenCalledTimes(1)
  })

  test('内容没变的 sync、改草稿、在底部加卡：不重新计时', () => {
    const actions = makeActions()
    const { deck } = makeDeck([sendCard('s')], actions)
    deck.sync([sendCard('s'), sendCard('t')])
    deck.setDraftBody(deck.getState().queue[0]!.key, 's-d1', '改过')
    deck.primary()
    expect(actions.confirmOutbound).toHaveBeenCalledTimes(1)
  })

  test('普通作答不受影响，可以连着答', () => {
    const actions = makeActions()
    const { deck } = makeDeck([card('a'), card('b')], actions)
    deck.primary()
    deck.primary()
    expect(actions.answer).toHaveBeenCalledTimes(2)
  })
})

describe('牌堆不决定何时发出', () => {
  test('撤销窗口倒数到零也不调用任何出口；撤销和停止其余都交给出口', async () => {
    const actions = makeActions()
    const { deck, clock } = makeDeck([batchCard('b')], actions)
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
    const { deck } = makeDeck([sendCard('s')], actions)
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
