// sync：已作答的卡从来源里消失后，同一个 id 再出现，当成新卡（共享层契约 3.5）。
// 产品里 `dispatch:{id}` 回答后会开新一轮再问，`signal:{id}` 改期后会回来，id 不变。

import { describe, expect, test } from 'vitest'

import type { DecisionResult } from '../../../src/shared/decisions/types'
import { card, deferred, flush, ids, makeActions, makeDeck } from './deckHarness'

describe('sync：消失后再出现的卡', () => {
  test('作答成功，来源去掉它，之后同 id 带着新牌面回来：出现在底部；Z 不动上一次的记录', async () => {
    const actions = makeActions()
    const { deck, events } = makeDeck([card('a'), card('b')], actions)
    deck.choose('yes')
    await flush()
    expect(deck.getState().pending.map((p) => p.phase)).toEqual(['done'])

    deck.sync([card('b')])
    expect(ids(deck)).toEqual(['b'])
    deck.sync([card('b'), card('a', { title: '第二次提问' })])
    expect(ids(deck)).toEqual(['b', 'a'])
    expect(deck.getState().queue[1]!.card.title).toBe('第二次提问')
    expect(events.at(-1)).toMatchObject({ type: 'arrive', at: 'bottom', moved: false })
    // 上一次的记录已清掉；已处理数不动
    expect(deck.getState().pending).toEqual([])
    expect(deck.getState().history).toEqual([])
    expect(deck.getState().handled).toBe(1)

    deck.undo()
    await flush()
    expect(actions.undo).not.toHaveBeenCalled()
    expect(ids(deck)).toEqual(['b', 'a'])
    expect(deck.getState().notice).toMatchObject({ code: 'nothing-to-undo' })
  })

  test('作答成功，来源一直还列着它（读模型没刷新）：不出现', async () => {
    const { deck } = makeDeck([card('a'), card('b')], makeActions())
    deck.choose('yes')
    await flush()
    deck.sync([card('a'), card('b')])
    deck.sync([card('a', { title: '内容变了也一样' }), card('b')])
    expect(ids(deck)).toEqual(['b'])
  })

  test('消失时不清记录：再出现之前，Z 仍然撤的是上一次作答', async () => {
    const actions = makeActions()
    const { deck } = makeDeck([card('a'), card('b')], actions)
    deck.choose('yes')
    await flush()
    deck.sync([card('b')])
    expect(deck.getState().pending.map((p) => p.phase)).toEqual(['done'])
    expect(deck.getState().history).toHaveLength(1)
    deck.undo()
    await flush()
    expect(actions.undo).toHaveBeenCalledOnce()
    expect(ids(deck)).toEqual(['a', 'b'])
  })

  test('出口返回 conflict 撤下的卡：来源去掉后同 id 再出现，出现', async () => {
    const actions = makeActions()
    actions.answer.mockResolvedValueOnce({ status: 'conflict' })
    const { deck } = makeDeck([card('a'), card('b')], actions)
    deck.choose('yes')
    await flush()
    deck.sync([card('a'), card('b')])
    expect(ids(deck)).toEqual(['b'])
    deck.sync([card('b')])
    deck.sync([card('b'), card('a')])
    expect(ids(deck)).toEqual(['b', 'a'])
  })

  test('经 setAside 出口放一边（返回 ok）：来源一直列着时不出现，消失后再出现时出现', async () => {
    const actions = makeActions()
    const { deck } = makeDeck([card('a'), card('b')], actions)
    deck.setAside()
    await flush()
    expect(actions.setAside).toHaveBeenCalledOnce()
    deck.sync([card('a'), card('b')])
    expect(ids(deck)).toEqual(['b'])
    deck.sync([card('b')])
    deck.sync([card('b'), card('a')])
    expect(ids(deck)).toEqual(['b', 'a'])
    expect(deck.getState().history).toEqual([])
  })

  test('本地放一边（没有 setAside 出口）：来源一直列着时不出现，消失后再出现时出现', () => {
    const actions = makeActions(['setAside'])
    const { deck } = makeDeck([card('a'), card('b')], actions)
    deck.setAside()
    deck.sync([card('a'), card('b')])
    expect(ids(deck)).toEqual(['b'])
    deck.sync([card('b')])
    deck.sync([card('b'), card('a')])
    expect(ids(deck)).toEqual(['b', 'a'])
    // 本地放一边的那条撤销记录也去掉，Z 不会再放回一张
    deck.undo()
    expect(ids(deck)).toEqual(['b', 'a'])
    expect(deck.getState().notice).toMatchObject({ code: 'nothing-to-undo' })
  })

  test('撤销窗口里来源抖动：消失时取消窗口，再出现时只有一张', () => {
    const actions = makeActions()
    const { deck, clock } = makeDeck([card('a'), card('b')], actions, { answerDelayMs: 5000 })
    deck.choose('yes')
    deck.sync([card('b')])
    expect(deck.getState().pending).toEqual([])
    deck.sync([card('a'), card('b')])
    deck.sync([card('a'), card('b')])
    expect(ids(deck)).toEqual(['b', 'a'])
    clock.advance(10_000)
    expect(actions.answer).not.toHaveBeenCalled()
  })

  test('提交中来源抖动：不出现第二张；返回 ok 后来源还列着它，也不出现', async () => {
    const actions = makeActions()
    const answer = deferred<DecisionResult>()
    actions.answer.mockReturnValueOnce(answer.promise)
    const { deck, clock } = makeDeck([card('a'), card('b')], actions, { answerDelayMs: 5000 })
    deck.choose('yes')
    clock.advance(5000)
    expect(deck.getState().pending.map((p) => p.phase)).toEqual(['committing'])
    deck.sync([card('b')])
    deck.sync([card('a'), card('b')])
    expect(ids(deck)).toEqual(['b'])
    answer.resolve({ status: 'ok' })
    await flush()
    deck.sync([card('a'), card('b')])
    expect(ids(deck)).toEqual(['b'])
    expect(deck.getState().pending.map((p) => p.phase)).toEqual(['done'])
  })

  test('撤销放回的卡之后再消失又出现：只有一张', async () => {
    const actions = makeActions()
    const { deck } = makeDeck([card('a'), card('b')], actions)
    deck.choose('yes')
    await flush()
    deck.sync([card('b')])
    deck.undo()
    await flush()
    expect(ids(deck)).toEqual(['a', 'b'])
    deck.sync([card('a'), card('b')])
    expect(ids(deck)).toEqual(['a', 'b'])
  })

  test('撤销放回后再答一次，来源一直列着它：不重新出现', async () => {
    const actions = makeActions()
    const { deck } = makeDeck([card('a'), card('b')], actions)
    deck.choose('yes')
    await flush()
    deck.sync([card('b')])
    deck.undo()
    await flush()
    deck.sync([card('a'), card('b')])
    expect(ids(deck)).toEqual(['a', 'b'])

    deck.choose('yes')
    await flush()
    deck.sync([card('a'), card('b')])
    expect(ids(deck)).toEqual(['b'])
  })
})
