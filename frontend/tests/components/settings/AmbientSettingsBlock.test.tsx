// @vitest-environment happy-dom
//
// 设置 →「助手主动」末尾的环境表面三项（阶段 5 契约 3.9）：初始值、每次只发被改的一项、
// 失败回滚且不显示服务端原文、快捷键登记状态、网页版显示「仅桌面版」。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import type { ProactiveSettingsDto } from '@shared/api/assistant'
import i18n from '@shared/i18n'

const {
  getProactiveSettings,
  getProactiveStatus,
  getProactiveMetrics,
  updateProactiveSettings,
  toastFailure
} = vi.hoisted(() => ({
  getProactiveSettings: vi.fn(),
  getProactiveStatus: vi.fn(),
  getProactiveMetrics: vi.fn(),
  updateProactiveSettings: vi.fn(),
  toastFailure: vi.fn()
}))
vi.mock('@shared/api/assistant', () => ({
  getProactiveSettings,
  getProactiveStatus,
  getProactiveMetrics,
  updateProactiveSettings
}))
vi.mock('@shared/lib/toastFailure', () => ({ toastFailure }))
vi.mock('@shared/hooks/useLlmModels', () => ({
  FALLBACK_MODELS: ['claude-sonnet-5-5'],
  useEnabledModels: () => ({ models: ['claude-sonnet-5-5'], rawEnabled: [] })
}))
vi.mock('@shared/hooks/useLlmProviders', () => ({
  useProviderRegistryEnabled: () => false,
  useLlmProviders: () => ({ providers: [] })
}))

const { ProactiveSettingsSection } =
  await import('@shared/components/settings/proactive/ProactiveSettingsSection')

await i18n.changeLanguage('zh-CN')

const SETTINGS: ProactiveSettingsDto = {
  paused: false,
  autonomy: 'proactive',
  triage_model: 'claude-sonnet-5-5',
  daily_budget_usd: 20,
  daily_notification_limit: 6,
  timezone: null,
  work_days: [1, 2, 3, 4, 5],
  work_start: '09:00',
  work_end: '18:00',
  quiet_enabled: true,
  quiet_start: '22:00',
  quiet_end: '08:00',
  brief_time: '08:30',
  check_in_interval_min: 150,
  task_budget_usd: 3,
  task_daily_budget_usd: 30,
  rule_send_window_seconds: 60,
  presence_enabled: true,
  catch_up_after_min: 30,
  global_shortcuts_enabled: true,
  agent_autonomy: {}
}

let server: ProactiveSettingsDto
let shortcutStatus: unknown

function installIpc(): void {
  ;(window as unknown as { electron?: unknown }).electron = {
    ipcRenderer: {
      invoke: vi.fn(async (channel: string) =>
        channel === 'ambient:shortcut-status' ? shortcutStatus : undefined
      )
    }
  }
}

async function mounted(): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ProactiveSettingsSection />
    </QueryClientProvider>
  )
  await screen.findByRole('switch', { name: '在场感知' })
}

const checked = (name: string): string | null =>
  screen.getByRole('switch', { name }).getAttribute('aria-checked')

beforeEach(() => {
  vi.clearAllMocks()
  server = { ...SETTINGS }
  shortcutStatus = { enabled: true, needsMe: 'ok', quickAdd: 'failed' }
  installIpc()
  getProactiveSettings.mockImplementation(async () => server)
  getProactiveStatus.mockResolvedValue({
    paused: false,
    timezone: 'America/Los_Angeles',
    local_day: '2026-12-21',
    zone: 'work',
    budget: { limit_usd: 20, spent_usd: 1, blocked: false, fallback_charged_calls: 0 },
    notifications: { limit: 6, sent: 1 },
    triage: {
      queued: 0,
      failed_today: 0,
      last_run_at_ms: null,
      last_status: null,
      last_error_code: null
    },
    brief: { run_id: null, generated_at_ms: null },
    next_check_in_at_ms: null,
    task_budget: { limit_usd: 30, spent_usd: 0 }
  })
  getProactiveMetrics.mockResolvedValue({
    timezone: 'America/Los_Angeles',
    days: [],
    window: { adoption_rate: null, started: 0, declined: 0, skip_rate: null }
  })
  updateProactiveSettings.mockImplementation(async (patch: object) => {
    server = { ...server, ...patch }
    return server
  })
})
afterEach(() => {
  cleanup()
  delete (window as unknown as { electron?: unknown }).electron
})

