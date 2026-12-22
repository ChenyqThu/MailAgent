// @vitest-environment happy-dom
//
// 主体和 × 是两个独立的按钮，名称和点击互不影响。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { Chip } from '@shared/components/ui/Chip'

afterEach(cleanup)

describe('Chip', () => {
  test('点主体和点移除各走各的', () => {
    const onClick = vi.fn()
    const onRemove = vi.fn()
    render(
      <Chip onClick={onClick} onRemove={onRemove} removeLabel="移除条件：未读">
        未读
      </Chip>
    )
    fireEvent.click(screen.getByRole('button', { name: '移除条件：未读' }))
    expect(onRemove).toHaveBeenCalledTimes(1)
    expect(onClick).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '未读' }))
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  test('只能移除时，文字本身不是按钮', () => {
    render(
      <Chip onRemove={() => {}} removeLabel="移除条件：未读">
        未读
      </Chip>
    )
    expect(screen.getAllByRole('button')).toHaveLength(1)
  })

  test('两个都不给时只展示，没有按钮', () => {
    render(<Chip>me@example.com</Chip>)
    expect(screen.getByText('me@example.com')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  test('是开关时报按下状态，不是开关就不报', () => {
    const { rerender } = render(
      <Chip pressed onClick={() => {}}>
        有附件
      </Chip>
    )
    expect(screen.getByRole('button').getAttribute('aria-pressed')).toBe('true')
    rerender(<Chip onClick={() => {}}>有附件</Chip>)
    expect(screen.getByRole('button').hasAttribute('aria-pressed')).toBe(false)
  })

  test('置灰时两个按钮都点不动', () => {
    const onClick = vi.fn()
    const onRemove = vi.fn()
    render(
      <Chip disabled onClick={onClick} onRemove={onRemove} removeLabel="移除条件：未读">
        未读
      </Chip>
    )
    for (const button of screen.getAllByRole('button')) fireEvent.click(button)
    expect(onClick).not.toHaveBeenCalled()
    expect(onRemove).not.toHaveBeenCalled()
  })
})
