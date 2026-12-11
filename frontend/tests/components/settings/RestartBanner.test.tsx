// @vitest-environment happy-dom
// 重启横幅：只说哪些设置在等重启，不出现 env 键名。
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => ({}) }))

import { RestartBanner } from '@shared/components/settings/RestartBanner'
import i18n from '@shared/i18n'
import { useRestartStore } from '@shared/state/restart'

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
  localStorage.clear()
  useRestartStore.getState().clearRestart()
})
afterEach(cleanup)

describe('RestartBanner', () => {
  test('展开时列出前三项的名称，其余给出数量；收起后的数量与名称数一致', () => {
    useRestartStore
      .getState()
      .markRestartRequired([
        'MAILAGENT_BACKEND',
        'DAVMAIL_MANAGED',
        'LOG_LEVEL',
        'USER_EMAIL',
        'RADAR_POLL_INTERVAL'
      ])
    render(<RestartBanner />)
    const banner = screen.getByRole('status')
    expect(banner.textContent).toContain('以下更改需重启后台服务才生效')
    expect(banner.textContent).toContain('邮件账户与连接、日志级别、用户邮箱，另有 1 项')
    expect(banner.textContent).not.toMatch(/[A-Z]+_[A-Z]+/)

    fireEvent.click(screen.getByRole('button', { name: '稍后提醒' }))
    expect(screen.getByRole('button', { name: '4 项更改等待重启后生效' })).toBeTruthy()
  })
})
