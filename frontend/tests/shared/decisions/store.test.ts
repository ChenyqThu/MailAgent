import { describe, expect, test, vi } from 'vitest'

import { NOTICE_LIST_SEPARATOR } from '../../../src/shared/decisions/notices'
import {
  canStopRest,
  deckExits,
  orderedOptions,
  outboundPendings,
  primaryOption
} from '../../../src/shared/decisions/selectors'
import { DECK_EXIT_IDS } from '../../../src/shared/decisions/store'
import type { DecisionResult, RejudgeOutcome } from '../../../src/shared/decisions/types'
import {
  OK,
  TIMING,
  type Report,
  batchCard,
  card,
  deferred,
  exitCalls,
  flush,
  frontId,
  ids,
  makeActions,
  makeDeck,
  opt,
  sendCard
} from './deckHarness'

describe('换牌', () => {
  test('J、K 只换前牌，不作答、不调用出口', () => {
    const actions = makeActions()
    const { deck, events } = makeDeck([card('a'), card('b'), card('c')], actions)
    deck.next({ via: 'key' })
    expect(ids(deck)).toEqual(['b', 'c', 'a'])
    deck.prev({ via: 'key' })
    deck.prev({ via: 'key' })
    expect(ids(deck)).toEqual(['c', 'a', 'b'])
    expect(deck.getState().handled).toBe(0)
    expect(exitCalls(actions)).toBe(0)
    expect(events.map((e) => e.type)).toEqual(['cycle', 'cycle', 'cycle'])
  })
})

describe('普通作答，answerDelayMs 大于 0（产品）', () => {
  test('窗口内撤销：卡片回到前牌，不调用出口', () => {
    const actions = makeActions()
    const { deck, clock } = makeDeck([card('a'), card('b')], actions, { answerDelayMs: 5000 })
    deck.choose('yes')
    expect(ids(deck)).toEqual(['b'])
    expect(deck.getState().pending[0]).toMatchObject({ phase: 'window', outbound: false })
    clock.advance(4999)
    deck.undo()
    expect(ids(deck)).toEqual(['a', 'b'])
    expect(deck.getState().pending).toEqual([])
    clock.advance(10_000)
    expect(actions.answer).not.toHaveBeenCalled()
    expect(deck.getState().notice).toMatchObject({
      code: 'undone',
      params: { what: 'option', label: 'yes' }
    })
  })

  test('窗口结束调用一次出口，带上选项和动作', async () => {
    const actions = makeActions()
    const { deck, clock, events } = makeDeck(
      [card('a', { options: [opt('yes', 'commit', { verb: 'accept' })] })],
      actions,
      { answerDelayMs: 5000 }
    )
    deck.choose('yes')
    clock.advance(5000)
    expect(actions.answer).toHaveBeenCalledTimes(1)
    expect(actions.answer.mock.calls[0]![1]).toEqual({ optionId: 'yes', verb: 'accept' })
    expect(deck.getState().pending[0]!.phase).toBe('committing')
    await flush()
    expect(deck.getState().pending[0]).toMatchObject({ phase: 'done', receipt: 'r-answer' })
    clock.advance(60_000)
    expect(actions.answer).toHaveBeenCalledTimes(1)
    expect(events.map((e) => e.type)).toEqual(['answer', 'empty', 'commit', 'settled'])
  })

  test('交出之后按 Z：没有 undo 出口时提示已经提交、不能撤销', async () => {
    const actions = makeActions(['undo'])
    const { deck, clock } = makeDeck([card('a')], actions, { answerDelayMs: 5000 })
    deck.choose('yes')
    clock.advance(5000)
    await flush()
    deck.undo()
    expect(ids(deck)).toEqual([])
    expect(deck.getState().notice).toMatchObject({
      code: 'undo-refused',
      params: { reason: 'committed' }
    })
  })
})

describe('普通作答，answerDelayMs 为 0（原型）', () => {
  test('立即调用出口；Z 调用 undo 出口，返回 ok 后卡片回到前牌', async () => {
    const actions = makeActions()
    const { deck, events } = makeDeck([card('a'), card('b')], actions)
    deck.choose('no')
    expect(actions.answer).toHaveBeenCalledTimes(1)
    await flush()
    deck.undo()
    expect(actions.undo).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }), 'r-answer')
    expect(ids(deck)).toEqual(['b'])
    await flush()
    expect(ids(deck)).toEqual(['a', 'b'])
    expect(deck.getState().handled).toBe(0)
    expect(deck.getState().pending).toEqual([])
    expect(events.filter((e) => e.type === 'undo')).toHaveLength(1)
  })

  test('撤销栈保留最近 30 次，旧的作答记录随之丢掉', async () => {
    const actions = makeActions()
    const cards = Array.from({ length: 35 }, (_, i) => card(`c${i}`))
    const { deck } = makeDeck(cards, actions)
    for (let i = 0; i < 35; i++) deck.choose('yes')
    await flush()
    expect(deck.getState().history).toHaveLength(30)
    expect(deck.getState().pending).toHaveLength(30)
  })

  test('没有可以撤销的作答', () => {
    const { deck, events } = makeDeck([card('a')], makeActions())
    deck.undo()
    expect(deck.getState().notice?.code).toBe('nothing-to-undo')
    expect(events).toEqual([{ type: 'undo-refused', reason: 'nothing' }])
  })
})

