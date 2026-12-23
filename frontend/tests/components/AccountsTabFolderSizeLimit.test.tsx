// @vitest-environment happy-dom
//
// 设置 → 账户 → DavMail：每个文件夹最多读取多少封（davmail.folderSizeLimit）。
//
// 2026-07-24 事故的可配置化：10617 封收件箱 + 未配 folderSizeLimit → 每次
// SELECT/STATUS 经 EWS 全量枚举 → 整条同步链停摆。这里钉住两件事：
//   1. 字段只在 davmail 源下出现（applescript 用户不该看到一个对他无意义的开关）。
//   2. **状态行必须诚实** —— 配置文件找不到时明说「当前不生效」，写进去了明说
//      「重启 DavMail 后生效」。假装保存成功正是这次改动要根除的东西。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { DavMailHealthData } from '@shared/api/types'

const davmailHealthMock = vi.fn<() => Promise<DavMailHealthData>>()
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    admin: { davmailHealth: davmailHealthMock },
    settings: { get: vi.fn().mockResolvedValue({ signature: null }), set: vi.fn() }
  })
}))

import i18n from '@shared/i18n'
import { AccountsFoldersPage } from '../../src/shared/components/settings/tabs/AccountsTab'
import { useEnvStore } from '@shared/state/env'

await i18n.changeLanguage('zh-CN')

const LABEL = '每个文件夹最多读取'

function setEnv(backend: string, limit = '500'): void {
  useEnvStore.setState({
    state: {
      status: 'ready',
      snapshot: {
        path: '/tmp/.env',
        exists: true,
        values: {
          MAILAGENT_BACKEND: backend,
          DAVMAIL_FOLDER_SIZE_LIMIT: limit,
          // 填齐 Notion 两键: 否则 NotionDisabledNotice 也是 role="status",
          // 会和本测断言的状态行撞车。
          NOTION_TOKEN: '***',
          EMAIL_DATABASE_ID: 'db-id'
        },
        managedKeys: ['MAILAGENT_BACKEND', 'DAVMAIL_FOLDER_SIZE_LIMIT'],
        secretKeys: ['NOTION_TOKEN']
      }
    }
  })
}

function health(overrides: Partial<DavMailHealthData>): DavMailHealthData {
  return {
    enabled: true,
    level: 'ok',
    last_probe_at: '2026-07-24T10:00:00',
    imap_reachable: true,
    smtp_reachable: true,
    consecutive_imap_failures: 0,
    consecutive_smtp_failures: 0,
    token_age_days: 3,
    token_mtime_iso: null,
    throttle_events_5min: 0,
    last_oauth_error: null,
    last_oauth_error_at: null,
    uid_backfill_paused: false,
    ...overrides
  }
}

function renderTab(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <AccountsFoldersPage />
    </QueryClientProvider>
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useEnvStore.setState({ state: { status: 'idle' } })
})

describe('AccountsTab — DAVMAIL_FOLDER_SIZE_LIMIT 字段', () => {
  test('davmail 源下渲染字段，说明写清用途与代价', async () => {
    davmailHealthMock.mockResolvedValue(health({ folder_size_limit_status: null }))
    setEnv('davmail')
    renderTab()

    expect(await screen.findByText(LABEL)).toBeTruthy()
    expect(screen.getByRole('spinbutton', { name: LABEL, description: '封' })).toBeTruthy()
    const helper = screen.getByText(/只读取每个文件夹里最近的这么多封/)
    expect(helper.textContent).toContain('更早的不会同步进来')
    // 不限制的后果（收不到新邮件）+ 代价（更早的邮件改了不同步，本机已有的不受影响）都要说到
    fireEvent.focus(screen.getByRole('button', { name: `「${LABEL}」的更多说明` }))
    const tip = await screen.findByRole('tooltip')
    expect(tip.textContent).toContain('会收不到新邮件')
    expect(tip.textContent).toContain('在这里标记或归档也不会同步到邮箱')
    expect(tip.textContent).toContain('已经保存在这台电脑上的不受影响')
    expect(`${helper.textContent}${tip.textContent}`).not.toMatch(/IMAP|EWS/)
  })

  test('applescript 源下不渲染（该项只对 DavMail 有意义）', () => {
    davmailHealthMock.mockResolvedValue(health({ folder_size_limit_status: 'unchanged' }))
    setEnv('applescript')
    renderTab()

    expect(screen.queryByText(LABEL)).toBeNull()
  })
})

describe('AccountsTab — folderSizeLimit 落地状态行（诚实性）', () => {
  test('配置文件缺失 → 明说当前不生效 + 给出路径与应用内做法，不让用户改 .env', async () => {
    davmailHealthMock.mockResolvedValue(
      health({
        folder_size_limit_status: 'file_missing',
        folder_size_limit_path: '/nope/davmail-poc/config/davmail.properties',
        folder_size_limit_desired: 500,
        folder_size_limit_file_value: null
      })
    )
    setEnv('davmail')
    renderTab()

    const status = await screen.findByRole('status')
    expect(status.textContent).toContain('这一项暂时不生效')
    expect(status.textContent).toContain('/nope/davmail-poc/config/davmail.properties')
    expect(status.textContent).toContain('「内置 DavMail」')
    expect(status.textContent).not.toContain('DAVMAIL_ROOT')
  })

  test('已写入 → 明说需重启 DavMail 才生效', async () => {
    davmailHealthMock.mockResolvedValue(
      health({
        folder_size_limit_status: 'updated',
        folder_size_limit_path: '/x/config/davmail.properties',
        folder_size_limit_desired: 500,
        folder_size_limit_file_value: 500
      })
    )
    setEnv('davmail')
    renderTab()

    const status = await screen.findByRole('status')
    expect(status.textContent).toContain('已改为 500 封')
    expect(status.textContent).toContain('重启 DavMail 后生效')
    expect(status.textContent).not.toContain('pm2')
  })

  test('文件里已是该值 → 只报告现状，不假装刚做了什么', async () => {
    davmailHealthMock.mockResolvedValue(
      health({
        folder_size_limit_status: 'unchanged',
        folder_size_limit_path: '/x/config/davmail.properties',
        folder_size_limit_desired: 500,
        folder_size_limit_file_value: 500
      })
    )
    setEnv('davmail')
    renderTab()

    const status = await screen.findByRole('status')
    expect(status.textContent).toContain('已是 500 封')
    expect(status.textContent).not.toContain('重启 DavMail')
  })

  test('后端没跑过同步（状态缺失）→ 不渲染状态行，不瞎猜', async () => {
    davmailHealthMock.mockResolvedValue(health({ folder_size_limit_status: null }))
    setEnv('davmail')
    renderTab()

    await screen.findByText(LABEL)
    await waitFor(() => expect(davmailHealthMock).toHaveBeenCalled())
    expect(screen.queryByRole('status')).toBeNull()
  })
})
