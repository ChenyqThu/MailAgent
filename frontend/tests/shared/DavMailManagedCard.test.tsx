// @vitest-environment happy-dom
//
// 内置托管 DavMail 卡片的交互与容错测试（Stage 2 Step 5）：
//   ① 渲染 Java 就绪/缺失状态 + 默认选中官方 O365 Graph (OIDC)；
//   ② 切换 official_oidc ↔ outlook_sim、展开填写自定义 Entra ID Client ID、一键部署入参校验；
//   ③ 部署并启动成功后内联进入首次 Microsoft 365 授权（authStart + authComplete + 刷新状态）；
//   ④ restartRequired=true 弹出重启服务提示，点击后重启 mail-sync 和 serve-api；
//   ⑤ 收到异构 IPC 响应（如 { ok: true, attemptId: 'x' }）或非进度事件不崩溃。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import {
  DAVMAIL_MANAGED_IPC,
  computeOAuthConfigFingerprint,
  type DavmailManagedStatus
} from '@shared/davmailManagedContract'
import { useRestartStore } from '@shared/state/restart'
import { useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const serviceRestartMock = vi.fn<
  (_target: string) => Promise<{ ok: boolean; error?: { code?: string; message?: string } }>
>(async () => ({ ok: true }))
const fakeApi = {
  services: {
    restart: serviceRestartMock,
    status: async () => [{ name: 'mail-sync', state: 'online' }]
  }
}
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => fakeApi }))

const envRefreshMock = vi.fn(async () => undefined)
vi.mock('@shared/state/env', () => ({
  useEnvStore: Object.assign(() => undefined, {
    getState: () => ({ refresh: envRefreshMock })
  })
}))

const toastErrorMock = vi.fn()
const toastSuccessMock = vi.fn()
vi.mock('@shared/state/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/state/toast')>()),
  toastError: (...args: unknown[]) => toastErrorMock(...args),
  toastSuccess: (...args: unknown[]) => toastSuccessMock(...args)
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
      hasToken: false,
      configFingerprint: computeOAuthConfigFingerprint({ authPreset: 'official_oidc' })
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
    verifiedAccount: null,
    verifiedConfigFingerprint: null,
    pendingActivation: false,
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
  toastErrorMock.mockReset()
  toastSuccessMock.mockReset()
  useRestartStore.getState().clearRestart()
  window.open = vi.fn()
  installBridge()
})

afterEach(() => {
  cleanup()
  delete (window as unknown as { electron?: unknown }).electron
})

