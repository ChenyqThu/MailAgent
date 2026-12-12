// @vitest-environment happy-dom
//
// 新增条目弹窗的键盘提交：标题框回车提交，「补充说明」框里回车换行、⌘↩ 提交。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import { AddItemModal } from '@shared/components/matters/AddItemModal'

await i18n.changeLanguage('zh-CN')
afterEach(cleanup)

describe('AddItemModal 键盘提交', () => {
  test('补充说明里 ⌘↩ 提交，单独回车不提交', () => {
    const onAdd = vi.fn()
    render(<AddItemModal open onClose={vi.fn()} onAdd={onAdd} />)
    fireEvent.change(screen.getByLabelText(i18n.t('matters.item.name')), {
      target: { value: '推进联调' }
    })
    const description = screen.getByLabelText(i18n.t('matters.item.description'))
    fireEvent.change(description, { target: { value: '先约法务' } })
    fireEvent.keyDown(description, { key: 'Enter' })
    expect(onAdd).not.toHaveBeenCalled()
    fireEvent.keyDown(description, { key: 'Enter', metaKey: true })
    expect(onAdd).toHaveBeenCalledWith({
      kind: 'action',
      title: '推进联调',
      description: '先约法务'
    })
  })

  test('标题为空时 ⌘↩ 不提交', () => {
    const onAdd = vi.fn()
    render(<AddItemModal open onClose={vi.fn()} onAdd={onAdd} />)
    fireEvent.keyDown(screen.getByLabelText(i18n.t('matters.item.description')), {
      key: 'Enter',
      ctrlKey: true
    })
    expect(onAdd).not.toHaveBeenCalled()
  })
})