describe('出口返回 conflict、failed、抛异常', () => {
  test('conflict：卡片撤下并提示，之后 sync 不加回', async () => {
    const actions = makeActions()
    actions.answer.mockResolvedValueOnce({ status: 'conflict', message: '已在别处处理' })
    const a = card('a')
    const { deck } = makeDeck([a, card('b')], actions)
    deck.choose('yes')
    await flush()
    expect(ids(deck)).toEqual(['b'])
    expect(deck.getState().notice).toMatchObject({
      code: 'conflict',
      tone: 'warn',
      params: { title: '卡片 a', message: '已在别处处理' }
    })
    expect(deck.getState().pending).toEqual([])
    expect(deck.getState().history).toEqual([])
    deck.sync([a, card('b')])
    expect(ids(deck)).toEqual(['b'])
  })

  test('failed：卡片回到前牌并提示', async () => {
    const actions = makeActions()
    actions.answer.mockResolvedValueOnce({ status: 'failed' })
    const { deck, events } = makeDeck([card('a'), card('b')], actions)
    deck.choose('yes')
    await flush()
    expect(ids(deck)).toEqual(['a', 'b'])
    expect(deck.getState().handled).toBe(0)
    expect(deck.getState().notice?.code).toBe('failed')
    expect(events.at(-1)).toMatchObject({ type: 'arrive', at: 'front' })
  })

  test('出口同步抛异常、返回被拒绝的 Promise，都按 failed 处理', async () => {
    const actions = makeActions()
    actions.answer.mockImplementationOnce(() => {
      throw new Error('boom')
    })
    actions.answer.mockRejectedValueOnce(new Error('network'))
    const { deck } = makeDeck([card('a'), card('b')], actions)
    deck.choose('yes')
    await flush()
    expect(ids(deck)).toEqual(['a', 'b'])
    expect(deck.getState().notice?.code).toBe('failed')
    deck.choose('yes')
    await flush()
    expect(ids(deck)).toEqual(['a', 'b'])
    expect(actions.answer).toHaveBeenCalledTimes(2)
  })

  test('undo 出口失败：卡片不回来，提示不能撤销', async () => {
    const actions = makeActions()
    actions.undo.mockRejectedValueOnce(new Error('x'))
    const { deck } = makeDeck([card('a')], actions)
    deck.choose('yes')
    await flush()
    deck.undo()
    await flush()
    expect(ids(deck)).toEqual([])
    expect(deck.getState().notice).toMatchObject({
      code: 'undo-refused',
      params: { reason: 'committed' }
    })
  })
})

describe('放一边', () => {
  test('有 setAside 出口时交给它，向左抛出', async () => {
    const actions = makeActions()
    const { deck, events } = makeDeck([card('a'), card('b')], actions)
    deck.setAside({ via: 'key' })
    expect(actions.setAside).toHaveBeenCalledTimes(1)
    expect(actions.answer).not.toHaveBeenCalled()
    expect(events[0]).toMatchObject({ type: 'answer', role: 'later', direction: 'left' })
    expect(deck.getState().notice?.code).toBe('set-aside')
  })

  test('卡片自带的放一边选项（改期）优先，并带上提示', () => {
    const actions = makeActions()
    const { deck } = makeDeck(
      [
        card('a', {
          options: [opt('yes', 'commit'), opt('snooze', 'later', { hint: '明早再提醒' })]
        })
      ],
      actions
    )
    deck.setAside()
    expect(deck.getState().history[0]!.option.id).toBe('snooze')
    expect(deck.getState().notice).toMatchObject({
      code: 'set-aside',
      params: { hint: '明早再提醒' }
    })
  })

  test('没有 setAside 出口：只在本地移走，sync 不加回，撤销放回且不调用出口', () => {
    const actions = makeActions(['setAside'])
    const a = card('a')
    const { deck } = makeDeck([a, card('b')], actions)
    deck.setAside()
    expect(ids(deck)).toEqual(['b'])
    expect(deck.getState().pending).toEqual([])
    deck.sync([a, card('b')])
    expect(ids(deck)).toEqual(['b'])
    deck.undo()
    expect(ids(deck)).toEqual(['a', 'b'])
    expect(exitCalls(actions)).toBe(0)
  })
})

