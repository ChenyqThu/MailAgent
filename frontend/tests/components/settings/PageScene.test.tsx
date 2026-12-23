// @vitest-environment happy-dom
// 设置页头的小插图：每页都有、不参与读屏和焦点、什么时候播、减少动态效果时不动。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'

/** 每次播放的「播完」由用例决定；图标自己的动画不算。 */
const plays = vi.hoisted(() => [] as (() => void)[])
vi.mock('motion/react', async (importOriginal) => {
  const motion = await importOriginal<typeof import('motion/react')>()
  return {
    ...motion,
    useAnimationControls: () => {
      const controls = motion.useAnimationControls()
      const start = controls.start
      controls.start = (name, ...rest) =>
        name === 'play' ? new Promise((done) => plays.push(() => done(null))) : start(name, ...rest)
      return controls
    }
  }
})

import { PageScene } from '@shared/components/settings/PageScene'
import { PageHeader } from '@shared/components/settings/parts/PageHeader'
import i18n from '@shared/i18n'
import { DUR } from '@shared/lib/motion-tokens'
import { ALL_SETTINGS_PAGES } from '@shared/lib/settingsPages'

await i18n.changeLanguage('zh-CN')

const FADED_IN = DUR.base * 1000
const LONG_ENOUGH = 5000

beforeEach(() => {
  plays.length = 0
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function allowMotion(): void {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    addEventListener: () => {},
    removeEventListener: () => {}
  }))
}

const header = (container: HTMLElement): Element => container.firstElementChild as Element

test.each(ALL_SETTINGS_PAGES)('%s 有插图，不参与读屏和焦点', (page) => {
  const { container } = render(<PageScene id={page} />)
  const scene = container.querySelector(`[data-scene="${page}"]`)
  expect(scene?.getAttribute('aria-hidden')).toBe('true')
  expect(scene?.childElementCount).toBeGreaterThan(0)
  expect(scene?.querySelector('a, button, input, [tabindex]')).toBeNull()
})

describe('播放', () => {
  test('整页淡入以后播一次；指针移入页头再播，正在播时不重来', async () => {
    allowMotion()
    const { container } = render(<PageHeader page="ai/rules" />)
    act(() => void vi.advanceTimersByTime(FADED_IN - 1))
    expect(plays).toHaveLength(0)
    act(() => void vi.advanceTimersByTime(1))
    expect(plays).toHaveLength(1)

    fireEvent.pointerEnter(header(container))
    expect(plays).toHaveLength(1)

    await act(async () => plays[0]())
    fireEvent.pointerEnter(header(container))
    expect(plays).toHaveLength(2)
  })

  test('减少动态效果时一直是静止画面', () => {
    for (const page of ALL_SETTINGS_PAGES) {
      const { container, unmount } = render(<PageHeader page={page} />)
      act(() => void vi.advanceTimersByTime(LONG_ENOUGH))
      fireEvent.pointerEnter(header(container))
      act(() => void vi.advanceTimersByTime(LONG_ENOUGH))
      expect(plays).toHaveLength(0)
      expect(container.querySelector('[data-scene] span[style*="transform"]')).toBeNull()
      unmount()
    }
  })
})