describe('DavMailManagedCard', () => {
  test('渲染 Java 缺失开关，支持 preset 切换传自定义 Client ID 部署，并在认证提交后展示重启提示 (P1-1, P2-3)', async () => {
    const customFp = computeOAuthConfigFingerprint({
      authPreset: 'official_oidc',
      clientId: '11111111-2222-3333-4444-555555555555'
    })
    const initial = baseStatus({
      java: { found: false }
    })
    const afterSetup = baseStatus({
      installed: true,
      running: true,
      config: {
        authPreset: 'official_oidc',
        clientId: '11111111-2222-3333-4444-555555555555',
        imapPort: 1143,
        smtpPort: 1025,
        caldavPort: 1081,
        hasToken: false,
        configFingerprint: customFp
      },
      ports: {
        host: '127.0.0.1',
        imapPort: 1143,
        smtpPort: 1025,
        caldavPort: 1081,
        imapReachable: true,
        smtpReachable: true
      },
      pendingActivation: true
    })
    const afterAuth = baseStatus({
      ...afterSetup,
      config: { ...afterSetup.config, hasToken: true },
      verifiedAccount: 'alice@corp.com',
      verifiedConfigFingerprint: customFp,
      pendingActivation: false
    })

    let statusSnapshot = initial
    invokeMock.mockImplementation(async (channel) => {
      if (channel === DAVMAIL_MANAGED_IPC.status) return statusSnapshot
      if (channel === DAVMAIL_MANAGED_IPC.setup) {
        statusSnapshot = afterSetup
        return { ok: true, status: afterSetup, restartRequired: false, pendingAuth: true }
      }
      if (channel === DAVMAIL_MANAGED_IPC.authStart) {
        return {
          ok: true,
          data: {
            session_id: 'sess-alice-1',
            authorize_url: 'https://login.microsoftonline.com/common/oauth2/authorize?client_id=x',
            expires_at: Math.floor(Date.now() / 1000) + 600
          }
        }
      }
      if (channel === DAVMAIL_MANAGED_IPC.authComplete) {
        statusSnapshot = afterAuth
        return {
          ok: true,
          stage: 'done',
          code: 'OK',
          message: '已完成授权',
          restartRequired: true,
          status: afterAuth
        }
      }
      return { ok: true }
    })

    renderCard('alice@corp.com')

    expect(await screen.findByText(/这台电脑上没有 Java 11 或更高版本/)).toBeTruthy()
    const officialTab = screen.getByRole('tab', { name: /官方 Microsoft 365 接入/ })
    const outlookTab = screen.getByRole('tab', { name: /Outlook 桌面模拟/ })
    expect(officialTab.getAttribute('aria-selected')).toBe('true')

    // 展开自定义 Entra ID 参数并填写 Client ID
    fireEvent.click(screen.getByRole('button', { name: /Entra ID 参数/ }))
    const clientIdInput = screen.getByPlaceholderText(/留空默认/) as HTMLInputElement
    fireEvent.change(clientIdInput, { target: { value: '11111111-2222-3333-4444-555555555555' } })

    // 来回切换 Outlook 模拟再切回 Official OIDC，不丢失自定义值，也不会把 Outlook ID 传给 Outlook 模式
    fireEvent.click(outlookTab)
    expect(outlookTab.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText(/不需要管理员批准/)).toBeTruthy()
    fireEvent.click(officialTab)
    expect((screen.getByPlaceholderText(/留空默认/) as HTMLInputElement).value).toBe(
      '11111111-2222-3333-4444-555555555555'
    )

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

    // pendingAuth=true：部署后尚不能直接标重启生效，先展开首次授权流
    expect(await screen.findByText('首次登录 Microsoft 365 授权')).toBeTruthy()
    expect(useRestartStore.getState().required).toBe(false)

    // 完成授权后返回 restartRequired=true，弹出重启邮件服务提示
    fireEvent.click(screen.getByRole('button', { name: '在浏览器中打开登录页' }))
    const cbInput = await screen.findByLabelText('回调地址')
    fireEvent.change(cbInput, {
      target: { value: 'https://login.microsoftonline.com/common/oauth2/nativeclient?code=0.AA' }
    })
    fireEvent.click(screen.getByRole('button', { name: '完成认证' }))

    const restartBannerText = await screen.findByText('重启后台服务后，新配置才会生效')
    expect(restartBannerText).toBeTruthy()
    expect(useRestartStore.getState().required).toBe(true)

    const restartBtn = within(restartBannerText.parentElement!).getByRole('button', {
      name: '重启后台服务'
    })
    fireEvent.click(restartBtn)
    await waitFor(() => {
      expect(serviceRestartMock).toHaveBeenCalledWith('mail-sync')
      expect(serviceRestartMock).toHaveBeenCalledWith('serve-api')
    })
    // 重启后隔 1.5 秒才去确认服务状态。
    await waitFor(() => expect(useRestartStore.getState().required).toBe(false), { timeout: 4000 })
    expect(screen.queryByText('重启后台服务后，新配置才会生效')).toBeNull()
  })

  test('运行中且未授权时展示内联 DavMailAuthFlow，完成 authStart/authComplete 后刷新状态', async () => {
    const outlookFp = computeOAuthConfigFingerprint({ authPreset: 'outlook_sim' })
    let verifiedAccount: string | null = null
    let verifiedConfigFingerprint: string | null = null
    let hasToken = false
    invokeMock.mockImplementation(async (channel) => {
      if (channel === DAVMAIL_MANAGED_IPC.status) {
        return baseStatus({
          installed: true,
          running: true,
          verifiedAccount,
          verifiedConfigFingerprint,
          config: {
            authPreset: 'outlook_sim',
            clientId: 'd3590ed6-52b3-4102-aeff-aad2292ab01c',
            redirectUri: 'urn:ietf:wg:oauth:2.0:oob',
            imapPort: 1143,
            smtpPort: 1025,
            caldavPort: 1081,
            hasToken,
            configFingerprint: outlookFp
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
        verifiedAccount = 'bob@corp.com'
        verifiedConfigFingerprint = outlookFp
        return {
          ok: true,
          stage: 'done',
          code: 'OK',
          message: '已恢复，邮件同步会自动继续。',
          restartRequired: false
        }
      }
      return { ok: true }
    })

    useRestartStore.getState().markRestartRequired(['LOG_LEVEL'])
    const client = renderCard('bob@corp.com')
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries')

    expect(await screen.findByText('首次登录 Microsoft 365 授权')).toBeTruthy()
    expect(screen.getByText(/尚未完成首次 Microsoft 365 授权/)).toBeTruthy()

    // 从 outlook_sim 切到 official_oidc：不应把 Outlook clientId/OOB redirect 泄漏到 Entra ID 输入框 (P2-3)
    fireEvent.click(screen.getByRole('tab', { name: /官方 Microsoft 365 接入/ }))
    expect(await screen.findByText(/Microsoft 365 接入方式或登录邮箱已修改/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Entra ID 参数/ }))
    expect((screen.getByPlaceholderText(/留空默认/) as HTMLInputElement).value).toBe('')
    expect((screen.getByPlaceholderText(/nativeclient/) as HTMLInputElement).value).toBe('')
    fireEvent.click(screen.getByRole('tab', { name: /Outlook 桌面模拟/ }))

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
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['folder'] })
    // 这次只重新登录，没有重启服务：别处等着重启的改动不能跟着清掉。
    expect(useRestartStore.getState().changedKeys).toEqual(['LOG_LEVEL'])
  })

  test('serve-api 重启失败时保留重启提示横幅并精确报错 (P2-7)', async () => {
    const fp = computeOAuthConfigFingerprint({ authPreset: 'official_oidc' })
    const readyStatus = baseStatus({
      installed: true,
      running: true,
      verifiedAccount: 'alice@corp.com',
      verifiedConfigFingerprint: fp,
      config: {
        authPreset: 'official_oidc',
        imapPort: 1143,
        smtpPort: 1025,
        caldavPort: 1081,
        hasToken: true,
        configFingerprint: fp
      }
    })
    invokeMock.mockImplementation(async (ch) => {
      if (ch === DAVMAIL_MANAGED_IPC.status) return readyStatus
      if (ch === DAVMAIL_MANAGED_IPC.setup) {
        return { ok: true, status: readyStatus, restartRequired: true, pendingAuth: false }
      }
      return { ok: true }
    })
    serviceRestartMock.mockImplementation(async (target: string) =>
      target === 'serve-api'
        ? { ok: false, error: { code: 'E_PM2_FAILED', message: 'serve-api down' } }
        : { ok: true }
    )

    renderCard('alice@corp.com')
    await screen.findByText('已完成 Microsoft 365 授权')
    fireEvent.click(screen.getByRole('button', { name: '应用配置并重启' }))

    const restartBannerText = await screen.findByText('重启后台服务后，新配置才会生效')
    const restartBtn = within(restartBannerText.parentElement!).getByRole('button', {
      name: '重启后台服务'
    })
    fireEvent.click(restartBtn)

    await waitFor(() => {
      expect(useToastStore.getState().items.map((item) => item.title)).toContain(
        '本机 API 服务没有重启成功'
      )
    })
    expect(useRestartStore.getState().required).toBe(true)
    expect(screen.getByText('重启后台服务后，新配置才会生效')).toBeTruthy()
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

    expect(screen.getByRole('alert').textContent).toBe('无法读取内置 DavMail 状态')
  })

  test('状态没回来之前不说「未部署」，也不能部署；回来后才下结论', async () => {
    let resolveStatus!: (status: DavmailManagedStatus) => void
    invokeMock.mockImplementation(() => new Promise((resolve) => (resolveStatus = resolve)))
    renderCard()
    expect(screen.getByRole('status', { name: '正在检测…' })).toBeTruthy()
    expect(screen.queryByText('未部署')).toBeNull()
    expect(screen.queryByText(/Java/)).toBeNull()
    const deploy = screen.getByRole('button', { name: '一键部署并启动' }) as HTMLButtonElement
    expect(deploy.disabled).toBe(true)

    await act(async () => resolveStatus(baseStatus()))
    expect(screen.getByText('未部署')).toBeTruthy()
    expect(screen.getByText(/Java 就绪/)).toBeTruthy()
    expect(deploy.disabled).toBe(false)
  })

  test('读取失败时说读不到，点「重新检测状态」再读一次', async () => {
    invokeMock.mockRejectedValueOnce(new Error('ipc down')).mockResolvedValue(baseStatus())
    renderCard()
    expect((await screen.findByRole('alert')).textContent).toBe('无法读取内置 DavMail 状态')
    expect(screen.queryByText('未部署')).toBeNull()
    expect(screen.queryByText(/Java/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新检测状态' }))
    expect(await screen.findByText('未部署')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('部署失败：正文是能看懂的原因，技术原因只在「复制详情」里', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    invokeMock.mockImplementation(async (channel) =>
      channel === DAVMAIL_MANAGED_IPC.setup
        ? {
            ok: false,
            error: {
              code: 'E_SETUP_FAILED',
              message: '没能下载或安装 DavMail。请检查网络和磁盘空间后重试。',
              detail: 'DavMail SHA-256 校验失败'
            }
          }
        : baseStatus()
    )
    renderCard()
    await screen.findByText('未部署')
    fireEvent.click(screen.getByRole('button', { name: '一键部署并启动' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('没能下载或安装 DavMail')
    expect(alert.textContent).not.toContain('SHA-256')
    fireEvent.click(within(alert).getByRole('button', { name: '复制详情' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('DavMail SHA-256 校验失败'))
  })

  test('启动时调用出错：标题说明哪个动作失败，原始报错只在「复制详情」里', async () => {
    useToastStore.setState({ items: [] })
    invokeMock.mockImplementation(async (channel) => {
      if (channel === DAVMAIL_MANAGED_IPC.start) throw new Error('spawn java ENOENT')
      return baseStatus({ installed: true })
    })
    renderCard()
    fireEvent.click(await screen.findByRole('button', { name: '启动' }))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    const [toast] = useToastStore.getState().items
    expect(toast.title).toBe('没能启动 DavMail')
    expect(`${toast.title}${toast.detail}`).not.toContain('ENOENT')
    expect(toast.action?.label).toBe('复制详情')
  })

  test('启动、重启、停止进行中：按下的那个按钮转圈并标忙，其它按钮不能点', async () => {
    let release: (value: unknown) => void = () => undefined
    invokeMock.mockImplementation(async (channel) => {
      if (channel === DAVMAIL_MANAGED_IPC.restart) {
        return new Promise((resolve) => {
          release = resolve
        })
      }
      return baseStatus({ installed: true, running: true })
    })
    renderCard()
    const restart = await screen.findByRole('button', { name: '重启' })
    fireEvent.click(restart)
    await waitFor(() => expect(restart.getAttribute('aria-busy')).toBe('true'))
    expect((screen.getByRole('button', { name: '停止' }) as HTMLButtonElement).disabled).toBe(true)
    await act(async () => {
      release({ ok: true, status: baseStatus({ installed: true, running: true }) })
    })
    await waitFor(() => expect(restart.getAttribute('aria-busy')).toBeNull())
  })

  test('停止和重启失败各说各的；停止成功给一条提示', async () => {
    useToastStore.setState({ items: [] })
    let stopOk = false
    invokeMock.mockImplementation(async (channel) => {
      if (channel === DAVMAIL_MANAGED_IPC.restart) {
        return { ok: false, error: { message: '端口被占用' } }
      }
      if (channel === DAVMAIL_MANAGED_IPC.stop) {
        return stopOk
          ? { ok: true, status: baseStatus({ installed: true, running: false }) }
          : { ok: false, error: { message: '进程没有响应' } }
      }
      return baseStatus({ installed: true, running: true })
    })
    renderCard()
    fireEvent.click(await screen.findByRole('button', { name: '重启' }))
    await waitFor(() => expect(useToastStore.getState().items.at(-1)?.title).toBe('没能重启 DavMail'))
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    await waitFor(() => expect(useToastStore.getState().items.at(-1)?.title).toBe('没能停止 DavMail'))

    stopOk = true
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    await waitFor(() => expect(toastSuccessMock).toHaveBeenCalledWith('DavMail 已停止'))
    expect(await screen.findByText('已部署（未运行）')).toBeTruthy()
  })

  test('运行中只说「运行中」，地址和端口放在悬停说明里；接入方式用大白话', async () => {
    invokeMock.mockResolvedValue(baseStatus({ installed: true, running: true }))
    renderCard()
    const badge = await screen.findByText('运行中')
    expect(badge.textContent).not.toContain('127.0.0.1')
    fireEvent.mouseEnter(badge)
    expect((await screen.findByRole('tooltip')).textContent).toContain('1143')
    fireEvent.mouseLeave(badge)

    const desc = screen.getByText(/使用微软正式开放的接口/)
    expect(desc.textContent).not.toMatch(/OIDC|Graph|Entra ID/)
    fireEvent.focus(within(desc).getByText('技术细节'))
    expect((await screen.findByRole('tooltip')).textContent).toContain('Graph API')
  })

  test('获取登录链接失败：技术原因只在「复制详情」里', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    invokeMock.mockImplementation(async (channel) =>
      channel === DAVMAIL_MANAGED_IPC.authStart
        ? {
            ok: false,
            code: 'E_AUTH_START',
            message: '出了点问题，请重试。',
            detail: 'E_CONFIG: mailagent exit=1 password=hunter2'
          }
        : baseStatus({ installed: true, running: true })
    )
    renderCard()
    fireEvent.click(await screen.findByRole('button', { name: '在浏览器中打开登录页' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('无法生成登录链接：出了点问题，请重试。')
    expect(alert.textContent).not.toContain('mailagent exit')
    fireEvent.click(within(alert).getByRole('button', { name: '复制详情' }))
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        'E_AUTH_START\nE_CONFIG: mailagent exit=1 password=***'
      )
    )
  })
})