describe('对外动作', () => {
  test('第一次按下只进入待确认，armMs 内不确认就退回，什么都不发', () => {
    const actions = makeActions()
    const { deck, clock, events } = makeDeck([sendCard('s')], actions)
    deck.primary({ via: 'key' })
    expect(deck.getState().armed).toEqual({ key: deck.getState().queue[0]!.key, optionId: 'send' })
    expect(deck.getState().notice).toMatchObject({
      code: 'armed',
      params: { count: 1, channel: 'email', to: '林若溪' }
    })
    clock.advance(3999)
    expect(deck.getState().armed).not.toBeNull()
    clock.advance(1)
    expect(deck.getState().armed).toBeNull()
    expect(deck.getState().notice).toMatchObject({
      code: 'disarmed',
      params: { reason: 'timeout' }
    })
    expect(events.map((e) => e.type)).toEqual(['arm', 'disarm'])
    expect(actions.confirmOutbound).not.toHaveBeenCalled()
  })

  test('Esc 退出待确认', () => {
    const { deck } = makeDeck([sendCard('s')], makeActions())
    deck.choose('send')
    deck.escape()
    expect(deck.getState().armed).toBeNull()
    expect(deck.getState().notice).toMatchObject({ code: 'disarmed', params: { reason: 'esc' } })
  })

  test('确认后立即调用 confirmOutbound，带改过的草稿；倒数只用于显示，到零也不由牌堆发出', async () => {
    const actions = makeActions()
    let report: Report = () => undefined
    actions.confirmOutbound.mockImplementationOnce(async (_card, _choice, r) => {
      report = r
      return { status: 'ok', undoMs: 5000, receipt: 'r-1' }
    })
    const { deck, clock, events } = makeDeck([sendCard('s'), card('b')], actions)
    const key = deck.getState().queue[0]!.key
    deck.setDraftBody(key, 's-d1', '改过的正文')
    deck.choose('send', { via: 'click' })
    clock.advance(TIMING.armSettleMs)
    deck.choose('send', { via: 'click' })
    expect(actions.confirmOutbound).toHaveBeenCalledTimes(1)
    expect(actions.confirmOutbound.mock.calls[0]![1]).toEqual({
      optionId: 'send',
      draftBodies: { 's-d1': '改过的正文' }
    })
    expect(ids(deck)).toEqual(['b'])
    expect(deck.getState().pending[0]).toMatchObject({ phase: 'committing', outbound: true })
    expect(deck.getState().pending[0]!.drafts[0]!.body).toBe('改过的正文')
    await flush()
    expect(deck.getState().pending[0]).toMatchObject({
      phase: 'window',
      totalMs: 5000,
      leftMs: 5000,
      receipt: 'r-1'
    })
    expect(deck.getState().notice).toMatchObject({ code: 'queued', params: { seconds: 5 } })
    clock.advance(2000)
    expect(deck.getState().pending[0]!.leftMs).toBe(3000)
    clock.advance(10_000)
    expect(deck.getState().pending[0]).toMatchObject({ phase: 'window', leftMs: 0 })
    expect(actions.confirmOutbound).toHaveBeenCalledTimes(1)

    report({ type: 'sending', draftId: 's-d1', index: 1, total: 1 })
    report({ type: 'sent' })
    expect(deck.getState().pending[0]).toMatchObject({ phase: 'sent', sent: ['s-d1'] })
    expect(deck.getState().notice).toMatchObject({ code: 'sent', params: { count: 1 } })
    expect(events.map((e) => e.type)).toEqual(['arm', 'queue', 'commit', 'settled', 'send', 'sent'])

    deck.undo()
    expect(actions.undo).not.toHaveBeenCalled()
    expect(deck.getState().notice).toMatchObject({
      code: 'undo-refused',
      params: { reason: 'sent' }
    })
    clock.advance(2200)
    expect(deck.getState().pending).toEqual([])
  })

  test('撤销窗口内按 Z：调用 undo 出口，结果以出口返回为准', async () => {
    const actions = makeActions()
    const undoResult = deferred<DecisionResult>()
    actions.undo.mockReturnValueOnce(undoResult.promise)
    const { deck, clock } = makeDeck([sendCard('s'), card('b')], actions)
    deck.primary()
    clock.advance(TIMING.armSettleMs)
    deck.primary()
    await flush()
    deck.undo()
    expect(actions.undo).toHaveBeenCalledWith(expect.objectContaining({ id: 's' }), 'r-send')
    expect(ids(deck)).toEqual(['b'])
    undoResult.resolve(OK)
    await flush()
    expect(ids(deck)).toEqual(['s', 'b'])
    expect(deck.getState().pending[0]!.phase).toBe('undone')
    expect(deck.getState().notice).toMatchObject({ code: 'undone', params: { what: 'drafts' } })
  })

  test('批量发送：停止其余交给出口，停下的结果按出口回报', async () => {
    const actions = makeActions()
    let report: Report = () => undefined
    actions.confirmOutbound.mockImplementationOnce(async (_c, _ch, r) => {
      report = r
      return { status: 'ok', undoMs: 5000, receipt: 'r-b' }
    })
    const { deck, events, clock } = makeDeck([batchCard('b')], actions)
    deck.primary()
    clock.advance(TIMING.armSettleMs)
    deck.primary()
    await flush()
    report({ type: 'sending', draftId: 'd-fang', index: 1, total: 3 })
    const p = deck.getState().pending[0]!
    expect(p).toMatchObject({ phase: 'sending', sent: ['d-fang'] })
    deck.stopRest(p.id)
    expect(actions.stopRest).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }), 'r-b')
    expect(deck.getState().pending[0]!.phase).toBe('sending')
    report({ type: 'stopped', sent: ['d-fang'], unsent: ['d-qiao', 'd-ye'] })
    expect(deck.getState().pending[0]!.phase).toBe('stopped')
    expect(deck.getState().notice).toMatchObject({
      code: 'stopped-rest',
      params: {
        sentCount: 1,
        sentTo: '方语桐',
        unsentCount: 2,
        unsentTo: ['乔子默', '叶知秋'].join(NOTICE_LIST_SEPARATOR)
      }
    })
    expect(events.at(-1)).toMatchObject({ type: 'stop' })
  })

  test('逐封发送中按 Z：调用 stopRest，撤销栈去掉这一条', async () => {
    const actions = makeActions()
    let report: Report = () => undefined
    actions.confirmOutbound.mockImplementationOnce(async (_c, _ch, r) => {
      report = r
      return { status: 'ok', undoMs: 5000 }
    })
    const { deck, clock } = makeDeck([batchCard('b')], actions)
    deck.primary()
    clock.advance(TIMING.armSettleMs)
    deck.primary()
    await flush()
    report({ type: 'sending', draftId: 'd-fang', index: 1, total: 3 })
    deck.undo()
    expect(actions.stopRest).toHaveBeenCalledTimes(1)
    expect(deck.getState().history).toEqual([])
  })

  test('confirmOutbound 返回 failed：卡片回到牌堆；进度回报 failed 且一封没发时同样', async () => {
    const actions = makeActions()
    actions.confirmOutbound.mockResolvedValueOnce({ status: 'failed' })
    const { deck, clock } = makeDeck([sendCard('s')], actions)
    deck.primary()
    clock.advance(TIMING.armSettleMs)
    deck.primary()
    await flush()
    expect(ids(deck)).toEqual(['s'])
    expect(deck.getState().notice?.code).toBe('failed')

    let report: Report = () => undefined
    actions.confirmOutbound.mockImplementationOnce(async (_c, _ch, r) => {
      report = r
      return { status: 'ok', undoMs: 5000 }
    })
    deck.primary()
    clock.advance(TIMING.armSettleMs)
    deck.primary()
    await flush()
    report({ type: 'failed', message: 'SMTP 拒收' })
    expect(ids(deck)).toEqual(['s'])
    expect(deck.getState().notice).toMatchObject({
      code: 'failed',
      params: { message: 'SMTP 拒收' }
    })
  })

  test('没有 confirmOutbound：对外、改草稿再发、逐封查看都不可用，方法不动，改一下回到自由输入', () => {
    const actions = makeActions(['confirmOutbound'])
    const { deck, events } = makeDeck([batchCard('b'), sendCard('s')], actions)
    expect(orderedOptions(deck.getState().queue[0]!.card, actions).map((o) => o.id)).toEqual(['no'])
    deck.primary()
    deck.choose('send-all')
    deck.choose('one-by-one')
    expect(deck.getState().armed).toBeNull()
    expect(deck.getState().expanded).toEqual({})
    deck.next()
    deck.choose('edit-send')
    expect(deck.getState().editing).toBeNull()
    deck.edit()
    expect(deck.getState().editing?.mode).toBe('note')
    expect(events.filter((e) => e.type === 'arm' || e.type === 'press')).toEqual([])
    expect(exitCalls(actions)).toBe(0)
  })
})