describe('初始值', () => {
  test('三项显示接口返回的值', async () => {
    server = {
      ...SETTINGS,
      presence_enabled: false,
      catch_up_after_min: 120,
      global_shortcuts_enabled: false
    }
    await mounted()
    expect(checked('在场感知')).toBe('false')
    expect(screen.getByRole('combobox', { name: '补课门槛' }).textContent).toContain('2 小时')
    expect(checked('全局快捷键')).toBe('false')
  })
})

describe('保存只发被改的一项', () => {
  test('在场感知', async () => {
    await mounted()
    fireEvent.click(screen.getByRole('switch', { name: '在场感知' }))
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalled())
    expect(updateProactiveSettings.mock.calls[0]![0]).toEqual({ presence_enabled: false })
  })

  test('全局快捷键', async () => {
    await mounted()
    fireEvent.click(screen.getByRole('switch', { name: '全局快捷键' }))
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalled())
    expect(updateProactiveSettings.mock.calls[0]![0]).toEqual({ global_shortcuts_enabled: false })
  })

  test('补课门槛：选项正好是五档，选中的值原样发出', async () => {
    await mounted()
    fireEvent.keyDown(screen.getByRole('combobox', { name: '补课门槛' }), { key: 'Enter' })
    const options = await screen.findAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual([
      '15 分钟',
      '30 分钟',
      '1 小时',
      '2 小时',
      '4 小时'
    ])
    fireEvent.click(options[4]!)
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalled())
    expect(updateProactiveSettings.mock.calls[0]![0]).toEqual({ catch_up_after_min: 240 })
  })
})

describe('失败回滚', () => {
  test('开关保存失败：回滚，提示本地化文案', async () => {
    updateProactiveSettings.mockRejectedValueOnce(new Error('boom'))
    await mounted()
    getProactiveSettings.mockImplementation(() => new Promise(() => {}))
    fireEvent.click(screen.getByRole('switch', { name: '在场感知' }))
    await waitFor(() => expect(toastFailure).toHaveBeenCalledTimes(1))
    expect(toastFailure.mock.calls[0]![0].title).toBe('没能保存助手主动的设置')
    await waitFor(() => expect(checked('在场感知')).toBe('true'))
  })

  test('补课门槛被服务端拒绝：回滚，只显示本地说明，不出现服务端原文', async () => {
    updateProactiveSettings.mockRejectedValueOnce(
      Object.assign(new Error('catch_up_after_min must be one of 15,30'), { code: 'E_INVALID_ARG' })
    )
    await mounted()
    getProactiveSettings.mockImplementation(() => new Promise(() => {}))
    fireEvent.keyDown(screen.getByRole('combobox', { name: '补课门槛' }), { key: 'Enter' })
    fireEvent.click((await screen.findAllByRole('option'))[0]!)
    const problem = await screen.findByTestId('proactive-problem')
    expect(problem.textContent).not.toContain('catch_up_after_min')
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: '补课门槛' }).textContent).toContain('30 分钟')
    )
  })
})

describe('快捷键登记状态', () => {
  test('两个键位各自显示登记结果', async () => {
    await mounted()
    const box = await screen.findByTestId('ambient-shortcuts-status')
    expect(box.textContent).toContain('⌃⌥⌘M')
    expect(box.textContent).toContain('⌃⌥⌘A')
    expect(box.textContent).toContain('呼出「需要我」')
    expect(box.textContent).toContain('已登记')
    expect(box.textContent).toContain('登记失败')
  })

  test('关闭时两个键位显示未启用', async () => {
    shortcutStatus = { enabled: false, needsMe: 'off', quickAdd: 'off' }
    server = { ...SETTINGS, global_shortcuts_enabled: false }
    await mounted()
    const box = await screen.findByTestId('ambient-shortcuts-status')
    expect(box.textContent?.match(/未启用/g)).toHaveLength(2)
  })

  test('网页版没有这个通道：显示「仅桌面版」，不报错，开关照常可用', async () => {
    delete (window as unknown as { electron?: unknown }).electron
    await mounted()
    expect((await screen.findByTestId('ambient-shortcuts-desktop-only')).textContent).toBe(
      '仅桌面版'
    )
    expect(screen.queryByTestId('ambient-shortcuts-status')).toBeNull()
    fireEvent.click(screen.getByRole('switch', { name: '全局快捷键' }))
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalled())
  })
})
