// @vitest-environment happy-dom
//
// 更新横幅的 ×：悬停说明照实写「先收起，下次打开应用还会提示」（只记在内存里，不是「这个版本不再提醒」）。

import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ updater: { quitAndInstall: vi.fn() } })
}))

import i18n from '@shared/i18n'
import { setUpdaterStatus } from '@shared/state/updater'
import { UpdateReadyBanner } from '@shared/components/UpdateReadyBanner'

await i18n.changeLanguage('zh-CN')

afterEach(cleanup)

test('× 悬停说明收起只到下次打开应用，点了就收起', () => {
  setUpdaterStatus({
    state: 'downloaded',
    enabled: true,
    currentVersion: '1.2.3',
    latestVersion: '1.3.0',
    downloadPercent: null,
    message: null,
    updatedAt: Date.now()
  })
  render(<UpdateReadyBanner />)
  const dismiss = screen.getByRole('button', { name: '稍后' })
  expect(dismiss.getAttribute('title')).toBeNull()
  fireEvent.mouseEnter(dismiss)
  expect(screen.getByRole('tooltip').textContent).toBe('先收起，下次打开应用还会提示')
  fireEvent.click(dismiss)
  expect(screen.queryByRole('status')).toBeNull()
})