describe('出口异步返回和用户操作交错', () => {
  test('普通作答提交中按 Z：出口返回 ok 后接着调用 undo 出口', async () => {
    const actions = makeActions()
    const answer = deferred<DecisionResult>()
    actions.answer.mockReturnValueOnce(answer.promise)
    const { deck } = makeDeck([card('a'), card('b')], actions)
    deck.choose('yes')
    deck.undo()
    expect(actions.undo).not.toHaveBeenCalled()
    answer.resolve({ status: 'ok', receipt: 'late' })
    await flush()
    expect(actions.undo).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }), 'late')
    await flush()
    expect(ids(deck)).toEqual(['a', 'b'])
  })

  test('普通作答提交中按 Z、没有 undo 出口：立即提示不能撤销', () => {
    const actions = makeActions(['undo'])
    actions.answer.mockReturnValueOnce(deferred<DecisionResult>().promise)
    const { deck } = makeDeck([card('a')], actions)
    deck.choose('yes')
    deck.undo()
    expect(deck.getState().notice).toMatchObject({
      code: 'undo-refused',
      params: { reason: 'committed' }
    })
  })

  test('提交中 sync 带回同一张卡：不加回；出口返回 ok 后也不加回', async () => {
    const actions = makeActions()
    const answer = deferred<DecisionResult>()
    actions.answer.mockReturnValueOnce(answer.promise)
    const a = card('a')
    const { deck } = makeDeck([a, card('b')], actions)
    deck.choose('yes')
    deck.sync([a, card('b')])
    expect(ids(deck)).toEqual(['b'])
    answer.resolve(OK)
    await flush()
    deck.sync([a, card('b')])
    expect(ids(deck)).toEqual(['b'])
  })

  test('confirmOutbound 还没返回时按 Z：返回 ok 且有窗口后调用 undo 出口', async () => {
    const actions = makeActions()
    const confirm = deferred<DecisionResult>()
    actions.confirmOutbound.mockReturnValueOnce(confirm.promise)
    const { deck, clock } = makeDeck([sendCard('s')], actions)
    deck.primary()
    clock.advance(TIMING.armSettleMs)
    deck.primary()
    deck.undo()
    expect(actions.undo).not.toHaveBeenCalled()
    confirm.resolve({ status: 'ok', undoMs: 5000, receipt: 'r-late' })
    await flush()
    expect(actions.undo).toHaveBeenCalledWith(expect.objectContaining({ id: 's' }), 'r-late')
    await flush()
    expect(ids(deck)).toEqual(['s'])
  })

  test('confirmOutbound 还没返回时按停止其余：同样等返回后撤销', async () => {
    const actions = makeActions()
    const confirm = deferred<DecisionResult>()
    actions.confirmOutbound.mockReturnValueOnce(confirm.promise)
    const { deck, clock } = makeDeck([batchCard('b')], actions)
    deck.primary()
    clock.advance(TIMING.armSettleMs)
    deck.primary()
    deck.stopRest(deck.getState().pending[0]!.id)
    confirm.resolve({ status: 'ok', undoMs: 5000, receipt: 'r' })
    await flush()
    expect(actions.undo).toHaveBeenCalledTimes(1)
    expect(actions.stopRest).not.toHaveBeenCalled()
  })

  test('confirmOutbound 还没返回时按 Z，出口返回没有窗口：拒绝撤销', async () => {
    const actions = makeActions()
    const confirm = deferred<DecisionResult>()
    actions.confirmOutbound.mockReturnValueOnce(confirm.promise)
    const { deck, clock } = makeDeck([sendCard('s')], actions)
    deck.primary()
    clock.advance(TIMING.armSettleMs)
    deck.primary()
    deck.undo()
    confirm.resolve(OK)
    await flush()
    expect(actions.undo).not.toHaveBeenCalled()
    expect(deck.getState().notice).toMatchObject({
      code: 'undo-refused',
      params: { reason: 'sent' }
    })
  })

  test('confirmOutbound 还没返回时按 Z，出口先回报 sending：立即停止其余，不调用 undo', async () => {
    const actions = makeActions()
    const confirm = deferred<DecisionResult>()
    let report: Report = () => undefined
    actions.confirmOutbound.mockImplementationOnce((_c, _ch, r) => {
      report = r
      return confirm.promise
    })
    const { deck, clock } = makeDeck([batchCard('b')], actions)
    deck.primary()
    clock.advance(TIMING.armSettleMs)
    deck.primary()
    deck.undo()
    expect(actions.stopRest).not.toHaveBeenCalled()
    report({ type: 'sending', draftId: 'd-fang', index: 1, total: 3 })
    expect(actions.stopRest).toHaveBeenCalledTimes(1)
    expect(actions.stopRest).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }), undefined)
    expect(deck.getState().history).toEqual([])
    report({ type: 'sending', draftId: 'd-qiao', index: 2, total: 3 })
    confirm.resolve({ status: 'ok', undoMs: 5000, receipt: 'r-late' })
    await flush()
    deck.undo()
    expect(actions.stopRest).toHaveBeenCalledTimes(1)
    expect(actions.undo).not.toHaveBeenCalled()
    expect(deck.getState().pending[0]!.receipt).toBe('r-late')
  })

  test('confirmOutbound 还没返回时按 Z，出口先回报 sending、没有 stopRest 出口：提示不能撤销', async () => {
    const actions = makeActions(['stopRest'])
    const confirm = deferred<DecisionResult>()
    let report: Report = () => undefined
    actions.confirmOutbound.mockImplementationOnce((_c, _ch, r) => {
      report = r
      return confirm.promise
    })
    const { deck, clock } = makeDeck([batchCard('b')], actions)
    deck.primary()
    clock.advance(TIMING.armSettleMs)
    deck.primary()
    deck.undo()
    report({ type: 'sending', draftId: 'd-fang', index: 1, total: 3 })
    expect(deck.getState().notice).toMatchObject({
      code: 'undo-refused',
      params: { reason: 'sent' }
    })
    confirm.resolve({ status: 'ok', undoMs: 5000 })
    await flush()
    expect(actions.undo).not.toHaveBeenCalled()
    expect(exitCalls(actions)).toBe(1)
  })

  test('出口返回时牌堆已经 dispose：不改状态，也不通知监听者', async () => {
    const actions = makeActions()
    const answer = deferred<DecisionResult>()
    const confirm = deferred<DecisionResult>()
    const rejudge = deferred<RejudgeOutcome>()
    const ask = deferred<{ reply: string }>()
    actions.answer.mockReturnValueOnce(answer.promise)
    actions.confirmOutbound.mockReturnValueOnce(confirm.promise)
    actions.rejudge.mockReturnValueOnce(rejudge.promise)
    actions.ask.mockReturnValueOnce(ask.promise)
    const stale = card('st', {
      stale: { reason: '有新消息', basis: '林若溪又来了一封' },
      options: [opt('rejudge', 'rejudge'), opt('yes', 'commit')]
    })
    const { deck, events, clock } = makeDeck([card('a'), sendCard('s'), stale, card('q')], actions)
    deck.choose('yes')
    deck.primary()
    clock.advance(TIMING.armSettleMs)
    deck.primary()
    deck.primary()
    deck.ask()
    deck.submitNote('依据是什么')
    const before = deck.getState()
    const listener = vi.fn()
    deck.subscribe(listener)
    const eventCount = events.length
    deck.dispose()
    answer.resolve(OK)
    confirm.resolve({ status: 'ok', undoMs: 5000 })
    rejudge.resolve({ kind: 'withdraw', reason: '不用了' })
    ask.resolve({ reply: '在邮件里' })
    await flush()
    expect(deck.getState()).toBe(before)
    expect(listener).not.toHaveBeenCalled()
    expect(events).toHaveLength(eventCount)
  })

  test('出口返回时牌堆已经 reset：丢弃返回', async () => {
    const actions = makeActions()
    const answer = deferred<DecisionResult>()
    actions.answer.mockReturnValueOnce(answer.promise)
    const { deck } = makeDeck([card('a')], actions)
    deck.choose('yes')
    deck.reset([card('x')])
    answer.resolve({ status: 'failed' })
    await flush()
    expect(ids(deck)).toEqual(['x'])
    expect(deck.getState().notice).toBeNull()
  })
})

