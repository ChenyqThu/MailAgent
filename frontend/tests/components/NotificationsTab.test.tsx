// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'

import i18n from '@shared/i18n'
import type { NotificationPreferences } from '@shared/api/types/notifications'

const hoisted = vi.hoisted(() => {
  const settingsSetMock = vi.fn(async (patch: Record<string, unknown>) => ({
    dbPath: null,
    attachmentDir: null,
    pollIntervalSec: 5,
    notionAgentPageId: null,
    notionAgentName: null,
    customApiEndpoint: null,
    autoDownloadUpdates: false,
    userEmail: 'alice@example.com',
    signature: null,
    trayEnabled: true,
    dockBadgeEnabled: true,
    suppressBannerWhenFocused: true,
    notificationAuthState: 'unknown',
    notificationLastTestedAt: null,
    notificationChannelPrefs: {
      action_required: 'banner',
      reviews: 'center_only',
      results: 'center_only',
      system: 'center_only'
    },
    ...patch
  }))
  const reqPermMock = vi.fn(async () => ({
    ok: true,
    shown: true,
    authState: 'delivered' as const
  }))
  const openSysMock = vi.fn(async () => ({ ok: true }))
  const sysStatusMock = vi.fn(async () => ({
    supported: true,
    platform: 'darwin',
    authState: 'unknown' as const,
    lastTestedAt: null
  }))
  const settingsGetMock = vi.fn(() => settingsSetMock({}))
  const prefsGetMock = vi.fn<() => Promise<NotificationPreferences>>()
  const prefsUpdateMock =
    vi.fn<(patch: Partial<NotificationPreferences>) => Promise<NotificationPreferences>>()
  return {
    settingsSetMock,
    settingsGetMock,
    reqPermMock,
    openSysMock,
    sysStatusMock,
    prefsGetMock,
    prefsUpdateMock
  }
})

let currentPrefs: NotificationPreferences = {
  mailDelivery: 'both',
  mailScope: 'urgent_and_important',
  mailActionsEnabled: true,
  meetingDelivery: 'both',
  meetingLeadMinutes: 10,
  meetingActionsEnabled: true,
  meetingPrepEnabled: false,
  meetingPrepMode: 'on_demand',
  meetingPrepLeadMinutes: 30,
  agentResultsDelivery: 'center_only',
  systemAlertsDelivery: 'center_only',
  suppressBannerWhenFocused: true,
  skipBannerWhenFeishuSent: true
}

// 真 useMailApi 是单例；每次渲染都换一个新对象会让读取设置的 effect 停不下来。
vi.mock('@shared/hooks/useMailApi', () => {
  const api = {
    settings: {
      get: hoisted.settingsGetMock,
      set: hoisted.settingsSetMock,
      systemNotificationStatus: hoisted.sysStatusMock,
      requestNotificationPermission: hoisted.reqPermMock,
      openNotificationSystemSettings: hoisted.openSysMock
    }
  }
  return { useMailApi: () => api }
})

const matters = vi.hoisted(() => ({
  enabled: false,
  mutate: vi.fn(),
  isPending: false,
  variables: undefined as string | undefined
}))
vi.mock('@shared/components/matters/hooks', () => ({
  useMatterFlags: () => ({ mattersEnabled: matters.enabled }),
  useNotifyLevel: () => ({ data: { level: 'high' }, isLoading: false }),
  useSetNotifyLevel: () => ({
    mutate: matters.mutate,
    isPending: matters.isPending,
    variables: matters.variables
  })
}))

vi.mock('@shared/components/settings/parts/EnvField', () => ({
  EnvField: ({ envKey }: { envKey: string }) => <div data-testid={`env-${envKey}`} />
}))

vi.mock('@shared/api/notifications', () => ({
  createNotificationsApi: () => ({
    getPreferences: hoisted.prefsGetMock,
    updatePreferences: hoisted.prefsUpdateMock
  })
}))

import {
  NotificationsFeishuPage,
  NotificationsScenariosPage,
  NotificationsSystemPage
} from '../../src/shared/components/settings/tabs/NotificationsTab'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

