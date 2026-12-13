// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { useInlineEdit } from '@shared/hooks/useInlineEdit'

interface Props {
  value: string
  onCommit: (next: string) => void | Promise<void>
  onCancel?: () => void
}

function Field(props: Props): React.ReactElement {
  const { inputProps } = useInlineEdit(props)
  return <input aria-label="name" {...inputProps} />
}

function setup(props: Partial<Props> = {}): {
  input: HTMLInputElement
  onCommit: ReturnType<typeof vi.fn>
  onCancel: ReturnType<typeof vi.fn>
  rerender: (p: Partial<Props>) => void
} {
  const onCommit = vi.fn()
  const onCancel = vi.fn()
  const all = { value: '原名', onCommit, onCancel, ...props }
  const view = render(<Field {...all} />)
  const input = screen.getByLabelText('name') as HTMLInputElement
  act(() => input.focus())
  return {
    input,
    onCommit,
    onCancel,
    rerender: (p) => view.rerender(<Field {...all} {...p} />)
  }
}

afterEach(() => {
  cleanup()
})

describe('useInlineEdit', () => {
  test('Esc 还原成原值并失焦，不提交', () => {
    const { input, onCommit, onCancel } = setup()
    fireEvent.change(input, { target: { value: '新名字' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('原名')
    expect(document.activeElement).not.toBe(input)
    expect(onCommit).not.toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  test('Enter 提交一次，随后的失焦不再提交', () => {
    const { input, onCommit } = setup()
    fireEvent.change(input, { target: { value: '新名字' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith('新名字')
    expect(document.activeElement).not.toBe(input)
  })

  test('失焦提交', () => {
    const { input, onCommit } = setup()
    fireEvent.change(input, { target: { value: '新名字' } })
    act(() => input.blur())
    expect(onCommit).toHaveBeenCalledWith('新名字')
  })

  test('没改就结束：不提交，按放弃处理', () => {
    const { input, onCommit, onCancel } = setup()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onCommit).not.toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  test('输入法选词时的 Enter 和 Esc 不处理', () => {
    const { input, onCommit, onCancel } = setup()
    fireEvent.change(input, { target: { value: 'nihao' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'Escape', keyCode: 229 })
    expect(onCommit).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    expect(input.value).toBe('nihao')
  })

  test('提交失败时草稿回到原值', async () => {
    const onCommit = vi.fn(() => Promise.reject(new Error('E_CONFLICT')))
    const { input } = setup({ onCommit })
    fireEvent.change(input, { target: { value: '新名字' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await act(async () => {})
    expect(input.value).toBe('原名')
  })

  test('没在编辑时外部改了值，输入框跟着变；编辑中的草稿不被覆盖', () => {
    const { input, rerender } = setup()
    rerender({ value: '别处改的名字' })
    expect(input.value).toBe('别处改的名字')
    fireEvent.change(input, { target: { value: '我正在改' } })
    rerender({ value: '又被别处改了' })
    expect(input.value).toBe('我正在改')
  })
})