describe('dispose', () => {
  test('窗口里还没交出的普通作答立即交给出口，然后停掉所有计时', () => {
    const actions = makeActions()
    const { deck, clock } = makeDeck([card('a'), card('b'), sendCard('s')], actions, {
      answerDelayMs: 5000
    })
    deck.choose('yes')
    deck.setAside()
    deck.primary()
    expect(actions.answer).not.toHaveBeenCalled()
    deck.dispose()
    expect(actions.answer).toHaveBeenCalledTimes(1)
    expect(actions.setAside).toHaveBeenCalledTimes(1)
    expect(clock.pending()).toBe(0)
    clock.advance(10_000)
    expect(actions.answer).toHaveBeenCalledTimes(1)
  })
})

describe('重新判断', () => {
  const stale = (outcomeId: string) =>
    card(outcomeId, {
      stale: { reason: '有新消息', basis: '林若溪 09:05 又来了一封' },
      recommendedId: 'yes',
      options: [opt('yes', 'commit'), opt('rejudge', 'rejudge'), opt('no', 'commit')]
    })

  test('过期卡 Enter 是重新判断；更新后清掉过期，卡片原地刷新', async () => {
    const actions = makeActions()
    actions.rejudge.mockResolvedValueOnce({
      kind: 'update',
      reason: '草稿已改写',
      patch: { title: '按改过的草稿回复' }
    })
    const { deck, events } = makeDeck([stale('a'), card('b')], actions)
    deck.primary({ via: 'key' })
    expect(deck.getState().rejudging).toEqual({ [deck.getState().queue[0]!.key]: true })
    expect(deck.getState().notice?.code).toBe('rejudging')
    deck.choose('yes')
    expect(actions.answer).not.toHaveBeenCalled()
    await flush()
    const front = deck.getState().queue[0]!.card
    expect(front.title).toBe('按改过的草稿回复')
    expect(front.stale).toBeUndefined()
    expect(deck.getState().rejudging).toEqual({})
    expect(deck.getState().notice).toMatchObject({
      code: 'rejudge-updated',
      params: { reason: '草稿已改写' }
    })
    expect(events.map((e) => e.type)).toEqual(['rejudge-start', 'rejudged'])
  })

  test('撤下：卡片离开牌堆', async () => {
    const actions = makeActions()
    actions.rejudge.mockResolvedValueOnce({ kind: 'withdraw', reason: '已经补上了' })
    const { deck, events } = makeDeck([stale('a'), card('b')], actions)
    deck.pickIndex(1)
    await flush()
    expect(ids(deck)).toEqual(['b'])
    expect(deck.getState().notice).toMatchObject({
      code: 'rejudge-withdrawn',
      params: { reason: '已经补上了' }
    })
    expect(events.at(-1)).toMatchObject({ type: 'rejudged', wasFront: true })
  })

  test('没有 rejudge 出口：过期卡的主按钮回到推荐项', () => {
    const actions = makeActions(['rejudge'])
    const { deck } = makeDeck([stale('a')], actions)
    deck.primary()
    expect(deck.getState().rejudging).toEqual({})
    expect(actions.answer).toHaveBeenCalledTimes(1)
    expect(actions.answer.mock.calls[0]![1].optionId).toBe('yes')
  })

  test('replaceCard 让卡片过期：提示过期依据', () => {
    const { deck, events } = makeDeck([card('a')], makeActions())
    const key = deck.getState().queue[0]!.key
    deck.replaceCard(key, card('a', { stale: { reason: 'r', basis: '王立衡今天回信了' } }))
    expect(deck.getState().notice).toMatchObject({
      code: 'stale',
      params: { basis: '王立衡今天回信了' }
    })
    expect(events.at(-1)?.type).toBe('stale')
  })
})

