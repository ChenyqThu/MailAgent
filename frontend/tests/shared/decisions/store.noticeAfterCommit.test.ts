// 普通作答的通知「已选「…」 · Z 撤销」：撤销窗口里写着 Z 撤销；窗口结束、出口接下之后，
// 没有 undo 出口时 Z 已经撤不回，这条通知撤掉（共享层契约 3.4 末条、3.6 第 4 步）。
// 失败、冲突的通知和对外动作的排队通知不受影响。

import type { TFunction } from 'i18next'
import { beforeAll, describe, expect, test } from 'vitest'

import { noticeText, type TextCtx } from '../../../src/shared/decisions/deckText'
import type { DecisionDeckStore, DecisionResult } from '../../../src/shared/decisions/types'
import i18n from '../../../src/shared/i18n'
import { card, flush, makeActions, makeDeck, opt, sendCard } from './deckHarness'

const WINDOW_MS = 5000

let zh: TextCtx

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
  zh = { t: i18n.getFixedT('zh-CN') as TFunction, locale: 'zh-CN' }
})

function noticeOf(deck: DecisionDeckStore): string | null {
  const notice = deck.getState().notice
  return notice ? noticeText(zh, notice) : null
}

/** 产品出口的形状：只有 answer 和 setAside */
function productDeck() {
  const actions = makeActions(['undo', 'confirmOutbound', 'stopRest', 'rejudge', 'ask'])
  const { deck, clock } = makeDeck([card('a'), card('b'), card('c')], actions, {
    answerDelayMs: WINDOW_MS
  })
  return { deck, clock, actions }
}

describe('没有 undo 出口（产品）', () => {
  test('窗口里写着 Z 撤销；窗口结束、提交成功后不再出现 Z 撤销', async () => {
    const { deck, clock } = productDeck()
    deck.choose('yes')
    expect(noticeOf(deck)).toBe('已选「yes」 · Z 撤销')

    clock.advance(WINDOW_MS)
    await flush()
    expect(deck.getState().pending.map((p) => p.phase)).toEqual(['done'])
    expect(noticeOf(deck) ?? '').not.toContain('撤销')
  })

  test('放一边经出口提交成功后同样撤掉', async () => {
    const { deck, clock, actions } = productDeck()
    deck.setAside()
    expect(noticeOf(deck)).toBe('放一边 · Z 撤销')
    clock.advance(WINDOW_MS)
    await flush()
    expect(actions.setAside).toHaveBeenCalledOnce()
    expect(noticeOf(deck) ?? '').not.toContain('撤销')
  })

  test('后来又有了别的通知：前一次提交成功时不动它', async () => {
    const { deck, clock } = productDeck()
    deck.choose('yes')
    clock.advance(WINDOW_MS - 1000)
    deck.choose('no')
    expect(noticeOf(deck)).toBe('已选「no」 · Z 撤销')

    // 第一次作答的窗口先结束：第二次的通知还在窗口里，照旧留着
    clock.advance(1000)
    await flush()
    expect(noticeOf(deck)).toBe('已选「no」 · Z 撤销')

    clock.advance(WINDOW_MS)
    await flush()
    expect(noticeOf(deck) ?? '').not.toContain('撤销')
  })

  test.each([
    ['failed', 'failed'],
    ['conflict', 'conflict']
  ] as const)('出口返回 %s：通知照旧', async (status, code) => {
    const { deck, clock, actions } = productDeck()
    actions.answer.mockResolvedValueOnce({ status } as DecisionResult)
    deck.choose('yes')
    clock.advance(WINDOW_MS)
    await flush()
    expect(deck.getState().notice).toMatchObject({ code, params: { title: '卡片 a' } })
  })
})

describe('有 undo 出口', () => {
  test('普通作答提交后 Z 仍能撤，通知留着', async () => {
    const actions = makeActions()
    const { deck, clock } = makeDeck([card('a'), card('b')], actions, {
      answerDelayMs: WINDOW_MS
    })
    deck.choose('yes')
    clock.advance(WINDOW_MS)
    await flush()
    expect(noticeOf(deck)).toBe('已选「yes」 · Z 撤销')
  })

  test('对外动作：出口返回后的排队通知带着 Z 撤销，不受影响', async () => {
    const actions = makeActions()
    const { deck, clock } = makeDeck(
      [sendCard('s', { options: [opt('send', 'outbound')] }), card('b')],
      actions,
      { answerDelayMs: WINDOW_MS }
    )
    deck.primary()
    clock.advance(400)
    deck.primary()
    await flush()
    expect(deck.getState().pending[0]).toMatchObject({ outbound: true, phase: 'window' })
    expect(noticeOf(deck)).toContain('Z 撤销')
  })
})
