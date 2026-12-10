// @vitest-environment happy-dom
// 同步窗口：只显示当前起始模式用得到的那一项。

import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

vi.mock('@shared/components/settings/parts/HistorySyncSection', () => ({
  HistorySyncSection: () => null
}))

import i18n from '@shared/i18n'
import { SyncTab } from '@shared/components/settings/tabs/SyncTab'
import { useEnvStore } from '@shared/state/env'

await i18n.changeLanguage('zh-CN')
afterEach(cleanup)

test.each([
  ['', '回溯天数', '起始日期'],
  ['relative', '回溯天数', '起始日期'],
  ['fixed', '起始日期', '回溯天数'],
  [' Fixed ', '起始日期', '回溯天数'],
  ['乱填的', '回溯天数', '起始日期']
])('SYNC_DATE_MODE=「%s」时显示%s', (mode, shown, hidden) => {
  useEnvStore.setState({
    state: {
      status: 'ready',
      snapshot: {
        path: '/tmp/.env',
        exists: true,
        values: { SYNC_DATE_MODE: mode },
        managedKeys: [],
        secretKeys: []
      }
    }
  })
  render(<SyncTab embedded />)
  expect(screen.getByLabelText(shown).closest('[inert]')).toBeNull()
  expect(screen.getByLabelText(hidden).closest('[inert]')).not.toBeNull()
  if (mode === '') expect(screen.getByText('相对天数')).toBeTruthy()
})