describe('提问和自由输入', () => {
  test('先问个问题：回答写在卡片上', async () => {
    const actions = makeActions()
    const { deck, events } = makeDeck([card('a')], actions)
    deck.ask()
    expect(deck.getState().editing?.mode).toBe('ask')
    deck.submitNote('  依据是什么 ')
    expect(actions.ask).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }), '依据是什么')
    expect(deck.getState().notice?.code).toBe('asked')
    await flush()
    const key = deck.getState().queue[0]!.key
    expect(deck.getState().asks[key]).toEqual({ question: '依据是什么', reply: '依据在邮件里' })
    expect(events.map((e) => e.type)).toEqual(['edit', 'ask', 'reply'])
    expect(actions.answer).not.toHaveBeenCalled()
  })

  test('没有 ask 出口：「先问个问题」不动', () => {
    const { deck } = makeDeck([card('a')], makeActions(['ask']))
    deck.ask()
    deck.choose(DECK_EXIT_IDS.ask)
    expect(deck.getState().editing).toBeNull()
  })

  test('自由输入作答：带上原话', () => {
    const actions = makeActions()
    const { deck } = makeDeck([card('a')], actions)
    deck.edit()
    expect(deck.getState().editing?.mode).toBe('note')
    deck.submitNote('先等周五再说')
    expect(actions.answer.mock.calls[0]![1]).toEqual({ optionId: 'note', note: '先等周五再说' })
    expect(deck.getState().notice).toMatchObject({
      code: 'answered',
      params: { note: '先等周五再说' }
    })
  })

  test('不能自由输入的卡：E 不动', () => {
    const { deck } = makeDeck([card('a', { freeText: false })], makeActions())
    deck.edit()
    expect(deck.getState().editing).toBeNull()
  })

  test('「以后都这样」带上规则范围', () => {
    const actions = makeActions()
    const { deck } = makeDeck(
      [
        card('a', {
          kind: 'approve',
          options: [opt('task', 'commit'), opt('always', 'commit')],
          ruleScope: '以后只读看板时不再询问'
        })
      ],
      actions
    )
    deck.choose('always')
    expect(actions.answer.mock.calls[0]![1]).toMatchObject({ rule: '以后只读看板时不再询问' })
    expect(deck.getState().notice).toMatchObject({ params: { rule: '以后只读看板时不再询问' } })
  })
})

