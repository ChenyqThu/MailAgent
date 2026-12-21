// @vitest-environment happy-dom
//
// 紧凑牌堆的撤销入口：紧凑密度不显示顶部通知，普通作答和放一边之后，在撤销窗口里牌堆下方有一个
// 看得见、点得到的「撤销」；窗口结束（交给出口、又没有 undo 出口）后消失。出现时不抢焦点。
// 出口按产品配置：普通作答有 5 秒窗口，没有 undo 出口。

import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { SharedMotionContext, defaultMotionEnv } from '../../../src/shared/agent-activity'
import { DecisionDeck } from '../../../src/shared/decisions/DecisionDeck'
import type { DeckDensity } from '../../../src/shared/decisions/types'
import { __resetShortcutBus } from '../../../src/shared/hooks/useShortcut'
import i18n from '../../../src/shared/i18n'
import { MOTION_TOKENS } from '../../../src/shared/lib/motion-tokens'
import type { DecisionCardModel } from '../../../src/shared/decisions/types'
import { DECK_TIMING_DEFAULTS } from '../../../src/shared/lib/motion-tokens'
import {
  card,
  deferred,
  flush,
  ids,
  makeActions,
  makeDeck,
  sendCard,
  type FakeClock
} from './deckHarness'

const WINDOW_MS = MOTION_TOKENS.undo.duration

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

beforeEach(() => {
  __resetShortcutBus()
})

afterEach(() => {
  cleanup()
  __resetShortcutBus()
})

function mount(
  density: DeckDensity,
  reduced = true,
  cards: readonly DecisionCardModel[] = [card('a'), card('b')],
  actions = makeActions(['undo'])
) {
  const { deck, clock } = makeDeck(cards, actions, { answerDelayMs: WINDOW_MS })
  const { container } = render(
    <SharedMotionContext.Provider value={defaultMotionEnv(reduced)}>
      <DecisionDeck store={deck} density={density} />
    </SharedMotionContext.Provider>
  )
  const root = container.querySelector<HTMLElement>('[data-deck]')!
  return { deck, clock, actions, container, root }
}

const undoRow = (container: HTMLElement): HTMLElement | null =>
  container.querySelector<HTMLElement>('[data-answer-undo]')

const undoButton = (container: HTMLElement): HTMLButtonElement | null =>
  undoRow(container)?.querySelector<HTMLButtonElement>('button') ?? null

async function endWindow(clock: FakeClock): Promise<void> {
  act(() => clock.advance(WINDOW_MS))
  await act(async () => {
    await flush()
  })
}

function act1(fn: () => void): void {
  act(() => fn())
}

describe('紧凑牌堆：撤销窗口里有看得见的撤销入口', () => {
  test.each([true, false])(
    '放一边之后出现，点了卡片回到最前、不调用出口（减少动效 %s）',
    async (reduced) => {
      const { deck, actions, container } = mount('compact', reduced)
      expect(undoRow(container)).toBeNull()

      act1(() => deck.setAside({ via: 'click' }))
      expect(ids(deck)).toEqual(['b'])
      const row = undoRow(container)
      expect(row).not.toBeNull()
      expect(row!.textContent).toContain('已放一边')
      expect(undoButton(container)!.textContent).toContain('撤销')

      fireEvent.click(undoButton(container)!)
      expect(ids(deck)).toEqual(['a', 'b'])
      expect(actions.setAside).not.toHaveBeenCalled()
      // 退场动画放完后移除
      await waitFor(() => expect(undoRow(container)).toBeNull())
    }
  )

  test('普通作答之后也出现，写着选了什么', () => {
    const { deck, container } = mount('compact')
    act1(() => deck.choose('no', { via: 'click' }))
    expect(undoRow(container)?.textContent).toContain('已选「no」')
  })

  test('窗口结束、作答交给出口后消失', async () => {
    const { deck, clock, actions, container } = mount('compact')
    act1(() => deck.setAside({ via: 'click' }))
    expect(undoRow(container)).not.toBeNull()

    await endWindow(clock)
    expect(actions.setAside).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(undoRow(container)).toBeNull())
  })

  test('撤销入口出现时不抢焦点', () => {
    const { deck, root, container } = mount('compact')
    root.focus()
    act1(() => deck.setAside({ via: 'key' }))
    expect(undoRow(container)).not.toBeNull()
    expect(document.activeElement).toBe(root)
  })

  test('点了撤销以后焦点回到牌堆，键盘接着能用', () => {
    const { deck, root, container } = mount('compact')
    act1(() => deck.setAside({ via: 'click' }))
    const btn = undoButton(container)!
    btn.focus()
    fireEvent.click(btn)
    expect(document.activeElement).toBe(root)
    expect(ids(deck)).toEqual(['a', 'b'])
  })
})

