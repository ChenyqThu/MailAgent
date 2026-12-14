// @vitest-environment happy-dom
//
// Onboarding「邮件同步配置」步的 Notion 授权入口（task 08-20 Lane 3）。
//
// 钉住两件容易做错的事：
//   1. 授权成功后**不回填**手填字段 —— renderer 从来没有 token（main 直接写 .env），
//      回填空值会让用户以为没配、回填掩码会在提交时把真 token 覆盖掉。所以正确形态是
//      收起三个字段 + 显示已连接横幅 + 留一个「改为手动填写」的逃生口。
//   2. flag-off / 无 IPC 桥 → 向导原样（一个新控件都不加）。
// 🔴 新断言均做过变异验证（临时改坏被测逻辑确认变红再还原，见任务执行记录）。

import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import type { NotionOauthDoneInfo } from '@shared/hooks/useNotionOauthFlow'
import type { NotionOauthStatusEvent } from '@shared/lib/notionOauthContract'

vi.mock('../../src/electron/renderer/onboarding/ipc', () => ({
  listMailAccounts: vi.fn(async () => ({ accounts: ['Exchange'], mailboxes: ['收件箱'] })),
  detectDavmail: vi.fn(async () => ({ bridgeUp: false, detected: {} })),
  commitConfig: vi.fn(async () => ({ ok: true }))
}))

const flagMock = vi.fn(async () => true)
vi.mock('@shared/components/settings/custom-ai/shared', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, fetchNotionOauthEnabled: () => flagMock() }
})

import { StepConfig, type ConfigForm } from '../../src/electron/renderer/onboarding/steps'

type Listener = (event: unknown, payload: unknown) => void

const invokeMock = vi.fn<(channel: string, arg?: unknown) => Promise<unknown>>()
let statusListeners: Listener[] = []

function installBridge(): void {
  ;(window as unknown as { electron?: unknown }).electron = {
    ipcRenderer: {
      invoke: invokeMock,
      on: (_channel: string, listener: Listener) => {
        statusListeners.push(listener)
        return () => {
          statusListeners = statusListeners.filter((l) => l !== listener)
        }
      }
    }
  }
}

function pushStatus(event: NotionOauthStatusEvent): void {
  act(() => {
    for (const l of [...statusListeners]) l(null, event)
  })
}

function Harness({ shown = true }: { shown?: boolean }): React.JSX.Element | null {
  const [notionOauth, setNotionOauth] = useState<NotionOauthDoneInfo | null>(null)
  const form: ConfigForm = { USER_EMAIL: 'me@company.com', MAIL_ACCOUNT_NAME: 'Exchange' }
  if (!shown) return null
  return (
    <div className="ob">
      <StepConfig
        form={form}
        setForm={vi.fn()}
        backend="applescript"
        notionOauth={notionOauth}
        setNotionOauth={setNotionOauth}
        onNext={vi.fn()}
        onBack={vi.fn()}
        submitError={null}
        setCommitError={vi.fn()}
        onBusyChange={vi.fn()}
        eyebrow="第 4 步 · 邮件同步配置"
      />
    </div>
  )
}

const renderStep = (): ReturnType<typeof render> => render(<Harness />)

beforeEach(() => {
  flagMock.mockResolvedValue(true)
  statusListeners = []
  invokeMock.mockResolvedValue({ ok: true, attemptId: 'att-ob' })
  installBridge()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  delete (window as unknown as { electron?: unknown }).electron
})

