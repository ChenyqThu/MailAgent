// @vitest-environment happy-dom

import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import {
  DAVMAIL_MANAGED_IPC,
  computeOAuthConfigFingerprint,
  type DavmailManagedStatus
} from '@shared/davmailManagedContract'

const detectDavmailMock = vi.fn()
const onNextMock = vi.fn()
const commitConfigMock = vi.fn(
  async (_cfg: unknown): Promise<{ ok: boolean; notionEnabled?: boolean }> => ({ ok: true })
)

vi.mock('../../src/electron/renderer/onboarding/ipc', () => ({
  listMailAccounts: vi.fn(async () => ({ accounts: [], mailboxes: ['收件箱'] })),
  detectDavmail: () => detectDavmailMock(),
  commitConfig: (cfg: unknown) => commitConfigMock(cfg)
}))

vi.mock('@shared/components/settings/custom-ai/shared', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, fetchNotionOauthEnabled: async () => false }
})

import { StepConfig, type ConfigForm } from '../../src/electron/renderer/onboarding/steps'

const invokeMock = vi.fn<(channel: string, arg?: unknown) => Promise<unknown>>()

function installBridge(): void {
  ;(window as unknown as { electron?: unknown }).electron = {
    ipcRenderer: {
      invoke: invokeMock,
      on: () => () => undefined
    }
  }
}

