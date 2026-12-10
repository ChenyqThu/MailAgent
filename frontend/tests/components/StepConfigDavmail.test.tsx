// @vitest-environment happy-dom

import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import {
  DAVMAIL_MANAGED_IPC,
  computeOAuthConfigFingerprint,
  type DavmailManagedStatus
} from '@shared/davmailManagedContract'

const detectDavmailMock = vi.fn()
const commitConfigMock = vi.fn(async (_cfg: unknown) => ({ ok: true }))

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
      onNext={vi.fn()}
      onBack={vi.fn()}
      submitError={null}
      setCommitError={vi.fn()}
      onBusyChange={vi.fn()}
    />
  )
}

beforeEach(() => {
  detectDavmailMock.mockReset()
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

    const nextBtn = screen.getByRole('button', { name: /开始同步/ }) as HTMLButtonElement
    await waitFor(() => expect(nextBtn.disabled).toBe(false))

    // 修改邮箱后必须立即失活「开始同步」，且不会反复触发 status IPC (P1-3, P1-4)
    const emailInput = screen.getByPlaceholderText('you@company.com')
    fireEvent.change(emailInput, { target: { value: 'bob@corp.com' } })
    await waitFor(() => expect(nextBtn.disabled).toBe(true))

    fireEvent.change(emailInput, { target: { value: 'alice@corp.com' } })
    await waitFor(() => expect(nextBtn.disabled).toBe(false))

    // 切换成 outlook_sim 后，必须重新配置才允许下一步；且切回 official_oidc 保持干净
    fireEvent.click(screen.getByRole('button', { name: /Outlook 桌面模拟/ }))
    await waitFor(() => expect(nextBtn.disabled).toBe(true))
    expect(screen.getByText(/O365 配置已修改/)).toBeTruthy()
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

    await screen.findByText(/已检测到外部 davmail 桥/)
    fireEvent.click(screen.getByRole('button', { name: /高级连接设置/ }))

    const caldavInput = screen.getByPlaceholderText('1080') as HTMLInputElement
    expect(caldavInput.value).toBe('')

    // 切换到内置一键部署再切回外部，不得把 1081 残留给外部 DavMail（advOpen 状态保持展开）
    fireEvent.click(screen.getByRole('button', { name: /内置一键部署/ }))
    fireEvent.click(screen.getByRole('button', { name: /连接已有外部 DavMail/ }))
    expect((screen.getByPlaceholderText('1080') as HTMLInputElement).value).toBe('')
  })
})
