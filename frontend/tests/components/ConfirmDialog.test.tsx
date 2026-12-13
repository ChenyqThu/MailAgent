// @vitest-environment happy-dom
//
// 保留下来的确认框：标题写对象、按钮写动作、默认焦点在安全的动作上。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import i18n from '@shared/i18n'
import { ConfirmDialog } from '@shared/components/ui/ConfirmDialog'

await i18n.changeLanguage('zh-CN')

afterEach(() => {
  cleanup()
})

/** Radix 在弹窗挂稳之后再晚一拍才开始监听「点外面」。 */
const radixReady = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)))

/** Radix 把「按下」记下来，等到「点击」才判定点了外面。 */
function clickOutside(): void {
  fireEvent.pointerDown(document.body)
  fireEvent.click(document.body)
}

function renderDialog(over: Partial<React.ComponentProps<typeof ConfirmDialog>> = {}) {
  const onConfirm = vi.fn()
  const onOpenChange = vi.fn()
  render(
    <ConfirmDialog
      open
      onOpenChange={onOpenChange}
      title="删除标签「客户」？"
      description="删除后，「客户」会从 3 个事项上移除，无法撤销。"
      confirmLabel="删除标签「客户」"
      onConfirm={onConfirm}
      {...over}
    />
  )
  return { onConfirm, onOpenChange }
}

describe('ConfirmDialog', () => {
  test('标题、后果和按钮文案原样呈现，取消按钮默认叫「取消」', () => {
    renderDialog()
    const dialog = screen.getByRole('alertdialog', { name: '删除标签「客户」？' })
    expect(dialog.textContent).toContain('会从 3 个事项上移除，无法撤销')
    expect(screen.getByRole('button', { name: '删除标签「客户」' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '取消' })).toBeTruthy()
  })

  test('默认焦点在「取消」上，不在危险动作上', async () => {
    renderDialog()
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '取消' }))
    )
  })

  test('点确认只调用 onConfirm，不自己关；点取消只关闭', () => {
    const { onConfirm, onOpenChange } = renderDialog()
    fireEvent.click(screen.getByRole('button', { name: '删除标签「客户」' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onOpenChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  test('Esc 等同取消', () => {
    const { onConfirm, onOpenChange } = renderDialog()
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  test('busy 时确认按钮转圈、再点无效，「取消」禁用，Esc 和点外面都关不掉', async () => {
    const { onConfirm, onOpenChange } = renderDialog({ busy: true })
    expect(screen.getByRole('button', { name: '取消' }).hasAttribute('disabled')).toBe(true)
    const confirm = screen.getByRole('button', { name: '删除标签「客户」' })
    expect(confirm.getAttribute('aria-busy')).toBe('true')
    expect(confirm.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(confirm)
    expect(onConfirm).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
    await radixReady()
    clickOutside()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  test('不 busy 时点外面等同取消', async () => {
    const { onConfirm, onOpenChange } = renderDialog()
    await radixReady()
    clickOutside()
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onConfirm).not.toHaveBeenCalled()
  })
})
