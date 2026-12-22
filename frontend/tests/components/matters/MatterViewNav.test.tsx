// @vitest-environment happy-dom
//
// 清单列的表头：页面名称和「新建」，没有视图页签。

import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import { MatterViewNav } from '@shared/components/matters/MatterViewNav'

await i18n.changeLanguage('zh-CN')
afterEach(() => cleanup())

test('只有页面名称和新建', () => {
  const onCreate = vi.fn()
  render(<MatterViewNav onCreate={onCreate} />)
  expect(screen.getByRole('heading', { name: '事项' })).toBeTruthy()
  expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual([
    '新建事项'
  ])
  fireEvent.click(screen.getByRole('button', { name: '新建事项' }))
  expect(onCreate).toHaveBeenCalledTimes(1)
})