describe('Onboarding StepConfig — Notion 授权入口', () => {
  test('flag-on → 出现「连接 Notion」，手填三键仍在（可跳过授权）', async () => {
    renderStep()

    expect(await screen.findByRole('button', { name: /连接 Notion/ })).toBeTruthy()
    expect(screen.getByText('Notion 密钥')).toBeTruthy()
    expect(screen.getByText('邮件数据库 ID')).toBeTruthy()
  })

  test('flag-off → 向导原样，无授权按钮', async () => {
    flagMock.mockResolvedValue(false)
    renderStep()

    await waitFor(() => expect(flagMock).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: /连接 Notion/ })).toBeNull()
    expect(screen.getByText('Notion 密钥')).toBeTruthy()
  })

  test('授权成功 → 收起手填三键 + 显示已连接横幅（不回填 token）', async () => {
    const view = renderStep()

    const connectBtn = await screen.findByRole('button', { name: /连接 Notion/ })
    await act(async () => {
      fireEvent.click(connectBtn)
    })
    expect(invokeMock).toHaveBeenCalledWith('notionOauth:start')

    pushStatus({
      attemptId: 'att-ob',
      phase: 'done',
      workspaceName: 'Acme 空间',
      emailDbTitle: 'Email Inbox',
      calendarDbTitle: 'Calendar'
    })

    expect(screen.getByText(/已连接 Notion · Acme 空间/)).toBeTruthy()
    expect(screen.getByText(/已自动写入配置/)).toBeTruthy()
    // 手填三键收起 —— 且没有任何输入框被塞进 token/掩码
    expect(screen.queryByText('Notion 密钥')).toBeNull()
    expect(screen.queryByPlaceholderText('secret_xxxxxxxx…')).toBeNull()

    // 离开这一步再回来，仍显示已连接
    view.rerender(<Harness shown={false} />)
    view.rerender(<Harness />)
    expect(await screen.findByText(/已连接 Notion · Acme 空间/)).toBeTruthy()

    // 逃生口：仍可改回手填
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '改为手动填写密钥与数据库 ID' }))
    })
    expect(screen.getByText('Notion 密钥')).toBeTruthy()
    expect(screen.getByPlaceholderText('secret_xxxxxxxx…').getAttribute('value')).toBe('')
  })

  test('日历库选填：工作区没有可用日历库时只选邮件库也能继续，点不了时说原因', async () => {
    invokeMock.mockImplementation(async (channel: string) => {
      if (channel === 'notionOauth:start') return { ok: true, attemptId: 'att-ob' }
      if (channel === 'notionOauth:listDatabases') {
        return [
          { id: 'ds-mail', title: 'Email Inbox', role: 'email', valid: true, missing: [], warnings: [] }
        ]
      }
      if (channel === 'notionOauth:selectDatabases') return { ok: true }
      return undefined
    })
    renderStep()
    const connectBtn = await screen.findByRole('button', { name: /连接 Notion/ })
    await act(async () => {
      fireEvent.click(connectBtn)
    })
    pushStatus({ attemptId: 'att-ob', phase: 'need_selection' })

    const submit = await screen.findByRole('button', { name: '使用所选数据库' })
    expect(submit.hasAttribute('disabled')).toBe(true)
    expect(screen.getByText('还没选邮件库')).toBeTruthy()
    await screen.findByRole('option', { name: 'Email Inbox' })

    fireEvent.change(screen.getByLabelText('邮件库'), { target: { value: 'ds-mail' } })
    expect((screen.getByLabelText('日历库') as HTMLSelectElement).value).toBe('')
    expect(screen.getByRole('option', { name: '暂不写入日历' })).toBeTruthy()
    expect(submit.hasAttribute('disabled')).toBe(false)
    expect(screen.queryByText('还没选邮件库')).toBeNull()
    await act(async () => {
      fireEvent.click(submit)
    })
    expect(invokeMock).toHaveBeenCalledWith('notionOauth:selectDatabases', {
      attemptId: 'att-ob',
      emailDbId: 'ds-mail',
      calendarDbId: ''
    })

    pushStatus({
      attemptId: 'att-ob',
      phase: 'done',
      workspaceName: 'Acme 空间',
      emailDbTitle: 'Email Inbox'
    })
    expect(screen.getByText(/会议邀请暂不写入 Notion/)).toBeTruthy()
    expect(screen.queryByText(/日历库「/)).toBeNull()
  })

  test('授权失败 → 具体原因 + 指路手填，配置不动', async () => {
    renderStep()

    const connectBtn = await screen.findByRole('button', { name: /连接 Notion/ })
    await act(async () => {
      fireEvent.click(connectBtn)
    })
    pushStatus({ attemptId: 'att-ob', phase: 'error', errorCode: 'port_unavailable' })

    expect(screen.getByText(/9280 和 9281 端口都被占用/)).toBeTruthy()
    expect(screen.getByText('Notion 密钥')).toBeTruthy()
  })
})
