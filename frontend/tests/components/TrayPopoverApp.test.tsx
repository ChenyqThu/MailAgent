// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const davmailHealth = vi.fn()
const todayGet = vi.fn()
const listNotifications = vi.fn()
const snooze = vi.fn()

vi.mock('@shared/api/ElectronApi', () => ({
  ElectronApi: class {
    admin = { davmailHealth }
    today = { get: todayGet }
  }
}))
vi.mock('@shared/api/notifications', () => ({
  createNotificationsApi: () => ({ list: listNotifications, snooze })
}))
vi.mock('@shared/components/settings/custom-ai/shared', () => ({
  resolveApiBaseUrl: () => 'http://test.invalid'
}))
vi.mock('@shared/state/appearance', () => ({ bootAppearance: () => {} }))

const { default: TrayPopoverApp } = await import('../../src/electron/renderer/tray/TrayPopoverApp')
const { default: i18n } = await import('@shared/i18n')
const { __resetDeferredCommits } = await import('@shared/lib/deferredCommit')
const { __resetToastStore } = await import('@shared/state/toast')
await i18n.changeLanguage('zh-CN')

const offline = (): Promise<never> => Promise.reject(new TypeError('Failed to fetch'))
const today = (reply: unknown[] = []): unknown => ({ reply, nextHardPoint: null })
const notification = {
  id: 7,
  title: '审批等你处理',
  body: '',
  severity: 'info',
  payload: { actions: [{ id: 'snooze_1h', label: '1 小时后提醒' }] }
}

beforeEach(() => {
  davmailHealth.mockResolvedValue({ enabled: true, level: 'ok' })
  todayGet.mockResolvedValue(today())
  listNotifications.mockResolvedValue({ items: [] })
  snooze.mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.useRealTimers()
  __resetDeferredCommits()
  __resetToastStore()
})

describe('TrayPopoverApp 读取失败', () => {
  test('今日数据和通知都读不到 → 说没能读取，不说已清空，能重新加载', async () => {
    todayGet.mockImplementation(offline)
    listNotifications.mockImplementation(offline)
    render(<TrayPopoverApp />)
    await waitFor(() => expect(screen.getByText('没能读取待回复邮件')).toBeTruthy())
    expect(screen.queryByText(/已清空/)).toBeNull()

    todayGet.mockResolvedValue(today())
    listNotifications.mockResolvedValue({ items: [] })
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    await waitFor(() => expect(screen.getByText('今日收件与提醒已清空')).toBeTruthy())
  })

  test('只有通知读不到 → 待回复为空时不说「提醒已清空」，切到通知说没能读取', async () => {
    listNotifications.mockImplementation(offline)
    render(<TrayPopoverApp />)
    await waitFor(() => expect(screen.getByText('今日收件已清空')).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: /未读通知/ }))
    expect(screen.getByText('没能读取通知')).toBeTruthy()
    expect(screen.queryByText('暂无未读提醒')).toBeNull()
  })

  test('同步状态读不到 → 不一直显示「读取中」', async () => {
    davmailHealth.mockImplementation(offline)
    render(<TrayPopoverApp />)
    await waitFor(() => expect(screen.getByText('读不到邮件服务状态')).toBeTruthy())
  })

  test('稍后提醒没设上 → 行放回原处并告诉用户', async () => {
    listNotifications.mockResolvedValue({ items: [notification] })
    snooze.mockImplementation(offline)
    render(<TrayPopoverApp />)
    fireEvent.click(await screen.findByRole('tab', { name: /未读通知/ }))
    fireEvent.click(await screen.findByRole('button', { name: '1 小时后提醒' }))
    // 窗口收起时立即提交。
    act(() => void window.dispatchEvent(new Event('blur')))
    await waitFor(() => expect(screen.getByText(/稍后提醒没设上/)).toBeTruthy())
    expect(screen.getByText('审批等你处理')).toBeTruthy()
  })
})

describe('TrayPopoverApp 稍后提醒', () => {
  async function snoozeRow(): Promise<void> {
    listNotifications.mockResolvedValue({ items: [notification] })
    render(<TrayPopoverApp />)
    fireEvent.click(await screen.findByRole('tab', { name: /未读通知/ }))
    fireEvent.click(await screen.findByRole('button', { name: '1 小时后提醒' }))
  }

  test('点了立即隐藏这一行，底部给撤销；撤销后行回来，不发请求', async () => {
    await snoozeRow()
    expect(screen.queryByText('审批等你处理')).toBeNull()
    expect(screen.getByText('已推迟 1 小时')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    expect(screen.getByText('审批等你处理')).toBeTruthy()
    expect(screen.queryByText('已推迟 1 小时')).toBeNull()
    expect(snooze).not.toHaveBeenCalled()
  })

  test('8 秒后才提交', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await snoozeRow()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7_000)
    })
    expect(snooze).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500)
    })
    expect(snooze).toHaveBeenCalledWith(7, expect.any(Number))
    vi.useRealTimers()
    await waitFor(() => expect(screen.queryByText('已推迟 1 小时')).toBeNull())
  })

  test('托盘窗口收起时立即提交', async () => {
    await snoozeRow()
    listNotifications.mockResolvedValue({ items: [] })
    act(() => void window.dispatchEvent(new Event('blur')))
    await waitFor(() => expect(snooze).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByText('已推迟 1 小时')).toBeNull())
    expect(screen.queryByText('审批等你处理')).toBeNull()
  })
})
