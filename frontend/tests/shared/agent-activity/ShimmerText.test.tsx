// @vitest-environment happy-dom
//
// ShimmerText 的可选 periodMs：不传时渲染结果和以前相同；传了时两个动画层带内联时长。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

import { ShimmerText } from '@shared/components/ShimmerText'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function allowMotion(): void {
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
        onchange: null
      }) as unknown as MediaQueryList
  )
}

describe('ShimmerText periodMs', () => {
  test('不传时渲染结果和加参数之前完全一样，两个层都没有 style', () => {
    allowMotion()
    const { container } = render(<ShimmerText text="正在读邮件" />)
    expect(container.innerHTML).toBe(
      '<span class="shimmer-text">' +
        '<span class="shimmer-text-base">正在读邮件</span>' +
        '<span class="shimmer-text-win" aria-hidden="true">' +
        '<span class="shimmer-text-hi">正在读邮件</span>' +
        '</span></span>'
    )
  })

  test('传了时 win 和 hi 两个层都带内联的动画时长', () => {
    allowMotion()
    const { container } = render(<ShimmerText text="正在读邮件" periodMs={1600} />)
    const win = container.querySelector<HTMLElement>('.shimmer-text-win')!
    const hi = container.querySelector<HTMLElement>('.shimmer-text-hi')!
    expect(win.style.animationDuration).toBe('1600ms')
    expect(hi.style.animationDuration).toBe('1600ms')
  })

  test('周期变化时内联时长跟着变', () => {
    allowMotion()
    const { container, rerender } = render(<ShimmerText text="x" periodMs={1600} />)
    rerender(<ShimmerText text="x" periodMs={3200} />)
    expect(container.querySelector<HTMLElement>('.shimmer-text-win')!.style.animationDuration).toBe(
      '3200ms'
    )
  })

  test('相位同步用同一个周期：扫光动画的 currentTime 对 periodMs 取模', () => {
    allowMotion()
    vi.spyOn(performance, 'now').mockReturnValue(5000)
    const anim = { currentTime: 0, play: vi.fn(), pause: vi.fn() }
    const proto = HTMLElement.prototype as unknown as { getAnimations?: () => unknown[] }
    const original = proto.getAnimations
    proto.getAnimations = () => [anim]
    try {
      render(<ShimmerText text="x" periodMs={1600} />)
      expect(anim.currentTime).toBe(5000 % 1600)
    } finally {
      proto.getAnimations = original
    }
  })

  test('减少动效时仍是静态文字，不带动画层', () => {
    const { container } = render(<ShimmerText text="x" periodMs={1600} />)
    expect(container.innerHTML).toBe('<span class="shimmer-text-static">x</span>')
  })
})
