// @vitest-environment happy-dom
//
// ⌘K 某一路搜索失败的行：动作是重新搜一次，按钮写「重新搜索」，不写「重试」。

import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import { ProviderFailedRow } from '../../src/shared/components/command/PaletteSearchFailed'

await i18n.changeLanguage('zh-CN')
afterEach(cleanup)

test('失败行写「重新搜索」，点了重新搜一次', () => {
  const onRetry = vi.fn()
  render(<ProviderFailedRow flatIdx={0} selected={false} onRetry={onRetry} />)
  const row = screen.getByRole('option')
  expect(row.textContent).toContain('重新搜索')
  expect(row.textContent).not.toContain('重试')
  fireEvent.click(row)
  expect(onRetry).toHaveBeenCalledTimes(1)
})
