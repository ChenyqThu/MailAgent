// @vitest-environment happy-dom
//
// 日程块这类多行说明：悬停稍等再出、按下（开始拖动）就收起，拖动途中不再挡住落点。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { HoverTip } from '@shared/components/ui/HoverTip'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function renderBlock(onPointerDown = vi.fn()): HTMLElement {
  render(
    <HoverTip asChild multiline hideOnPointerDown text={'周会\n10:00 – 11:00'}>
      <div role="button" tabIndex={0} onPointerDown={onPointerDown}>
        块
      </div>
    </HoverTip>
  )
  return screen.getByRole('button')
}

describe('HoverTip multiline + hideOnPointerDown', () => {
  test('悬停不立刻出，稍等才出；左对齐、放宽', () => {
    const block = renderBlock()
    fireEvent.mouseEnter(block)
    expect(screen.queryByRole('tooltip')).toBeNull()
    act(() => vi.advanceTimersByTime(400))
    const tip = screen.getByRole('tooltip')
    expect(tip.className).toContain('text-left')
    expect(tip.className).toContain('max-w-[240px]')
  })

  test('划过去没停够就离开：不出', () => {
    const block = renderBlock()
    fireEvent.mouseEnter(block)
    act(() => vi.advanceTimersByTime(200))
    fireEvent.mouseLeave(block)
    act(() => vi.advanceTimersByTime(400))
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  test('按下就收起，元素自己的按下照常处理', () => {
    const onPointerDown = vi.fn()
    const block = renderBlock(onPointerDown)
    fireEvent.mouseEnter(block)
    act(() => vi.advanceTimersByTime(400))
    expect(screen.getByRole('tooltip')).toBeTruthy()
    fireEvent.pointerDown(block)
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(onPointerDown).toHaveBeenCalledTimes(1)
  })

  test('按下时块随之获得焦点：拖动途中不因为聚焦再冒出来，移出再移入才恢复', () => {
    const block = renderBlock()
    fireEvent.mouseEnter(block)
    act(() => vi.advanceTimersByTime(400))
    fireEvent.pointerDown(block)
    // 浏览器里按下可聚焦的块会紧跟一次 focus。
    fireEvent.focus(block)
    act(() => vi.advanceTimersByTime(1000))
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.mouseLeave(block)
    fireEvent.mouseEnter(block)
    act(() => vi.advanceTimersByTime(400))
    expect(screen.getByRole('tooltip')).toBeTruthy()
  })

  test('块里的拖动手柄自己拦了冒泡（改时长）：按下照样收起', () => {
    render(
      <HoverTip asChild multiline hideOnPointerDown text={'周会\n10:00 – 11:00'}>
        <div role="button" tabIndex={0}>
          块
          <div data-testid="handle" onPointerDown={(e) => e.stopPropagation()} />
        </div>
      </HoverTip>
    )
    fireEvent.mouseEnter(screen.getByRole('button'))
    act(() => vi.advanceTimersByTime(400))
    fireEvent.pointerDown(screen.getByTestId('handle'))
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})
