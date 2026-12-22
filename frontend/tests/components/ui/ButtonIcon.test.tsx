// @vitest-environment happy-dom
//
// Button 里的动态图标：指针移入或键盘聚焦整个按钮时播，离开后停；写死 active={false} 的不动。

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

const start = vi.hoisted(() => vi.fn())
vi.mock('motion/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('motion/react')>()),
  useReducedMotion: () => false,
  useAnimationControls: () => ({
    start,
    set: vi.fn(),
    stop: vi.fn(),
    subscribe: () => () => {},
    mount: () => () => {}
  })
}))

import { ArrowLeftIcon, DownloadIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'

const played = (): number => start.mock.calls.filter(([name]) => name === 'animate').length

beforeEach(() => start.mockClear())
afterEach(cleanup)

test('指针移入和键盘聚焦各播一次，调用方自己的处理照常执行', () => {
  const onPointerEnter = vi.fn()
  render(
    <Button onPointerEnter={onPointerEnter}>
      <DownloadIcon />
      下载
    </Button>
  )
  const button = screen.getByRole('button', { name: '下载' })
  expect(played()).toBe(0)
  fireEvent.pointerEnter(button)
  expect(played()).toBe(1)
  expect(onPointerEnter).toHaveBeenCalledTimes(1)
  fireEvent.pointerLeave(button)
  expect(start.mock.lastCall?.[0]).toBe('normal')
  fireEvent.focus(button)
  expect(played()).toBe(2)
})

test('active={false} 的图标不跟着动', () => {
  render(
    <Button aria-label="返回">
      <ArrowLeftIcon active={false} />
    </Button>
  )
  fireEvent.pointerEnter(screen.getByRole('button', { name: '返回' }))
  expect(played()).toBe(0)
})
