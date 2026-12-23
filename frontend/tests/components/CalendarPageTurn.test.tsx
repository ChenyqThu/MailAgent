// @vitest-environment happy-dom
//
// 翻页动效：按钮翻页时内容朝翻页方向移进来；键盘翻页、减少动效时不动；数据没到先不动，到了再动。

import { useRef } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'

const { from, motion } = vi.hoisted(() => ({ from: vi.fn(), motion: { reduce: false } }))

vi.mock('@shared/lib/gsap', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    DUR: { fast: 0.12 },
    gsap: { from },
    useGSAP: (run: () => void, { dependencies }: { dependencies: unknown[] }) =>
      useLayoutEffect(run, dependencies)
  }
})
vi.mock('@shared/hooks/useReducedMotion', () => ({ useReducedMotion: () => motion.reduce }))

import { usePageTurn } from '../../src/shared/components/calendar/hooks/usePageTurn'

function Page({ start, ready = true }: { start: number; ready?: boolean }): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  usePageTurn(ref, '.content', start, ready)
  return (
    <div ref={ref}>
      <div className="content" />
    </div>
  )
}

const shifts = (): number[] => from.mock.calls.map(([, vars]) => (vars as { x: number }).x)

beforeEach(() => {
  from.mockReset()
  motion.reduce = false
})
afterEach(cleanup)

test('往后翻从右边进来，往前翻从左边进来；第一次出现和原地刷新不动', () => {
  const { rerender } = render(<Page start={10} />)
  rerender(<Page start={10} />)
  expect(shifts()).toEqual([])
  fireEvent.pointerDown(window)
  rerender(<Page start={20} />)
  rerender(<Page start={10} />)
  expect(shifts()).toEqual([12, -12])
})

test('数据还没到时画的是上一页，等到了再动，只动一次', () => {
  const { rerender } = render(<Page start={10} />)
  rerender(<Page start={20} ready={false} />)
  expect(shifts()).toEqual([])
  rerender(<Page start={20} />)
  expect(shifts()).toEqual([12])
})

test('键盘翻页不动，之后用鼠标翻照常', () => {
  const { rerender } = render(<Page start={10} />)
  fireEvent.keyDown(window, { key: 'ArrowRight' })
  rerender(<Page start={20} />)
  expect(shifts()).toEqual([])
  fireEvent.pointerDown(window)
  rerender(<Page start={30} />)
  expect(shifts()).toEqual([12])
})

test('减少动效时不动', () => {
  motion.reduce = true
  const { rerender } = render(<Page start={10} />)
  fireEvent.pointerDown(window)
  rerender(<Page start={20} />)
  expect(shifts()).toEqual([])
})