describe('完整密度不变', () => {
  test('撤销提示仍在顶部通知里，不另加撤销入口', () => {
    const { deck, container } = mount('full')
    act1(() => deck.setAside({ via: 'click' }))
    expect(undoRow(container)).toBeNull()
    expect(container.querySelector('[data-deck-notice="set-aside"]')).not.toBeNull()
  })
})

describe('紧凑牌堆撤销入口的边界', () => {
  test('不可作答的卡本地放一边：有撤销入口，点了卡片回到最前，不调用出口', async () => {
    const { deck, actions, container } = mount('compact', true, [
      card('a', { answerable: 'no' }),
      card('b')
    ])
    act1(() => deck.setAside({ via: 'click' }))
    expect(ids(deck)).toEqual(['b'])
    expect(undoRow(container)?.textContent).toContain('已放一边')

    fireEvent.click(undoButton(container)!)
    expect(ids(deck)).toEqual(['a', 'b'])
    expect(actions.setAside).not.toHaveBeenCalled()
    await waitFor(() => expect(undoRow(container)).toBeNull())
  })

  test('窗口结束、出口还没返回（提交中）时已经撤不回，入口消失', async () => {
    const actions = makeActions(['undo'])
    const exit = deferred<{ status: 'ok' }>()
    actions.setAside.mockImplementation(() => exit.promise)
    const { deck, clock, container } = mount('compact', true, undefined, actions)
    act1(() => deck.setAside({ via: 'click' }))
    expect(undoRow(container)).not.toBeNull()

    act1(() => clock.advance(WINDOW_MS))
    expect(actions.setAside).toHaveBeenCalledTimes(1)
    expect(deck.getState().pending[0]?.phase).toBe('committing')
    // 通知此刻还是「放一边」，入口只看它就会留着
    expect(deck.getState().notice?.code).toBe('set-aside')
    await waitFor(() => expect(undoRow(container)).toBeNull())
    exit.resolve({ status: 'ok' })
    await act(async () => {
      await flush()
    })
  })

  test('最近一次是对外动作（有自己的撤销条）时，不再多出一条普通撤销入口', async () => {
    const actions = makeActions(['undo'])
    const { deck, clock, container } = mount(
      'compact',
      true,
      [sendCard('s'), card('b', { answerable: 'no' }), card('c')],
      actions
    )
    act1(() => deck.primary({ via: 'key' }))
    act1(() => clock.advance(DECK_TIMING_DEFAULTS.armSettleMs))
    act1(() => deck.confirm({ via: 'key' }))
    await act(async () => {
      await flush()
    })
    expect(deck.getState().pending.some((p) => p.outbound && p.phase === 'window')).toBe(true)

    // 放一边后点名取回：那次放一边从撤销栈里去掉，最近一次又是对外动作，「放一边」的通知还在
    act1(() => deck.setAside({ via: 'click' }))
    act1(() => deck.promote('b', card('b', { answerable: 'no' })))
    expect(deck.getState().notice?.code).toBe('set-aside')
    expect(deck.getState().history.at(-1)?.pendingId).toBeDefined()

    await waitFor(() => expect(undoRow(container)).toBeNull())
    expect(container.querySelector('[data-pending]')).not.toBeNull()
  })
})