/** 「通知与常驻」的三个子页。 */
function NotificationPages(): React.ReactElement {
  return (
    <>
      <NotificationsSystemPage />
      <NotificationsScenariosPage />
      <NotificationsFeishuPage />
    </>
  )
}

function renderTab(Page = NotificationPages): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(createElement(QueryClientProvider, { client: qc }, createElement(Page)))
}

/** 打开名为 label 的下拉。 */
function openSelect(label: string): void {
  fireEvent.keyDown(screen.getByRole('combobox', { name: label }), { key: 'ArrowDown' })
}

function chooseOption(label: string, option: string): void {
  openSelect(label)
  fireEvent.click(screen.getByRole('option', { name: option }))
}

describe('NotificationsTab (channels, macOS permission & meeting prep preset)', () => {
  beforeEach(() => {
    currentPrefs = {
      mailDelivery: 'both',
      mailScope: 'urgent_and_important',
      mailActionsEnabled: true,
      meetingDelivery: 'both',
      meetingLeadMinutes: 10,
      meetingActionsEnabled: true,
      meetingPrepEnabled: false,
      meetingPrepMode: 'on_demand',
      meetingPrepLeadMinutes: 30,
      agentResultsDelivery: 'center_only',
      systemAlertsDelivery: 'center_only',
      suppressBannerWhenFocused: true,
      skipBannerWhenFeishuSent: true
    }
    hoisted.settingsSetMock.mockClear()
    hoisted.reqPermMock.mockClear()
    hoisted.openSysMock.mockClear()
    hoisted.sysStatusMock.mockClear()
    hoisted.settingsGetMock.mockClear()
    hoisted.prefsGetMock.mockReset().mockImplementation(async () => currentPrefs)
    hoisted.prefsUpdateMock.mockReset().mockImplementation(async (patch) => {
      currentPrefs = { ...currentPrefs, ...patch }
      return currentPrefs
    })
  })

  afterEach(() => {
    cleanup()
    __resetToastStore()
    vi.unstubAllEnvs()
  })

  test('triggers macOS permission request & opens System Settings', async () => {
    renderTab()
    const permBtn = await screen.findByRole('button', { name: '申请权限并发送测试通知' })
    fireEvent.click(permBtn)
    await waitFor(() => expect(hoisted.reqPermMock).toHaveBeenCalledOnce())

    const sysBtn = screen.getByRole('button', { name: '打开系统设置' })
    fireEvent.click(sysBtn)
    await waitFor(() => expect(hoisted.openSysMock).toHaveBeenCalledOnce())
  })

  test('测试横幅失败：原始报错只在「复制详情」里', async () => {
    hoisted.reqPermMock.mockResolvedValueOnce({
      ok: false,
      authState: 'prompted',
      detail: 'UNErrorDomain error 1'
    } as never)
    renderTab()
    fireEvent.click(await screen.findByRole('button', { name: '申请权限并发送测试通知' }))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    const [toast] = useToastStore.getState().items
    expect(toast.title).toBe('测试通知发送失败')
    expect(toast.detail).not.toContain('UNErrorDomain')
    expect(toast.action?.label).toBe('复制详情')
  })

  test('changes per-scenario delivery to system_only and auto-requests unknown macOS permission', async () => {
    renderTab()
    await screen.findByLabelText('邮件通知')
    chooseOption('邮件通知', '仅系统通知')

    await waitFor(() => expect(hoisted.reqPermMock).toHaveBeenCalledOnce())
    expect(hoisted.prefsUpdateMock).toHaveBeenCalledWith({ mailDelivery: 'system_only' })
  })

  test('同一页里只用「系统通知」「应用内通知」两种叫法，选项不用表情', async () => {
    renderTab()
    await screen.findByLabelText('邮件通知')
    openSelect('邮件通知')
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      '系统通知 + 应用内',
      '仅系统通知',
      '仅应用内',
      '关闭'
    ])
    fireEvent.click(screen.getByRole('option', { name: '系统通知 + 应用内' }))
    openSelect('弹系统通知的邮件')
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      '紧急和重要（推荐）',
      '仅紧急'
    ])
    expect(document.body.textContent).not.toMatch(/横幅|铃铛|Menu Bar|🔴/)
  })

  test('enabling meeting prep preset reveals mode selector and updates preferences', async () => {
    currentPrefs = {
      ...currentPrefs,
      meetingPrepEnabled: true,
      meetingPrepMode: 'auto_before',
      meetingPrepLeadMinutes: 30
    }
    renderTab()

    const modeSelect = await screen.findByLabelText('会前准备执行方式')
    expect(modeSelect.textContent).toBe('会前自动静默跑好（通知按钮变为「查看会前准备」）')

    chooseOption('自动准备提前量', '提前 60 分钟')
    await waitFor(() =>
      expect(hoisted.prefsUpdateMock).toHaveBeenCalledWith({ meetingPrepLeadMinutes: 60 })
    )
  })

  const mail = (): HTMLElement => screen.getByLabelText('邮件通知')
  const settle = (): Promise<void> =>
    act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
  // 读取设置也经过 settingsSetMock({})，这里只看真正的写入。
  const desktopWrites = (): Array<Record<string, unknown>> =>
    hoisted.settingsSetMock.mock.calls
      .map(([patch]) => patch)
      .filter((patch) => Object.keys(patch).length > 0)

  test('还没读到时不显示默认值', async () => {
    hoisted.prefsGetMock.mockImplementation(() => new Promise(() => {}))
    renderTab()
    await settle()
    expect(screen.queryByLabelText('邮件通知')).toBeNull()
    expect(screen.queryByText('无法读取通知设置，暂时不能修改')).toBeNull()
  })

  test('读取失败说明原因，可以重新读取', async () => {
    hoisted.prefsGetMock.mockRejectedValueOnce(new Error('boom'))
    renderTab()
    expect(await screen.findByText('无法读取通知设置，暂时不能修改')).toBeTruthy()
    expect(screen.queryByLabelText('邮件通知')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    await waitFor(() => expect(mail().textContent).toBe('系统通知 + 应用内'))
  })

  test('保存中立刻显示新值，其他控件不锁，桌面端配置等保存成功才写', async () => {
    let finish: () => void = () => {}
    hoisted.prefsUpdateMock.mockImplementationOnce(
      (patch) =>
        new Promise((resolve) => {
          finish = () => {
            currentPrefs = { ...currentPrefs, ...patch }
            resolve(currentPrefs)
          }
        })
    )
    renderTab()
    await settle()
    chooseOption('邮件通知', '关闭')
    await settle()
    expect(mail().textContent).toBe('关闭')
    expect((screen.getByLabelText('会议提醒与会前准备预设') as HTMLButtonElement).disabled).toBe(
      false
    )
    expect(desktopWrites()).toEqual([])
    finish()
    await settle()
    expect(desktopWrites()).toEqual([
      {
        notificationChannelPrefs: {
          action_required: 'both',
          reviews: 'off',
          results: 'center_only',
          system: 'center_only'
        }
      }
    ])
  })

  test('保存失败恢复原值，只提示一次，不写桌面端配置', async () => {
    hoisted.prefsUpdateMock.mockRejectedValueOnce(new Error('boom'))
    renderTab()
    await settle()
    chooseOption('邮件通知', '仅系统通知')
    await settle()
    expect(mail().textContent).toBe('系统通知 + 应用内')
    expect(useToastStore.getState().items.map((item) => item.title)).toEqual([
      '通知设置没有保存，已恢复原值'
    ])
    expect(desktopWrites()).toEqual([])
    expect(hoisted.reqPermMock).not.toHaveBeenCalled()
  })

  test('桌面端配置没写成：通知设置也写回原值', async () => {
    renderTab()
    await settle()
    hoisted.settingsSetMock.mockRejectedValueOnce(new Error('disk'))
    chooseOption('邮件通知', '关闭')
    await settle()
    expect(hoisted.prefsUpdateMock.mock.calls).toEqual([
      [{ mailDelivery: 'off' }],
      [{ mailDelivery: 'both' }]
    ])
    expect(mail().textContent).toBe('系统通知 + 应用内')
    expect(useToastStore.getState().items).toHaveLength(1)
  })

  test('菜单栏图标失败只恢复自己，不影响同时改的 Dock 角标', async () => {
    renderTab()
    await settle()
    const tray = screen.getByRole('switch', { name: /菜单栏/ })
    const dock = screen.getByRole('switch', { name: /Dock/ })
    hoisted.settingsSetMock.mockRejectedValueOnce(new Error('disk'))
    fireEvent.click(tray)
    expect((dock as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(dock)
    await settle()
    expect(tray.getAttribute('aria-checked')).toBe('true')
    expect(dock.getAttribute('aria-checked')).toBe('false')
  })

  test('系统通知状态还在读：说「正在读取」，不说不支持', async () => {
    hoisted.sysStatusMock.mockImplementationOnce(() => new Promise(() => {}))
    renderTab()
    await settle()
    expect(screen.getByText('正在读取…')).toBeTruthy()
    expect(screen.queryByText('当前环境不支持系统通知')).toBeNull()
  })

  test('系统通知状态读不到：说明并能重新读取', async () => {
    hoisted.sysStatusMock.mockRejectedValueOnce(new Error('ipc down'))
    renderTab(NotificationsSystemPage)
    expect(await screen.findByText('没读到系统通知状态')).toBeTruthy()
    expect(screen.queryByText('当前环境不支持系统通知')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    await waitFor(() => expect(screen.queryByText('没读到系统通知状态')).toBeNull())
    expect(hoisted.sysStatusMock).toHaveBeenCalledTimes(2)
  })

  test('确实不支持系统通知时，测试按钮不可点', async () => {
    hoisted.sysStatusMock.mockResolvedValueOnce({
      supported: false,
      platform: 'linux',
      authState: 'unknown',
      lastTestedAt: null
    })
    renderTab()
    expect(await screen.findByText('当前环境不支持系统通知')).toBeTruthy()
    const btn = screen.getByRole('button', { name: '申请权限并发送测试通知' }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
  })

  test('菜单栏与 Dock 设置读不到时说明原因，可以重新读取', async () => {
    hoisted.settingsGetMock.mockRejectedValueOnce(new Error('boom'))
    renderTab()
    expect(await screen.findByText('无法读取菜单栏与 Dock 设置')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    await waitFor(() => expect(screen.queryByText('无法读取菜单栏与 Dock 设置')).toBeNull())
  })

  test('网页版能改通知设置，不去写桌面端', async () => {
    vi.stubEnv('VITE_BUILD_TARGET', 'web')
    renderTab()
    await settle()
    expect((screen.getByRole('switch', { name: /Dock/ }) as HTMLButtonElement).disabled).toBe(true)
    chooseOption('邮件通知', '关闭')
    await settle()
    expect(mail().textContent).toBe('关闭')
    expect(desktopWrites()).toEqual([])
  })
})

describe('NotificationsTab — 事项通知级别', () => {
  beforeEach(() => {
    matters.enabled = true
    hoisted.prefsGetMock.mockImplementation(async () => currentPrefs)
  })
  afterEach(() => {
    cleanup()
    matters.enabled = false
    matters.isPending = false
    matters.variables = undefined
    matters.mutate.mockReset()
    __resetToastStore()
  })

  test('保存中仍可再选，显示正在保存的值；成功在旁边显示「已保存」，不弹提示', async () => {
    matters.isPending = true
    matters.variables = 'all'
    const view = renderTab()
    const select = (await screen.findByLabelText('通知级别')) as HTMLButtonElement
    expect(select.disabled).toBe(false)
    expect(select.textContent).toBe('全部')

    matters.isPending = false
    matters.variables = undefined
    view.rerender(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(NotificationPages)
      )
    )
    chooseOption('通知级别', '关闭')
    expect(matters.mutate).toHaveBeenCalledWith('off', expect.anything())
    const callbacks = matters.mutate.mock.calls[0][1] as { onSuccess: () => void }
    act(() => callbacks.onSuccess())
    expect(await screen.findByText('已保存')).toBeTruthy()
    expect(useToastStore.getState().items).toEqual([])
  })
})
