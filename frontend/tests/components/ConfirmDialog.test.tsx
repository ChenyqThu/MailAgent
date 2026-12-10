// @vitest-environment happy-dom
//
// 保留下来的确认框：标题写对象、按钮写动作、默认焦点在安全的动作上。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import i18n from '@shared/i18n'
import { ConfirmDialog } from '@shared/components/ui/ConfirmDialog'

await i18n.changeLanguage('zh-CN')

afterEach(() => {
  cleanup()
})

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

  test('busy 时两个按钮都禁用，Esc 也关不掉', () => {
    const { onOpenChange } = renderDialog({ busy: true })
    expect(screen.getByRole('button', { name: '取消' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: '删除标签「客户」' }).hasAttribute('disabled')).toBe(
      true
    )
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
    expect(onOpenChange).not.toHaveBeenCalled()
  })
})
