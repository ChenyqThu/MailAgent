// @vitest-environment happy-dom
//
// Button 的进行中状态：转圈、读屏报「忙」、再点无效；不设原生 disabled，悬停提示照常能出。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Trash2 } from 'lucide-react'

import { Button } from '@shared/components/ui/button'

afterEach(() => {
  cleanup()
})

const spinnerIn = (el: HTMLElement): Element | null => el.querySelector('svg.animate-spin')

describe('Button pending', () => {
  test('没有 pending 时和原来一样：能点、没有转圈、没有 aria 标记', () => {
    const onClick = vi.fn()
    render(<Button onClick={onClick}>保存</Button>)
    const button = screen.getByRole('button', { name: '保存' })
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(spinnerIn(button)).toBeNull()
    expect(button.hasAttribute('aria-busy')).toBe(false)
    expect(button.hasAttribute('aria-disabled')).toBe(false)
  })

  test('pending：aria-busy 加 aria-disabled，不设原生 disabled，点击被拦下', () => {
    const onClick = vi.fn()
    const onRowClick = vi.fn()
    render(
      <div onClick={onRowClick}>
        <Button pending onClick={onClick}>
          保存
        </Button>
      </div>
    )
    const button = screen.getByRole('button', { name: '保存' })
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.hasAttribute('disabled')).toBe(false)
    expect(spinnerIn(button)).not.toBeNull()
    fireEvent.click(button)
    expect(onClick).not.toHaveBeenCalled()
    expect(onRowClick).not.toHaveBeenCalled()
  })

  test('pending 的提交按钮不会把表单再提交一次', () => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault())
    render(
      <form onSubmit={onSubmit}>
        <Button type="submit" pending>
          发送
        </Button>
      </form>
    )
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    expect(onSubmit).not.toHaveBeenCalled()
  })

  test('开头的图标换成转圈，文字不变', () => {
    render(
      <Button pending>
        <Trash2 data-testid="icon" />
        删除
      </Button>
    )
    const button = screen.getByRole('button', { name: '删除' })
    expect(screen.queryByTestId('icon')).toBeNull()
    expect(button.querySelectorAll('svg')).toHaveLength(1)
    expect(spinnerIn(button)).not.toBeNull()
  })

  test('没有图标也没有 pendingLabel：转圈叠在原文字上，原文字留着占位，按钮不变宽', () => {
    render(<Button pending>永久删除</Button>)
    const button = screen.getByRole('button', { name: '永久删除' })
    const spinner = spinnerIn(button)
    const label = [...button.querySelectorAll('span')].find(
      (el) => el.textContent === '永久删除' && el.children.length === 0
    )
    // 转圈和文字在同一格里叠放，不是并排：并排会让按钮宽出一个图标，旁边的按钮跟着挪。
    expect(spinner?.parentElement?.className).toContain('col-start-1 row-start-1')
    expect(label?.className).toContain('col-start-1 row-start-1')
    expect(label?.className).toContain('opacity-0')
    expect(label?.contains(spinner ?? null)).toBe(false)
  })

  test('只有图标的按钮：图标换成转圈，aria-label 还在', () => {
    render(
      <Button pending size="icon" aria-label="删除">
        <Trash2 />
      </Button>
    )
    const button = screen.getByRole('button', { name: '删除' })
    expect(button.querySelectorAll('svg')).toHaveLength(1)
    expect(spinnerIn(button)).not.toBeNull()
  })

  test('pendingLabel：读出来的是进行中的文字，原文字只用来撑住宽度', () => {
    render(
      <Button pending pendingLabel="正在保存…">
        保存
      </Button>
    )
    const button = screen.getByRole('button', { name: '正在保存…' })
    const held = button.querySelector('[aria-hidden="true"].invisible')
    expect(held?.textContent).toBe('保存')
  })

  test('asChild：只拦点击和标 aria，不改子元素的内容', () => {
    const onClick = vi.fn()
    render(
      <Button asChild pending onClick={onClick}>
        <a href="#x">打开</a>
      </Button>
    )
    const link = screen.getByRole('link', { name: '打开' })
    expect(link.getAttribute('aria-busy')).toBe('true')
    expect(spinnerIn(link)).toBeNull()
    fireEvent.click(link)
    expect(onClick).not.toHaveBeenCalled()
  })
})
