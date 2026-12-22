import { describe, expect, test } from 'vitest'

import type { DecisionResult } from '../../../src/shared/decisions/types'
import {
  card,
  deferred,
  exitCalls,
  flush,
  frontId,
  ids,
  makeActions,
  makeDeck,
  sendCard
} from './deckHarness'

describe('sync', () => {
  test('新卡加到底部，前牌不跳', () => {
    const { deck, events } = makeDeck([card('a'), card('b')], makeActions())
    deck.next()
    expect(frontId(deck)).toBe('b')
    deck.sync([card('a'), card('b'), card('c'), card('d')])
    expect(ids(deck)).toEqual(['b', 'a', 'c', 'd'])
    expect(events.filter((e) => e.type === 'arrive')).toMatchObject([
      { at: 'bottom', moved: false },
      { at: 'bottom', moved: false }
    ])
  })

  test('查询结果里消失的卡撤下，发出 leave', () => {
    const { deck, events } = makeDeck([card('a'), card('b'), card('c')], makeActions())
    deck.sync([card('b'), card('c')])
    expect(ids(deck)).toEqual(['b', 'c'])
    expect(events).toMatchObject([{ type: 'leave', wasFront: true }])
    deck.sync([])
    expect(ids(deck)).toEqual([])
    expect(events.map((e) => e.type)).toEqual(['leave', 'leave', 'leave', 'empty'])
  })

  test('expired 桶的卡被忽略', () => {
    const { deck } = makeDeck([card('a')], makeActions())
    deck.sync([card('a'), card('x', { bucket: 'expired' })])
    expect(ids(deck)).toEqual(['a'])
    deck.sync([card('a', { bucket: 'expired' })])
    expect(ids(deck)).toEqual([])
  })

  test('内容变了的卡原地替换，key 不变；没变的不动', () => {
    const { deck } = makeDeck([card('a'), card('b')], makeActions())
    const before = deck.getState().queue
    deck.sync([card('a', { title: '新标题' }), card('b')])
    const after = deck.getState().queue
    expect(after[0]!.key).toBe(before[0]!.key)
    expect(after[0]!.card.title).toBe('新标题')
    expect(after[1]).toBe(before[1])
  })

  test('只有 dto 变了不算内容变化', () => {
    const { deck } = makeDeck([card('a')], makeActions())
    const before = deck.getState().queue[0]
    deck.sync([card('a', { dto: { id: 'a' } as never })])
    expect(deck.getState().queue[0]).toBe(before)
  })

  test('本地放一边的卡不加回', () => {
    const actions = makeActions(['setAside'])
    const { deck } = makeDeck([card('a'), card('b')], actions)
    deck.setAside()
    deck.sync([card('a'), card('b')])
    expect(ids(deck)).toEqual(['b'])
  })

  test('撤销窗口里、提交中、已提交的卡都不加回', async () => {
    const actions = makeActions()
    const answer = deferred<DecisionResult>()
    actions.answer.mockReturnValueOnce(answer.promise)
    const { deck, clock } = makeDeck([card('w'), card('c'), card('d'), card('x')], actions, {
      answerDelayMs: 5000
    })
    deck.choose('yes')
    deck.choose('yes')
    clock.advance(5000)
    deck.choose('yes')
    const all = [card('w'), card('c'), card('d'), card('x')]
    expect(deck.getState().pending.map((p) => p.phase)).toEqual([
      'committing',
      'committing',
      'window'
    ])
    deck.sync(all)
    expect(ids(deck)).toEqual(['x'])
    answer.resolve({ status: 'ok' })
    await flush()
    deck.sync(all)
    expect(ids(deck)).toEqual(['x'])
  })

  test('撤销或出口 failed 之后，卡片回到牌堆，sync 不再重复加', async () => {
    const actions = makeActions()
    actions.answer.mockResolvedValueOnce({ status: 'failed' })
    const { deck } = makeDeck([card('a'), card('b')], actions)
    deck.choose('yes')
    await flush()
    deck.sync([card('a'), card('b')])
    expect(ids(deck)).toEqual(['a', 'b'])
  })

  test('撤销窗口里的卡从查询结果里消失：取消作答，不调用出口，按 conflict 提示', () => {
    const actions = makeActions()
    const { deck, clock, events } = makeDeck([card('a'), card('b')], actions, {
      answerDelayMs: 5000
    })
    deck.choose('yes')
    deck.sync([card('b')])
    expect(deck.getState().pending).toEqual([])
    expect(deck.getState().history).toEqual([])
    expect(deck.getState().handled).toBe(0)
    expect(deck.getState().notice).toMatchObject({ code: 'conflict', params: { title: '卡片 a' } })
    expect(events.at(-1)).toMatchObject({ type: 'settled', pending: { phase: 'conflict' } })
    clock.advance(10_000)
    expect(exitCalls(actions)).toBe(0)
  })

  test('sync 换了标题，正在写的自由输入保留', () => {
    const { deck } = makeDeck([sendCard('s'), card('n')], makeActions())
    deck.next()
    deck.edit()
    expect(deck.getState().editing?.mode).toBe('note')
    deck.sync([sendCard('s'), card('n', { title: '标题改了' })])
    expect(deck.getState().editing?.mode).toBe('note')
  })
})
