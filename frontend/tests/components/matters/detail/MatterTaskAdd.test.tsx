// @vitest-environment happy-dom
//
// 任务列表末尾的输入框：回车就加，焦点留着接着写，没存上的字还回来。

import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { MatterTaskAdd } from '@shared/components/matters/detail/MatterTaskAdd'
import { clearMatterEditDraft } from '@shared/components/matters/detail/matterEditDrafts'
import i18n from '@shared/i18n'

await i18n.changeLanguage('zh-CN')

const onAdd = vi.fn()
const input = (): HTMLInputElement => screen.getByRole('textbox')
const type = (value: string): void => void fireEvent.change(input(), { target: { value } })
const show = (): ReturnType<typeof render> =>
  render(<MatterTaskAdd matterId="MAT-0042" inputRef={createRef()} onAdd={onAdd} />)

beforeEach(() => {
  onAdd.mockReset()
  onAdd.mockResolvedValue({})
  clearMatterEditDraft('MAT-0042:task:new')
})
afterEach(cleanup)

describe('就地加任务', () => {
  test('回车保存并清空，焦点留在框里连续加', () => {
    show()
    input().focus()
    type('  约法务  ')
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(input().value).toBe('')
    expect(document.activeElement).toBe(input())
    type('整理报价')
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(onAdd.mock.calls.map(([task]) => task)).toEqual([
      { kind: 'action', title: '约法务' },
      { kind: 'action', title: '整理报价' }
    ])
  })

  test('空的、只有空格的、输入法还在选字的回车都不保存', () => {
    show()
    fireEvent.keyDown(input(), { key: 'Enter' })
    type('   ')
    fireEvent.keyDown(input(), { key: 'Enter' })
    type('yue')
    fireEvent.keyDown(input(), { key: 'Enter', isComposing: true })
    expect(onAdd).not.toHaveBeenCalled()
  })

  test('没存上：写的字还回来；这时已经在写下一条就不覆盖', async () => {
    onAdd.mockRejectedValue(new Error('offline'))
    show()
    type('约法务')
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(input().value).toBe('约法务'))

    fireEvent.keyDown(input(), { key: 'Enter' })
    type('整理报价')
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(input().value).toBe('整理报价')
  })

  test('写到一半离开再回来，字还在', () => {
    show().unmount()
    const view = show()
    type('约法')
    view.unmount()
    show()
    expect(input().value).toBe('约法')
  })

  test('左边的按钮换成记阻塞', async () => {
    show()
    fireEvent.click(screen.getByRole('button', { name: i18n.t('matters.tasks.addKind') }))
    fireEvent.click(
      await screen.findByRole('menuitemradio', { name: i18n.t('matters.item.kinds.blocker') })
    )
    type('等排期')
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(onAdd).toHaveBeenCalledWith({ kind: 'blocker', title: '等排期' })
  })
})