describe('逐项选择、逐封查看、改草稿', () => {
  test('审阅卡逐项选择后，接受只带勾选的几项', () => {
    const actions = makeActions()
    const review = card('r', {
      kind: 'review',
      recommendedId: 'accept-all',
      options: [opt('accept-all', 'commit'), opt('pick', 'select-items'), opt('reject', 'commit')],
      changes: [
        { field: '截止', from: '本周五', to: '下周二' },
        { field: '现状', from: '等回复', to: '同意' },
        { field: '干系人', from: '王立衡', to: '王立衡、顾清和' }
      ]
    })
    const { deck, events } = makeDeck([review], actions)
    const key = deck.getState().queue[0]!.key
    deck.choose('pick', { via: 'key' })
    expect(deck.getState().pickMode[key]).toBe(true)
    expect(events.at(-1)).toMatchObject({ type: 'press' })
    deck.togglePick(key, 1)
    deck.primary()
    expect(actions.answer.mock.calls[0]![1]).toEqual({
      optionId: 'accept-all',
      acceptedChanges: [true, false, true]
    })
    expect(deck.getState().notice).toMatchObject({
      code: 'answered',
      params: { label: 'accept-all', picked: 2, total: 3 }
    })
  })

  test('批量卡逐封查看：展开、收起，不作答', () => {
    const actions = makeActions()
    const { deck } = makeDeck([batchCard('b')], actions)
    const key = deck.getState().queue[0]!.key
    deck.choose('one-by-one')
    expect(deck.getState().expanded[key]).toBe(true)
    deck.choose('one-by-one')
    expect(deck.getState().expanded[key]).toBe(false)
    expect(exitCalls(actions)).toBe(0)
  })

  test('编辑后发送：进入改草稿，待确认时保留改草稿', () => {
    const { deck } = makeDeck([sendCard('s')], makeActions())
    deck.choose('edit-send')
    expect(deck.getState().editing?.mode).toBe('draft')
    deck.choose('send')
    expect(deck.getState().armed).not.toBeNull()
    expect(deck.getState().editing?.mode).toBe('draft')
  })

  test('撤销条只列对外动作', async () => {
    const actions = makeActions()
    const { deck, clock } = makeDeck([card('a'), sendCard('s')], actions)
    deck.choose('yes')
    deck.primary()
    clock.advance(TIMING.armSettleMs)
    deck.primary()
    await flush()
    expect(deck.getState().pending).toHaveLength(2)
    expect(outboundPendings(deck.getState()).map((p) => p.entry.card.id)).toEqual(['s'])
  })
})

