// @vitest-environment happy-dom
//
// 内置托管 DavMail 卡片的交互与容错测试（Stage 2 Step 5）：
//   ① 渲染 Java 就绪/缺失状态 + 默认选中官方 O365 Graph (OIDC)；
//   ② 切换 official_oidc ↔ outlook_sim、展开填写自定义 Entra ID Client ID、一键部署入参校验；
//   ③ 部署并启动成功后内联进入首次 Microsoft 365 授权（authStart + authComplete + 刷新状态）；
//   ④ restartRequired=true 弹出重启服务提示，点击后调 services.restart('mail-sync')；
//   ⑤ 收到异构 IPC 响应（如 { ok: true, attemptId: 'x' }）或非进度事件不崩溃。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import {
  DAVMAIL_MANAGED_IPC,
  type DavmailManagedStatus
} from '@shared/davmailManagedContract'
import { useRestartStore } from '@shared/state/restart'

await i18n.changeLanguage('zh-CN')

const serviceRestartMock = vi.fn(async () => ({ ok: true }))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    services: { restart: serviceRestartMock }
  })
}))

const envRefreshMock = vi.fn(async () => undefined)
vi.mock('@shared/state/env', () => ({
  useEnvStore: Object.assign(() => undefined, {
    getState: () => ({ refresh: envRefreshMock })
  })
}))

const { DavMailManagedCard } = await import(
  '../../src/shared/components/davmail/DavMailManagedCard'
)

type Listener = (event: unknown, payload: unknown) => void

const invokeMock = vi.fn<(channel: string, arg?: unknown) => Promise<unknown>>()
let progressListeners: Listener[] = []

function baseStatus(overrides: Partial<DavmailManagedStatus> = {}): DavmailManagedStatus {
  return {
    managed: true,
    running: false,
    installed: false,
    version: '7.1.0-4498',
    rootDir: '/tmp/davmail-managed',
    java: {
      found: true,
      path: '/usr/bin/java',
      version: '21.0.3',
      major: 21,
      source: 'system'
    },
    config: {
      authPreset: 'official_oidc',
      imapPort: 1143,
      smtpPort: 1025,
      caldavPort: 1081,
      hasToken: false
    },
    ports: {
      host: '127.0.0.1',
      imapPort: 1143,
      smtpPort: 1025,
      caldavPort: 1081,
      imapReachable: false,
      smtpReachable: false
    },
    externalBridgeUp: false,
    ...overrides
  }
}

function installBridge(): void {
  ;(window as unknown as { electron?: unknown }).electron = {
    ipcRenderer: {
      invoke: invokeMock,
      on: (_channel: string, listener: Listener) => {
        progressListeners.push(listener)
        return () => {
          progressListeners = progressListeners.filter((l) => l !== listener)
        }
      }
    }
  }
}

function renderCard(userEmail = 'user@company.com'): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <DavMailManagedCard userEmail={userEmail} />
    </QueryClientProvider>
  )
  return client
}

beforeEach(() => {
  progressListeners = []
  invokeMock.mockReset()
  envRefreshMock.mockReset().mockResolvedValue(undefined)
  serviceRestartMock.mockReset().mockResolvedValue({ ok: true })
  useRestartStore.getState().clearRestart()
  window.open = vi.fn()
  installBridge()
})

afterEach(() => {
  cleanup()
  delete (window as unknown as { electron?: unknown }).electron
})

