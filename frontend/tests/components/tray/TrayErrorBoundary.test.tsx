// @vitest-environment happy-dom
//
// 托盘弹窗渲染出错时显示现有的崩溃兜底页，而不是整窗空白。

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import i18n from '../../../src/shared/i18n'
import { installBackend, installIpc, removeBackend, removeIpc } from './trayHarness'

const state = { crash: true }

vi.mock('@shared/api/ElectronApi', () => ({
  ElectronApi: class {
    admin = { davmailHealth: vi.fn(async () => ({ enabled: true, level: 'ok' })) }
    today = { get: vi.fn(async () => ({ reply: [], nextHardPoint: null })) }
  }
}))
vi.mock('@shared/api/notifications', () => ({
  createNotificationsApi: () => ({ list: vi.fn(async () => ({ items: [] })), snooze: vi.fn() })
}))
vi.mock('@shared/state/appearance', () => ({ bootAppearance: () => {} }))
vi.mock('@shared/components/today/assistant/CatchUpNote', () => ({
  CatchUpNote: () => {
    if (state.crash) throw new Error('boom-fixture')
    return null
  }
}))

const { default: TrayRoot } = await import('../../../src/electron/renderer/tray/TrayRoot')
await i18n.changeLanguage('zh-CN')

beforeEach(() => {
  state.crash = true
  installIpc()
  installBackend()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  removeIpc()
  removeBackend()
  vi.restoreAllMocks()
})

describe('托盘弹窗错误边界', () => {
  test('渲染出错：显示崩溃兜底页；点重试后恢复', () => {
    render(<TrayRoot />)
    expect(screen.getByText(i18n.t('errorBoundary.title'))).toBeTruthy()
    state.crash = false
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.retry') }))
    expect(screen.queryByText(i18n.t('errorBoundary.title'))).toBeNull()
    expect(screen.getByTestId('tray-needs-me')).toBeTruthy()
  })
})