describe('外部驱动', () => {
  test('store.actions 就是创建时传入的那个对象', () => {
    const actions = makeActions()
    const { deck } = makeDeck([card('a')], actions)
    expect(deck.actions).toBe(actions)
  })

  test('append 加到底部前牌不动；promote 调到最前', () => {
    const { deck, events } = makeDeck([card('a'), card('b')], makeActions())
    deck.append(card('c'))
    expect(ids(deck)).toEqual(['a', 'b', 'c'])
    deck.promote('c')
    expect(ids(deck)).toEqual(['c', 'a', 'b'])
    deck.promote('z', card('z'))
    expect(frontId(deck)).toBe('z')
    expect(events.map((e) => e.type)).toEqual(['arrive', 'arrive', 'arrive'])
  })

  test('setTiming 改变之后的作答窗口', () => {
    const actions = makeActions()
    const { deck, clock } = makeDeck([card('a')], actions)
    deck.setTiming({ answerDelayMs: 1000 })
    deck.choose('yes')
    expect(actions.answer).not.toHaveBeenCalled()
    clock.advance(1000)
    expect(actions.answer).toHaveBeenCalledTimes(1)
  })
})

describe('能力缺失和选择器', () => {
  test('没有 stopRest 出口：停止其余不动，逐封发送中按 Z 提示已经发出', async () => {
    const actions = makeActions(['stopRest'])
    let report: Report = () => undefined
    actions.confirmOutbound.mockImplementationOnce(async (_c, _ch, r) => {
      report = r
      return { status: 'ok', undoMs: 5000 }
    })
    const { deck, clock } = makeDeck([batchCard('b')], actions)
    deck.primary()
    clock.advance(TIMING.armSettleMs)
    deck.primary()
    await flush()
    report({ type: 'sending', draftId: 'd-fang', index: 1, total: 3 })
    const p = deck.getState().pending[0]!
    expect(canStopRest(p, actions)).toBe(false)
    expect(canStopRest(p, makeActions())).toBe(true)
    deck.stopRest(p.id)
    expect(deck.getState().pending[0]!.phase).toBe('sending')
    deck.undo()
    expect(deck.getState().notice).toMatchObject({
      code: 'undo-refused',
      params: { reason: 'sent' }
    })
    expect(actions.undo).not.toHaveBeenCalled()
  })

  test('三个通用出口按能力给出', () => {
    const all = makeActions()
    expect(deckExits(sendCard('s'), all)).toEqual({ ask: true, edit: 'draft', later: true })
    expect(deckExits(sendCard('s'), makeActions(['confirmOutbound', 'ask']))).toEqual({
      ask: false,
      edit: 'note',
      later: true
    })
    expect(deckExits(card('a', { freeText: false }), all)).toEqual({
      ask: true,
      edit: null,
      later: true
    })
    expect(deckExits(card('a', { answerable: 'unknown' }), all)).toEqual({
      ask: false,
      edit: null,
      later: true
    })
  })

  test('没有推荐项时 Enter 不动；数字键按可用选项的顺序', () => {
    const actions = makeActions()
    const noPick = card('a', { recommendedId: null })
    expect(primaryOption(noPick, actions)).toBeNull()
    const { deck } = makeDeck([noPick], actions)
    deck.primary()
    expect(actions.answer).not.toHaveBeenCalled()
    deck.pickIndex(2)
    expect(actions.answer.mock.calls[0]![1].optionId).toBe('no')
  })

  test('可作答的批准卡按 primary()：只发 press 事件，不调用任何出口', () => {
    const actions = makeActions()
    const approve = card('ap', {
      kind: 'approve',
      recommendedId: 'open',
      options: [opt('open', 'open')],
      freeText: false
    })
    const { deck, events } = makeDeck([approve], actions)
    deck.primary({ via: 'key' })
    expect(events).toMatchObject([{ type: 'press', option: { id: 'open' }, via: 'key' }])
    expect(ids(deck)).toEqual(['ap'])
    expect(exitCalls(actions)).toBe(0)
  })

  test('open、retry 只播「按下」，不离开牌堆也不调用出口', () => {
    const actions = makeActions()
    const { deck, events } = makeDeck(
      [card('a', { options: [opt('retry', 'retry'), opt('open', 'open')], recommendedId: null })],
      actions
    )
    deck.pickIndex(1)
    deck.choose('open')
    expect(ids(deck)).toEqual(['a'])
    expect(events.map((e) => e.type)).toEqual(['press', 'press'])
    expect(exitCalls(actions)).toBe(0)
  })
})