function makeStatus(overrides: Partial<DavmailManagedStatus> = {}): DavmailManagedStatus {
  const fp = computeOAuthConfigFingerprint({ authPreset: 'official_oidc' })
  return {
    managed: true,
    running: false,
    installed: false,
    version: '7.1.0-4498',
    rootDir: '/tmp/davmail-managed',
    java: { found: true, path: '/usr/bin/java', version: '21.0.3', major: 21, source: 'system' },
    config: {
      authPreset: 'official_oidc',
      imapPort: 1143,
      smtpPort: 1025,
      caldavPort: 1081,
      hasToken: false,
      configFingerprint: fp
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

function Harness({ initialForm = {} }: { initialForm?: ConfigForm }) {
  const [form, setForm] = useState<ConfigForm>(initialForm)
  return (
    <StepConfig
      form={form}
      setForm={setForm}
      backend="davmail"
      notionOauth={null}
      setNotionOauth={vi.fn()}
      onNext={onNextMock}
      onBack={vi.fn()}
      submitError={null}
      setCommitError={vi.fn()}
      onBusyChange={vi.fn()}
      eyebrow="第 4 步 · 邮件同步配置"
    />
  )
}

beforeEach(() => {
  detectDavmailMock.mockReset()
  onNextMock.mockReset()
  commitConfigMock.mockReset().mockResolvedValue({ ok: true })
  invokeMock.mockReset()
  installBridge()
})

afterEach(() => {
  cleanup()
  delete (window as unknown as { electron?: unknown }).electron
})

describe('StepConfig DavMail hardening (P1-3, P1-4, P2-3, P2-6)', () => {
  test('mounts and edits without status IPC polling loop, and invalidates Next when email or preset changes (P1-3, P1-4, P2-3)', async () => {
    const fp = computeOAuthConfigFingerprint({ authPreset: 'official_oidc' })
    const ready = makeStatus({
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
    detectDavmailMock.mockResolvedValue({
      bridgeUp: false,
      imapReachable: false,
      smtpReachable: false,
      host: '127.0.0.1',
      imapPort: 1143,
      smtpPort: 1025,
      detected: {}
    })
    invokeMock.mockResolvedValue(ready)

    render(<Harness initialForm={{ USER_EMAIL: 'alice@corp.com' }} />)

    await screen.findByText(/已完成 Microsoft 365 授权/)
    const statusCallsAfterMount = invokeMock.mock.calls.filter(
      ([ch]) => ch === DAVMAIL_MANAGED_IPC.status
    ).length
    expect(statusCallsAfterMount).toBe(1)

    const nextBtn = screen.getByRole('button', { name: /开始同步/ })
    const blocked = (): boolean => nextBtn.getAttribute('aria-disabled') === 'true'
    await waitFor(() => expect(blocked()).toBe(false))

    // 修改邮箱后必须立即失活「开始同步」，且不会反复触发 status IPC (P1-3, P1-4)
    const emailInput = screen.getByPlaceholderText('you@company.com')
    fireEvent.change(emailInput, { target: { value: 'bob@corp.com' } })
    await waitFor(() => expect(blocked()).toBe(true))

    fireEvent.change(emailInput, { target: { value: 'alice@corp.com' } })
    await waitFor(() => expect(blocked()).toBe(false))

    // 切换成 outlook_sim 后，必须重新配置才允许下一步；且切回 official_oidc 保持干净
    fireEvent.click(screen.getByRole('radio', { name: /Outlook 桌面模拟/ }))
    await waitFor(() => expect(blocked()).toBe(true))
    expect(screen.getByText(/接入设置已修改/)).toBeTruthy()
    expect(
      invokeMock.mock.calls.filter(([ch]) => ch === DAVMAIL_MANAGED_IPC.status).length
    ).toBe(1)
  })

  test('external DavMail preserves CalDAV port (not forced to 1081) and clears 1081 when switching managed → external (P2-6)', async () => {
    detectDavmailMock.mockResolvedValue({
      bridgeUp: true,
      imapReachable: true,
      smtpReachable: true,
      host: '127.0.0.1',
      imapPort: 1143,
      smtpPort: 1025,
      detected: {}
    })
    invokeMock.mockResolvedValue(makeStatus({ externalBridgeUp: true }))

    render(<Harness initialForm={{ USER_EMAIL: 'ext@corp.com' }} />)

    await screen.findByText(/已检测到外部 DavMail/)
    fireEvent.click(screen.getByRole('button', { name: /高级连接设置/ }))

    const caldavInput = screen.getByPlaceholderText('1080') as HTMLInputElement
    expect(caldavInput.value).toBe('')

    // 切换到内置一键部署再切回外部，不得把 1081 残留给外部 DavMail（advOpen 状态保持展开）
    fireEvent.click(screen.getByRole('radio', { name: /内置一键部署/ }))
    fireEvent.click(screen.getByRole('radio', { name: /连接已有外部 DavMail/ }))
    expect((screen.getByPlaceholderText('1080') as HTMLInputElement).value).toBe('')
  })
})

describe('StepConfig 说明还差哪几项', () => {
  beforeEach(() => {
    detectDavmailMock.mockResolvedValue({
      bridgeUp: false,
      imapReachable: false,
      smtpReachable: false,
      host: '127.0.0.1',
      imapPort: 1143,
      smtpPort: 1025,
      detected: {}
    })
  })

  const next = (): HTMLElement => screen.getByRole('button', { name: /开始同步/ })

  test('按钮旁列出缺的项；点击后焦点依次到第一个没完成的地方，且不提交', async () => {
    invokeMock.mockResolvedValue(makeStatus())
    render(<Harness />)
    const deploy = await screen.findByRole('button', { name: /一键部署并启动 DavMail/ })

    expect(
      screen.getByText('还差 3 项：用户邮箱、部署并启动内置 DavMail、登录 Microsoft 365')
    ).toBeTruthy()
    fireEvent.click(next())
    const email = screen.getByPlaceholderText('you@company.com')
    expect(document.activeElement).toBe(email)
    expect(screen.getByText('请填写用户邮箱')).toBeTruthy()

    fireEvent.change(email, { target: { value: 'a@corp.com' } })
    fireEvent.click(next())
    expect(document.activeElement).toBe(deploy)
    expect(screen.getByText(/还差一步：点上方「一键部署并启动 DavMail」/)).toBeTruthy()
    expect(commitConfigMock).not.toHaveBeenCalled()
  })

  test('已部署没启动 → 焦点到「启动内置 DavMail」，不是重新部署', async () => {
    invokeMock.mockResolvedValue(makeStatus({ installed: true }))
    render(<Harness initialForm={{ USER_EMAIL: 'a@corp.com' }} />)
    const start = await screen.findByRole('button', { name: '启动内置 DavMail' })
    fireEvent.click(next())
    expect(screen.getByText('还差一步：点上方「启动内置 DavMail」。')).toBeTruthy()
    expect(document.activeElement).toBe(start)
  })

  test('已部署没登录 → 只提示登录', async () => {
    invokeMock.mockResolvedValue(makeStatus({ installed: true, running: true }))
    render(<Harness initialForm={{ USER_EMAIL: 'a@corp.com' }} />)
    await screen.findByText('还差 1 项：登录 Microsoft 365')
    fireEvent.click(next())
    expect(document.activeElement?.closest('[data-field]')?.getAttribute('data-field')).toBe(
      'DAVMAIL_MANAGED_AUTH'
    )
    expect(screen.getByText(/还差一步：在上方打开登录页/)).toBeTruthy()
  })

  test('接入方式是单选组，方向键切换选中和焦点', async () => {
    invokeMock.mockResolvedValue(makeStatus())
    render(<Harness />)
    await screen.findByRole('button', { name: /一键部署并启动 DavMail/ })
    const official = screen.getByRole('radio', { name: /官方 Microsoft 365 接入/ })
    expect(official.getAttribute('aria-checked')).toBe('true')
    official.focus()
    fireEvent.keyDown(official, { key: 'ArrowRight' })
    const sim = screen.getByRole('radio', { name: /Outlook 桌面模拟/ })
    expect(sim.getAttribute('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(sim)
  })

  test('提交成功后把是否连接了 Notion 交给后面的步骤', async () => {
    commitConfigMock.mockResolvedValue({ ok: true, notionEnabled: true })
    const fp = computeOAuthConfigFingerprint({ authPreset: 'official_oidc' })
    invokeMock.mockResolvedValue(
      makeStatus({
        installed: true,
        running: true,
        verifiedAccount: 'a@corp.com',
        verifiedConfigFingerprint: fp,
        config: { ...makeStatus().config!, hasToken: true }
      })
    )
    render(<Harness initialForm={{ USER_EMAIL: 'a@corp.com' }} />)
    await screen.findByText(/已完成 Microsoft 365 授权/)
    await waitFor(() => expect(next().getAttribute('aria-disabled')).not.toBe('true'))
    fireEvent.click(next())
    await waitFor(() => expect(onNextMock).toHaveBeenCalledWith(true))
  })
  test('状态没读到时写「正在检测」，失败写「检测失败」，都不说「未部署」；可以重新检测', async () => {
    let reject!: (error: Error) => void
    invokeMock.mockImplementationOnce(() => new Promise((_resolve, rej) => (reject = rej)))
    invokeMock.mockResolvedValue(makeStatus())
    render(<Harness initialForm={{ USER_EMAIL: 'a@corp.com', DAVMAIL_MANAGED: true }} />)
    expect(await screen.findByText('正在检测…')).toBeTruthy()
    expect(screen.queryByText('未部署')).toBeNull()
    expect(screen.queryByText(/没有 Java/)).toBeNull()

    await act(async () => reject(new Error('ipc down')))
    expect(screen.getByText(/检测失败/)).toBeTruthy()
    expect(screen.queryByText('未部署')).toBeNull()
    fireEvent.click(next())
    expect(screen.getByText(/还不知道 DavMail 的状态/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '重新检测' }))
    expect(await screen.findByText('未部署')).toBeTruthy()
  })

  test('状态标签和设置里的说法一致；运行中只写「运行中」，端口放进悬停说明', async () => {
    invokeMock.mockResolvedValue(makeStatus({ installed: true, running: true }))
    render(<Harness initialForm={{ USER_EMAIL: 'a@corp.com', DAVMAIL_MANAGED: true }} />)
    const pill = await screen.findByText('运行中')
    expect(pill.closest('[title]')?.getAttribute('title')).toMatch(/收信端口 \d+，发信端口 \d+/)
    expect(document.body.textContent).not.toMatch(/IMAP \d|SMTP \d/)
  })

  test('部署了没运行写「已部署（未运行）」', async () => {
    invokeMock.mockResolvedValue(makeStatus({ installed: true, running: false }))
    render(<Harness initialForm={{ USER_EMAIL: 'a@corp.com', DAVMAIL_MANAGED: true }} />)
    expect(await screen.findByText('已部署（未运行）')).toBeTruthy()
  })

  test('Notion 密钥说明里的链接能打开集成页面', async () => {
    invokeMock.mockResolvedValue(makeStatus())
    render(<Harness />)
    const link = await screen.findByRole('link', { name: '打开 Notion 集成页面' })
    expect(link.getAttribute('href')).toBe('https://www.notion.so/my-integrations')
    expect(link.getAttribute('target')).toBe('_blank')
  })
})
