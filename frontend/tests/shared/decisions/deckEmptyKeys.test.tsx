// @vitest-environment happy-dom
//
// 空牌堆不拦页面的键：队列里没有卡时，J、K、数字、Enter、E、S 让给先注册的处理函数
// （「今天」页自己的列表键）；Z 和 Esc 仍归牌堆，空牌堆上也能撤回刚才的放一边。

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { SharedMotionContext, defaultMotionEnv } from '../../../src/shared/agent-activity'
import { DecisionDeck } from '../../../src/shared/decisions/DecisionDeck'
import type { DecisionCardModel, DecisionDeckStore } from '../../../src/shared/decisions/types'
import { __resetShortcutBus, useShortcut } from '../../../src/shared/hooks/useShortcut'
import i18n from '../../../src/shared/i18n'
import { card, makeActions, makeDeck } from './deckHarness'

await i18n.changeLanguage('zh-CN')

const PAGE_KEYS = ['j', 'k', '2', 'Enter', 'e', 's'] as const

function PageKeys({ onKey }: { onKey: (key: string) => void }): null {
  // 页面自己的键：比牌堆先注册，总线先问牌堆
  for (const key of PAGE_KEYS) {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- 键表是常量，调用顺序固定
    useShortcut(key === 'Enter' ? 'enter' : key, () => {
      onKey(key)
      return true
    })
  }
  return null
}

function mount(cards: readonly DecisionCardModel[], omit: Parameters<typeof makeActions>[0] = []) {
  const { deck } = makeDeck(cards, makeActions(omit))
  const onKey = vi.fn<(key: string) => void>()
  render(
    <SharedMotionContext.Provider value={defaultMotionEnv(true)}>
      <PageKeys onKey={onKey} />
      <DecisionDeck store={deck} />
    </SharedMotionContext.Provider>
  )
  return { deck, onKey }
}

function pressOnBody(key: string): KeyboardEvent {
  const evt = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  act(() => {
    document.body.dispatchEvent(evt)
  })
  return evt
}

function ids(deck: DecisionDeckStore): string[] {
  return deck.getState().queue.map((e) => e.card.id)
}

beforeEach(() => __resetShortcutBus())
afterEach(() => {
  cleanup()
  __resetShortcutBus()
})

describe('空牌堆', () => {
  test.each(PAGE_KEYS)('按 %s：先注册的页面处理函数收到，事件没有被 preventDefault', (key) => {
    const { onKey } = mount([])
    const evt = pressOnBody(key)
    expect(onKey).toHaveBeenCalledExactlyOnceWith(key)
    expect(evt.defaultPrevented).toBe(false)
  })

  test('放一边之后牌堆空了：J 让给页面；Z 仍由牌堆撤销', () => {
    const { deck, onKey } = mount([card('a')], ['setAside'])
    act(() => deck.setAside())
    expect(ids(deck)).toEqual([])

    pressOnBody('j')
    expect(onKey).toHaveBeenCalledExactlyOnceWith('j')

    const z = pressOnBody('z')
    expect(z.defaultPrevented).toBe(true)
    expect(ids(deck)).toEqual(['a'])
  })
})

describe('有卡时和原来一样', () => {
  test('按 J 由牌堆处理，页面处理函数收不到', () => {
    const { deck, onKey } = mount([card('a'), card('b')])
    const evt = pressOnBody('j')
    expect(ids(deck)).toEqual(['b', 'a'])
    expect(evt.defaultPrevented).toBe(true)
    expect(onKey).not.toHaveBeenCalled()
  })

  test('超出选项个数的数字键仍由牌堆吃掉', () => {
    const { deck, onKey } = mount([card('a')])
    const evt = pressOnBody('9')
    expect(evt.defaultPrevented).toBe(true)
    expect(ids(deck)).toEqual(['a'])
    expect(onKey).not.toHaveBeenCalled()
  })
})