describe('DavMailManagedCard', () => {
  test('渲染 Java 缺失开关，并可切换 official_oidc ↔ outlook_sim 传入自定义 Client ID 部署', async () => {
    const initial = baseStatus({
      java: { found: false }
    })
    const afterSetup = baseStatus({
      installed: true,
      running: true,
      ports: {
        host: '127.0.0.1',
        imapPort: 1143,
        smtpPort: 1025,
        caldavPort: 1081,
        imapReachable: true,
        smtpReachable: true
      }
    })

    invokeMock.mockImplementation(async (channel) => {
      if (channel === DAVMAIL_MANAGED_IPC.status) return initial
      if (channel === DAVMAIL_MANAGED_IPC.setup) {
        return { ok: true, status: afterSetup, restartRequired: true }
      }
      return { ok: true }
    })

    renderCard('alice@corp.com')

    expect(await screen.findByText(/未检测到系统 Java 11\+/)).toBeTruthy()
    const officialTab = screen.getByRole('tab', { name: /官方 Microsoft 365 Graph/ })
    const outlookTab = screen.getByRole('tab', { name: /Outlook 桌面模拟/ })
    expect(officialTab.getAttribute('aria-selected')).toBe('true')

    fireEvent.click(outlookTab)
    expect(outlookTab.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText(/无需 IT 额外审批/)).toBeTruthy()

    fireEvent.click(officialTab)
    expect(officialTab.getAttribute('aria-selected')).toBe('true')

    // 展开自定义 Entra ID 参数并填写 Client ID
    fireEvent.click(screen.getByRole('button', { name: /Entra ID 参数/ }))
    const clientIdInput = screen.getByPlaceholderText(/留空默认/)
    fireEvent.change(clientIdInput, { target: { value: '11111111-2222-3333-4444-555555555555' } })

    fireEvent.click(screen.getByRole('button', { name: '一键部署并启动' }))

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(DAVMAIL_MANAGED_IPC.setup, {
        userEmail: 'alice@corp.com',
        authPreset: 'official_oidc',
        clientId: '11111111-2222-3333-4444-555555555555',
        tenantId: undefined,
        redirectUri: undefined,
        scope: undefined,
        downloadJreIfMissing: true,
        commitToEnv: true
      })
    })

    // 部署成功后：展示重启邮件服务提示并自动展开首次授权流
    const restartBannerText = await screen.findByText('立即重启邮件服务使配置生效')
    expect(restartBannerText).toBeTruthy()
    expect(screen.getByText('首次登录 Microsoft 365 授权')).toBeTruthy()
    expect(useRestartStore.getState().required).toBe(true)

    const restartBtn = within(restartBannerText.parentElement!).getByRole('button', { name: '重启' })
    fireEvent.click(restartBtn)
    await waitFor(() => {
      expect(serviceRestartMock).toHaveBeenCalledWith('mail-sync')
      expect(serviceRestartMock).toHaveBeenCalledWith('serve-api')
      expect(useRestartStore.getState().required).toBe(false)
    })
  })

  test('运行中且未授权时展示内联 DavMailAuthFlow，完成 authStart/authComplete 后刷新状态', async () => {
    let hasToken = false
    invokeMock.mockImplementation(async (channel) => {
      if (channel === DAVMAIL_MANAGED_IPC.status) {
        return baseStatus({
          installed: true,
          running: true,
          config: {
            authPreset: 'outlook_sim',
            imapPort: 1143,
            smtpPort: 1025,
            caldavPort: 1081,
            hasToken
          }
        })
      }
      if (channel === DAVMAIL_MANAGED_IPC.authStart) {
        return {
          ok: true,
          data: {
            session_id: 'sess-managed-1',
            authorize_url: 'https://login.microsoftonline.com/common/oauth2/authorize?client_id=x',
            expires_at: Math.floor(Date.now() / 1000) + 600
          }
        }
      }
      if (channel === DAVMAIL_MANAGED_IPC.authComplete) {
        hasToken = true
        return { ok: true, stage: 'done', code: 'OK', message: '已恢复，邮件同步会自动继续。' }
      }
      return { ok: true }
    })

    renderCard('bob@corp.com')

    expect(await screen.findByText('首次登录 Microsoft 365 授权')).toBeTruthy()
    expect(screen.getByText(/尚未完成首次 Microsoft 365 授权/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '在浏览器中打开登录页' }))
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(DAVMAIL_MANAGED_IPC.authStart, {
        userEmail: 'bob@corp.com'
      })
    })

    const input = await screen.findByLabelText('回调地址')
    fireEvent.change(input, {
      target: { value: 'urn:ietf:wg:oauth:2.0:oob?code=0.AAAA-managed-test-code' }
    })
    fireEvent.click(screen.getByRole('button', { name: '完成认证' }))

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(DAVMAIL_MANAGED_IPC.authComplete, {
        sessionId: 'sess-managed-1',
        callback: 'urn:ietf:wg:oauth:2.0:oob?code=0.AAAA-managed-test-code',
        userEmail: 'bob@corp.com'
      })
    })

    expect(await screen.findByText('已完成 Microsoft 365 授权')).toBeTruthy()
  })

  test('收到非 managed-status 响应与无关事件推送时安全忽略、不崩溃', async () => {
    invokeMock.mockResolvedValue({ ok: true, attemptId: 'unrelated-att-1' })

    renderCard('safe@corp.com')

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(DAVMAIL_MANAGED_IPC.status)
    })

    act(() => {
      for (const listener of [...progressListeners]) {
        listener(null, { attemptId: 'att-other', phase: 'done' })
      }
    })

    expect(screen.getByText('未部署')).toBeTruthy()
    expect(screen.getByRole('button', { name: '一键部署并启动' })).toBeTruthy()
  })
})
