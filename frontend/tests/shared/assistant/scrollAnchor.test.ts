// @vitest-environment happy-dom
//
// 加载更早消息会重建滚动视口。这里用一份假的布局钉住「回到刚才在读的那条」的换算：
// 每条消息高 100，视口高 300，顶部在屏幕 y=50 处。

import { createElement, useRef } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import {
  createScrollKeeper,
  useScrollKeeper,
  type ScrollKeeper
} from '@shared/assistant/scrollAnchor'

afterEach(cleanup)

function viewportOf(ids: string[], scrollTop: number): HTMLElement {
  const viewport = document.createElement('div')
  const view = { top: 50, bottom: 350 } as DOMRect
  viewport.getBoundingClientRect = () => view
  Object.defineProperty(viewport, 'scrollHeight', { value: ids.length * 100 })
  viewport.scrollTop = scrollTop
  viewport.scrollTo = ((options: ScrollToOptions) => {
    viewport.scrollTop = options.top ?? 0
  }) as typeof viewport.scrollTo
  ids.forEach((id, index) => {
    const row = document.createElement('div')
    row.dataset.messageId = id
    row.getBoundingClientRect = () => {
      const top = 50 + index * 100 - viewport.scrollTop
      return { top, bottom: top + 100 } as DOMRect
    }
    viewport.append(row)
  })
  return viewport
}

describe('createScrollKeeper', () => {
  test('前面插进更早的消息后，刚才在读的那条停在原来的位置', () => {
    const keeper = createScrollKeeper()
    keeper.arm()
    expect(keeper.pending()).toBe(true)
    keeper.capture(viewportOf(['c', 'd', 'e', 'f', 'g'], 130))

    const next = viewportOf(['a', 'b', 'c', 'd', 'e', 'f', 'g'], 0)
    keeper.restore(next)
    expect(next.scrollTop).toBe(330)
    keeper.disarm()
    expect(keeper.pending()).toBe(false)
  })

  test('消息 id 全变了 → 按离底部的距离恢复', () => {
    const keeper = createScrollKeeper()
    keeper.arm()
    keeper.capture(viewportOf(['live1', 'live2', 'live3', 'live4', 'live5'], 130))
    const next = viewportOf(['1', '2', '3', '4', '5', '6', '7'], 0)
    keeper.restore(next)
    expect(next.scrollTop).toBe(330)
  })

  test('没有 arm 的重挂不记位置，也不恢复', () => {
    const keeper = createScrollKeeper()
    keeper.capture(viewportOf(['a', 'b', 'c', 'd'], 80))
    expect(keeper.pending()).toBe(false)
    const next = viewportOf(['a', 'b', 'c', 'd'], 0)
    keeper.restore(next)
    expect(next.scrollTop).toBe(0)
  })
})

describe('useScrollKeeper', () => {
  function Viewport({ keeper }: { keeper: ScrollKeeper }): React.ReactElement {
    const ref = useRef<HTMLDivElement>(null)
    const restoring = useScrollKeeper(ref, keeper)
    return createElement('div', { ref, 'data-restoring': String(restoring) })
  }

  test('换 key 重挂：卸载时趁 DOM 还在记下位置，新视口挂载时恢复', () => {
    const keeper = createScrollKeeper()
    const captured: boolean[] = []
    vi.spyOn(keeper, 'restore')
    const capture = keeper.capture
    keeper.capture = (viewport) => {
      captured.push(viewport.isConnected)
      capture(viewport)
    }
    const view = render(createElement(Viewport, { key: 'a', keeper }))
    expect(view.container.querySelector('[data-restoring="false"]')).toBeTruthy()
    expect(keeper.restore).not.toHaveBeenCalled()

    keeper.arm()
    view.rerender(createElement(Viewport, { key: 'b', keeper }))
    expect(captured).toEqual([true])
    expect(keeper.restore).toHaveBeenCalledTimes(1)
    expect(view.container.querySelector('[data-restoring="true"]')).toBeTruthy()
  })
})
