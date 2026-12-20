// @vitest-environment happy-dom
//
// 紧凑牌面的选项行：键提示出现或消失时重新量宽度，放不下的选项收进「更多」，
// 数字键对收进「更多」的选项照常有效。
// happy-dom 不排版，按钮宽度由下面的假 getBoundingClientRect 给出：带键提示的按钮更宽。

import type { TFunction } from 'i18next'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { SharedMotionContext, defaultMotionEnv } from '../../../src/shared/agent-activity'
import { DecisionCardView } from '../../../src/shared/decisions/DecisionCardView'
import { DecisionDeck } from '../../../src/shared/decisions/DecisionDeck'
import { toDecisionCard } from '../../../src/shared/decisions/toDecisionCard'
import type { DecisionCardModel } from '../../../src/shared/decisions/types'
import { __resetShortcutBus } from '../../../src/shared/hooks/useShortcut'
import i18n from '../../../src/shared/i18n'
import { flush, makeActions, makeDeck } from './deckHarness'
import { startTaskDto } from './fixtures'

const ROW_WIDTH = 300
const BUTTON_WIDTH = 60
// 四个带键提示的按钮放不下（4 × 70 + 3 × 6 = 298 > 296），三个加「更多」放得下
const BUTTON_WITH_KEY_WIDTH = 70
const MORE_WIDTH = 50

let t: TFunction
let card: DecisionCardModel

function rect(width: number): DOMRect {
  return { width, height: 28, top: 0, left: 0, right: width, bottom: 28, x: 0, y: 0, toJSON() {} }
}

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
  t = i18n.t.bind(i18n) as TFunction
  // 事项页上的建议卡：我来做、交给助手、不需要、稍后，四个选项
  card = toDecisionCard(startTaskDto, t, { surface: 'matter' })
})

beforeEach(() => {
  __resetShortcutBus()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    if (this.hasAttribute('data-option-row')) return rect(ROW_WIDTH)
    if (this.parentElement?.hasAttribute('data-option-row')) {
      if (this.hasAttribute('data-more')) return rect(MORE_WIDTH)
      return rect(this.querySelector('kbd') ? BUTTON_WITH_KEY_WIDTH : BUTTON_WIDTH)
    }
    return rect(0)
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  __resetShortcutBus()
})

function row(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>('[data-option-row]')!
}

function visibleOptions(container: HTMLElement): string[] {
  return [...row(container).querySelectorAll(':scope > [data-option]')].map(
    (el) => el.getAttribute('data-option')!
  )
}

function hasMore(container: HTMLElement): boolean {
  return row(container).querySelector(':scope > [data-more]') !== null
}

function view(showKeys: boolean): React.JSX.Element {
  return (
    <SharedMotionContext.Provider value={defaultMotionEnv(true)}>
      <DecisionCardView
        card={card}
        actions={makeActions()}
        density="compact"
        interactive
        showKeys={showKeys}
        now={Date.now()}
      />
    </SharedMotionContext.Provider>
  )
}

describe('紧凑选项行随键提示重新量', () => {
  test('没有键提示时四个都放得下；出现键提示后放不下的那个收进「更多」', () => {
    const { container, rerender } = render(view(false))
    expect(visibleOptions(container)).toEqual(['start-me', 'start-agent', 'decline', 'later'])
    expect(hasMore(container)).toBe(false)

    rerender(view(true))
    expect(visibleOptions(container)).toEqual(['start-me', 'start-agent', 'decline'])
    expect(hasMore(container)).toBe(true)

    fireEvent.click(row(container).querySelector('[data-more] button')!)
    const menu = container.querySelector('[role="menu"]')!
    expect(menu.querySelector('[data-option="later"]')?.textContent).toContain('稍后')
    // 菜单里也标出数字键
    expect(menu.querySelector('[data-option="later"] kbd')?.textContent).toBe('4')
  })

  test('键提示消失后重新放出来', () => {
    const { container, rerender } = render(view(true))
    expect(visibleOptions(container)).toEqual(['start-me', 'start-agent', 'decline'])

    rerender(view(false))
    expect(visibleOptions(container)).toEqual(['start-me', 'start-agent', 'decline', 'later'])
    expect(hasMore(container)).toBe(false)
  })
})

describe('收进「更多」的选项', () => {
  test('数字键照常有效', async () => {
    const actions = makeActions()
    const { deck } = makeDeck([card], actions)
    const { container } = render(
      <SharedMotionContext.Provider value={defaultMotionEnv(true)}>
        <DecisionDeck store={deck} density="compact" />
      </SharedMotionContext.Provider>
    )
    expect(visibleOptions(container)).not.toContain('later')

    const root = container.querySelector<HTMLElement>('[data-deck]')!
    root.focus()
    fireEvent.keyDown(root, { key: '4' })
    await act(async () => {
      await flush()
    })
    expect(actions.setAside).toHaveBeenCalledOnce()
    expect(actions.setAside.mock.calls[0]![0].id).toBe('suggestion:21')
  })
})
