// promote(cardId, fallback)：点名把一张卡调到最前（共享层契约 3.5 的取回表）。
// 事项页行动项行上的「回答」、步骤流里的「去回答」都走它；放一边的卡要能被点名取回。

import { describe, expect, test } from 'vitest'

import type { DecisionResult, OutboundProgress } from '../../../src/shared/decisions/types'
import { card, deferred, flush, ids, makeActions, makeDeck, sendCard } from './deckHarness'

describe('promote', () => {
  test('在牌堆里：提到最前', () => {
    const { deck, events } = makeDeck([card('a'), card('b'), card('c')], makeActions())
    deck.promote('c', card('c', { title: '来源里的新牌面' }))
    expect(ids(deck)).toEqual(['c', 'a', 'b'])
    // 用的是牌堆里那张，不是 fallback
    expect(deck.getState().queue[0]!.card.title).toBe('卡片 c')
    expect(events.at(-1)).toMatchObject({ type: 'arrive', at: 'front', moved: true })
  })

  test('不在牌堆里、没给 fallback：不动', async () => {
    const actions = makeActions(['setAside'])
    const { deck } = makeDeck([card('a'), card('b')], actions)
    deck.setAside()
    deck.promote('a')
    deck.promote('x')
    expect(ids(deck)).toEqual(['b'])
  })

  test('不在牌堆里、从没被抛出过：加到最前', () => {
    const { deck, events } = makeDeck([card('a')], makeActions())
    deck.promote('x', card('x'))
    expect(ids(deck)).toEqual(['x', 'a'])
    expect(events.at(-1)).toMatchObject({ type: 'arrive', at: 'front', moved: false })
  })

  test('本地放一边的卡：取回到最前；已处理数减一；Z 不再撤到那次放一边', () => {
    const actions = makeActions(['setAside'])
    const { deck } = makeDeck([card('a'), card('b')], actions)
    deck.setAside()
    expect(deck.getState().handled).toBe(1)
    deck.promote('a', card('a', { title: '来源里的牌面' }))
    expect(ids(deck)).toEqual(['a', 'b'])
    expect(deck.getState().queue[0]!.card.title).toBe('来源里的牌面')
    expect(deck.getState().handled).toBe(0)
    expect(deck.getState().history).toEqual([])
    deck.undo()
    expect(ids(deck)).toEqual(['a', 'b'])
    expect(deck.getState().notice).toMatchObject({ code: 'nothing-to-undo' })
  })

  test('经 setAside 出口放一边、出口已返回成功：取回到最前；已处理数减一；Z 不调用 undo 出口', async () => {
    const actions = makeActions()
    const { deck } = makeDeck([card('a'), card('b')], actions)
    deck.setAside()
    await flush()
    expect(actions.setAside).toHaveBeenCalledOnce()
    expect(deck.getState().pending.map((p) => p.phase)).toEqual(['done'])
    deck.promote('a', card('a'))
    expect(ids(deck)).toEqual(['a', 'b'])
    expect(deck.getState().handled).toBe(0)
    expect(deck.getState().pending).toEqual([])
    expect(deck.getState().history).toEqual([])
    deck.undo()
    await flush()
    expect(actions.undo).not.toHaveBeenCalled()
    expect(ids(deck)).toEqual(['a', 'b'])
  })

  test('已处理数不低于 0', () => {
    const actions = makeActions(['setAside'])
    const { deck } = makeDeck([card('a')], actions)
    deck.setAside()
    deck.reset([])
    deck.promote('a', card('a'))
    expect(deck.getState().handled).toBe(0)
  })

  test('撤销窗口里：不动，不出第二张', () => {
    const actions = makeActions()
    const { deck } = makeDeck([card('a'), card('b')], actions, { answerDelayMs: 5000 })
    deck.choose('yes')
    expect(deck.getState().pending.map((p) => p.phase)).toEqual(['window'])
    deck.promote('a', card('a'))
    expect(ids(deck)).toEqual(['b'])
  })

  test('撤销窗口里的放一边：同样不动', () => {
    const actions = makeActions()
    const { deck } = makeDeck([card('a'), card('b')], actions, { answerDelayMs: 5000 })
    deck.setAside()
    expect(deck.getState().pending.map((p) => p.phase)).toEqual(['window'])
    deck.promote('a', card('a'))
    expect(ids(deck)).toEqual(['b'])
    expect(deck.getState().handled).toBe(1)
  })

  test('提交中：不动，不出第二张', () => {
    const actions = makeActions()
    actions.answer.mockReturnValueOnce(deferred<DecisionResult>().promise)
    const { deck } = makeDeck([card('a'), card('b')], actions)
    deck.choose('yes')
    expect(deck.getState().pending.map((p) => p.phase)).toEqual(['committing'])
    deck.promote('a', card('a'))
    expect(ids(deck)).toEqual(['b'])
  })

  test('逐封发送中：不动，不出第二张', async () => {
    const actions = makeActions()
    let report!: (progress: OutboundProgress) => void
    actions.confirmOutbound.mockImplementationOnce((_card, _choice, r) => {
      report = r
      return deferred<DecisionResult>().promise
    })
    const { deck, clock } = makeDeck([sendCard('s'), card('b')], actions)
    deck.primary()
    clock.advance(400)
    deck.confirm()
    report({ type: 'sending', draftId: 's-d1', index: 0, total: 1 })
    expect(deck.getState().pending.map((p) => p.phase)).toEqual(['sending'])
    deck.promote('s', sendCard('s'))
    expect(ids(deck)).toEqual(['b'])
  })

  test('已经作答并提交：不再出现', async () => {
    const { deck } = makeDeck([card('a'), card('b')], makeActions())
    deck.choose('yes')
    await flush()
    expect(deck.getState().pending.map((p) => p.phase)).toEqual(['done'])
    deck.promote('a', card('a'))
    expect(ids(deck)).toEqual(['b'])
    expect(deck.getState().handled).toBe(1)
  })

  test('按冲突撤下：不再出现', async () => {
    const actions = makeActions()
    actions.answer.mockResolvedValueOnce({ status: 'conflict' })
    const { deck } = makeDeck([card('a'), card('b')], actions)
    deck.choose('yes')
    await flush()
    expect(deck.getState().pending).toEqual([])
    deck.promote('a', card('a'))
    expect(ids(deck)).toEqual(['b'])
  })

  test('取回以后来源不再列出它：照常撤下', async () => {
    const actions = makeActions()
    const { deck, events } = makeDeck([card('a'), card('b')], actions)
    deck.setAside()
    await flush()
    deck.promote('a', card('a'))
    deck.sync([card('b')])
    expect(ids(deck)).toEqual(['b'])
    expect(events.at(-1)).toMatchObject({ type: 'leave', wasFront: true })
  })

  test('取回以后来源一直列着它：sync 不出第二张', async () => {
    const actions = makeActions()
    const { deck } = makeDeck([card('a'), card('b')], actions)
    deck.setAside()
    await flush()
    deck.promote('a', card('a'))
    deck.sync([card('a'), card('b')])
    expect(ids(deck)).toEqual(['a', 'b'])
  })

  test('取回以后再放一边、再取回', async () => {
    const actions = makeActions()
    const { deck } = makeDeck([card('a'), card('b')], actions)
    deck.setAside()
    await flush()
    deck.promote('a', card('a'))
    deck.setAside()
    await flush()
    expect(actions.setAside).toHaveBeenCalledTimes(2)
    expect(ids(deck)).toEqual(['b'])
    deck.sync([card('a'), card('b')])
    expect(ids(deck)).toEqual(['b'])
    deck.promote('a', card('a'))
    expect(ids(deck)).toEqual(['a', 'b'])
    expect(deck.getState().handled).toBe(0)
  })
})
