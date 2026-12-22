// @vitest-environment happy-dom
//
// 补位后的误点保护：一张卡被撤下、后面的卡补到前牌之后的一小段时间里（DECK_TIMING_DEFAULTS.frontGuardMs），
// 新前牌上的作答按钮不接受指针点击；键盘（detail 为 0 的点击、牌堆按键）照常立即生效。
// 牌堆第一次发牌时的前牌不受影响。时间由 Date.now 的桩控制。

import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { SharedMotionContext, defaultMotionEnv } from '../../../src/shared/agent-activity'
import { DecisionDeck } from '../../../src/shared/decisions/DecisionDeck'
import type { DeckDensity, DecisionDeckProps } from '../../../src/shared/decisions/types'
import { __resetShortcutBus } from '../../../src/shared/hooks/useShortcut'
import i18n from '../../../src/shared/i18n'
import { DECK_TIMING_DEFAULTS } from '../../../src/shared/lib/motion-tokens'
import type { DecisionCardModel, DeckTiming } from '../../../src/shared/decisions/types'
import { card, ids, makeActions, makeDeck } from './deckHarness'

const GUARD_MS = DECK_TIMING_DEFAULTS.frontGuardMs
let now = 0

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

beforeEach(() => {
  __resetShortcutBus()
  now = 1_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  __resetShortcutBus()
})

function mount(
  density: DeckDensity = 'full',
  reduced = true,
  cards: readonly DecisionCardModel[] = [card('a'), card('b'), card('c')],
  timing: Partial<DeckTiming> = {},
  onOpenLink?: DecisionDeckProps['onOpenLink']
) {
  const actions = makeActions()
  const { deck } = makeDeck(cards, actions, timing)
  const { container } = render(
    <SharedMotionContext.Provider value={defaultMotionEnv(reduced)}>
      <DecisionDeck store={deck} density={density} onOpenLink={onOpenLink} />
    </SharedMotionContext.Provider>
  )
  const root = container.querySelector<HTMLElement>('[data-deck]')!
  return { deck, actions, container, root }
}

const frontButton = (container: HTMLElement, id: string): HTMLButtonElement =>
  container.querySelector<HTMLButtonElement>(`[data-slot="0"] button[data-option="${id}"]`)!

/** 鼠标点击：detail 为 1 */
const mouseClick = (el: Element): void => {
  fireEvent.click(el, { detail: 1 })
}

describe('补位后的误点保护', () => {
  test.each([true, false])('第一次发牌的前牌：鼠标立即能点（减少动效 %s）', (reduced) => {
    const { deck, container } = mount('full', reduced)
    mouseClick(frontButton(container, 'yes'))
    expect(ids(deck)).toEqual(['b', 'c'])
  })

  test.each([true, false])(
    '补上来的前牌：保护期内鼠标点作答按钮无效，过后有效（减少动效 %s）',
    (reduced) => {
      const { deck, container } = mount('full', reduced)
      mouseClick(frontButton(container, 'yes'))
      expect(ids(deck)).toEqual(['b', 'c'])

      // 双击的第二下、或者正要点的那一下落到了补上来的卡上
      mouseClick(frontButton(container, 'yes'))
      mouseClick(frontButton(container, 'later'))
      expect(ids(deck)).toEqual(['b', 'c'])

      now += GUARD_MS - 1
      mouseClick(frontButton(container, 'no'))
      expect(ids(deck)).toEqual(['b', 'c'])

      now += 1
      mouseClick(frontButton(container, 'no'))
      expect(ids(deck)).toEqual(['c'])
    }
  )

  test('保护期内键盘照常立即生效：按钮上的回车（detail 为 0）和牌堆按键', () => {
    const { deck, container, root } = mount()
    mouseClick(frontButton(container, 'yes'))
    expect(ids(deck)).toEqual(['b', 'c'])

    fireEvent.click(frontButton(container, 'yes'), { detail: 0 })
    expect(ids(deck)).toEqual(['c'])

    root.focus()
    fireEvent.keyDown(root, { key: 's' })
    expect(ids(deck)).toEqual([])
  })

  test('撤下（来源不再列出）后补上来的前牌同样受保护', () => {
    const { deck, container } = mount()
    act(() => deck.sync([card('b'), card('c')]))
    expect(ids(deck)).toEqual(['b', 'c'])
    mouseClick(frontButton(container, 'yes'))
    expect(ids(deck)).toEqual(['b', 'c'])
    now += GUARD_MS
    mouseClick(frontButton(container, 'yes'))
    expect(ids(deck)).toEqual(['c'])
  })

  test('紧凑密度同样受保护', () => {
    const { deck, container } = mount('compact')
    mouseClick(frontButton(container, 'later'))
    expect(ids(deck)).toEqual(['b', 'c'])
    mouseClick(frontButton(container, 'later'))
    expect(ids(deck)).toEqual(['b', 'c'])
    now += GUARD_MS
    mouseClick(frontButton(container, 'later'))
    expect(ids(deck)).toEqual(['c'])
  })
})

describe('补位保护的边界', () => {
  test('保护期内点卡上不是作答的地方（来源链接）照常生效', () => {
    const link = { label: '原始邮件', href: 'mail://m-1', source: 'mail' as const }
    const onOpenLink = vi.fn()
    const { deck, container } = mount(
      'full',
      true,
      [card('a'), card('b', { links: [link] }), card('c')],
      {},
      onOpenLink
    )
    mouseClick(frontButton(container, 'yes'))
    expect(ids(deck)).toEqual(['b', 'c'])

    mouseClick(container.querySelector('[data-slot="0"] [data-source-link]')!)
    expect(onOpenLink).toHaveBeenCalledTimes(1)
    expect(onOpenLink.mock.calls[0]![1]).toEqual(link)
  })

  test('撤销回来的牌也有保护期', () => {
    const { deck, container } = mount('full', true, undefined, { answerDelayMs: 5000 })
    mouseClick(frontButton(container, 'yes'))
    expect(ids(deck)).toEqual(['b', 'c'])
    now += GUARD_MS
    act(() => deck.undo({ via: 'key' }))
    expect(ids(deck)).toEqual(['a', 'b', 'c'])

    mouseClick(frontButton(container, 'yes'))
    expect(ids(deck)).toEqual(['a', 'b', 'c'])
    now += GUARD_MS
    mouseClick(frontButton(container, 'yes'))
    expect(ids(deck)).toEqual(['b', 'c'])
  })

  test('K 调到最前的牌（原来不在可见的几张里）也有保护期', () => {
    const { deck, container } = mount(
      'full',
      true,
      ['a', 'b', 'c', 'd', 'e'].map((id) => card(id))
    )
    act(() => deck.prev({ via: 'key' }))
    expect(ids(deck)[0]).toBe('e')

    mouseClick(frontButton(container, 'yes'))
    expect(ids(deck)[0]).toBe('e')
    now += GUARD_MS
    mouseClick(frontButton(container, 'yes'))
    expect(ids(deck)).not.toContain('e')
  })
})
