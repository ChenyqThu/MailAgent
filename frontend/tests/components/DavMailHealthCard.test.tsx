// @vitest-environment happy-dom
//
// 看板 DavMail 卡片的登录到期格（task 10-28-davmail-self-reauth 批次 4）。
//
// 到期判据从「token.dat 多少天没刷新」换成「最近一次交互认证 + 登录有效期」：token.dat 每小时
// 随 refresh 重写，老判据永远不会触发。这里钉住 auth_days_left 的三档 + 未记录，以及认证异常时
// 「重新认证」按钮被提成主色、点击打开全局弹窗。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { DavMailHealthData } from '@shared/api/types'

const davmailHealthMock = vi.fn<() => Promise<DavMailHealthData>>()
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ admin: { davmailHealth: davmailHealthMock } })
}))

import i18n from '@shared/i18n'
import { DavMailHealthCard } from '../../src/shared/components/admin/DavMailHealthCard'
import { formatAuthTime } from '@shared/components/davmail/reauthUi'
import { useDavMailReauthStore } from '@shared/state/davmail-reauth'
import { useEnvStore } from '@shared/state/env'

await i18n.changeLanguage('zh-CN')

function health(overrides: Partial<DavMailHealthData>): DavMailHealthData {
  return {
    enabled: true,
    level: 'ok',
    last_probe_at: null,
    imap_reachable: true,
    smtp_reachable: true,
    consecutive_imap_failures: 0,
    consecutive_smtp_failures: 0,
    token_age_days: 0.01,
    token_mtime_iso: null,
    auth_expires_at: null,
    auth_days_left: null,
    throttle_events_5min: 0,
    last_oauth_error: null,
    last_oauth_error_at: null,
    uid_backfill_paused: false,
    ...overrides
  }
}

async function renderCard(data: DavMailHealthData): Promise<HTMLElement> {
  davmailHealthMock.mockResolvedValue(data)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <DavMailHealthCard />
    </QueryClientProvider>
  )
  return screen.findByTestId('davmail-auth-expiry')
}

function reauthButton(): HTMLElement {
  return screen.getByRole('button', { name: '重新认证' })
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useDavMailReauthStore.setState({ open: false })
})

describe('DavMailHealthCard — 登录到期格', () => {
  test('充裕（> 3 天）→ 约 N 天，不上警告色，按钮不突出', async () => {
    const cell = await renderCard(health({ auth_days_left: 26.6 }))
    expect(cell.textContent).toBe('登录约 26 天后过期')
    expect(cell.className).not.toMatch(/text-(warn|fail)/)
    expect(reauthButton().getAttribute('data-attention')).toBeNull()
  })

  test('≤ 3 天 → warning 色 + 按钮突出', async () => {
    const cell = await renderCard(health({ level: 'warning', auth_days_left: 2.8 }))
    expect(cell.textContent).toBe('登录约 2 天后过期')
    expect(cell.className).toContain('text-warn')
    expect(reauthButton().getAttribute('data-attention')).toBe('true')
  })

  test('≤ 0 → 已过期，critical 色 + 按钮突出', async () => {
    const cell = await renderCard(health({ level: 'critical', auth_days_left: -0.5 }))
    expect(cell.textContent).toBe('登录已过期')
    expect(cell.className).toContain('text-fail')
    expect(reauthButton().getAttribute('data-attention')).toBe('true')
  })

  test('到期时间悬停显示本地化的绝对时间，不露 ISO 原串', async () => {
    const iso = '2026-12-20T06:00:00+00:00'
    const cell = await renderCard(health({ auth_days_left: 6.2, auth_expires_at: iso }))
    expect(cell.getAttribute('title')).toBeNull()
    fireEvent.focus(screen.getByText('登录约 6 天后过期'))
    const tip = screen.getByRole('tooltip').textContent ?? ''
    expect(tip).toContain(`${formatAuthTime(iso, 'zh-CN')} 到期`)
    expect(tip).not.toContain('T06:00')
  })

  test('formatAuthTime：按本地时区格式化，跨年带年份，坏值返回 null', () => {
    const now = new Date('2026-06-01T00:00:00Z')
    expect(formatAuthTime(null, 'zh-CN', now)).toBeNull()
    expect(formatAuthTime('not-a-date', 'zh-CN', now)).toBeNull()
    expect(formatAuthTime('2026-12-20T06:00:00Z', 'en-US', now)).not.toMatch(/2026/)
    expect(formatAuthTime('2027-01-20T06:00:00Z', 'en-US', now)).toMatch(/2027/)
  })

  test('无记录（null）→ 说明怎么开始计时，不显示天数', async () => {
    const cell = await renderCard(health({ auth_days_left: null }))
    expect(cell.textContent).toBe('未记录（在 App 内重新认证一次后开始计时）')
    expect(cell.className).not.toMatch(/text-(warn|fail)/)
  })

  test('老 token 天数不再参与判断：90 天前刷新、无到期记录也不报红', async () => {
    const cell = await renderCard(health({ token_age_days: 89, auth_days_left: null }))
    expect(cell.className).not.toContain('text-fail')
    expect(screen.queryByText(/估剩余/)).toBeNull()
  })

  test('LOGIN 失败 → 按钮突出（到期还早也一样）', async () => {
    await renderCard(health({ auth_days_left: 20, imap_login_ok: false }))
    expect(reauthButton().getAttribute('data-attention')).toBe('true')
  })

  test('OAuth 错误横幅里的按钮也能打开弹窗', async () => {
    await renderCard(
      health({
        level: 'critical',
        auth_days_left: 20,
        last_oauth_error: 'AADSTS70043: The refresh token has expired',
        last_oauth_error_at: null
      })
    )
    expect(screen.queryByText(/O365Manual/)).toBeNull()
    // DavMail 日志原文不进正文，只能「复制详情」。
    expect(screen.queryByText(/AADSTS70043/)).toBeNull()
    expect(screen.getByRole('button', { name: '复制详情' })).toBeTruthy()
    const buttons = screen.getAllByRole('button', { name: '重新认证' })
    expect(buttons).toHaveLength(2)
    fireEvent.click(buttons[1])
    expect(useDavMailReauthStore.getState().open).toBe(true)
  })
})

function setBackend(backend: string): void {
  useEnvStore.setState({
    state: {
      status: 'ready',
      snapshot: {
        path: '/tmp/.env',
        exists: true,
        values: { MAILAGENT_BACKEND: backend },
        managedKeys: [],
        secretKeys: []
      }
    }
  })
}

function renderPending(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <DavMailHealthCard />
    </QueryClientProvider>
  )
}

describe('DavMailHealthCard — 还没读到数据', () => {
  afterEach(() => useEnvStore.setState({ state: { status: 'idle' } }))

  test('用 DavMail：读取中占位，失败说读不到并能重新加载', async () => {
    setBackend('davmail')
    let reject!: (error: Error) => void
    davmailHealthMock.mockImplementationOnce(() => new Promise((_resolve, rej) => (reject = rej)))
    davmailHealthMock.mockResolvedValue(health({}))
    renderPending()
    expect(screen.getByRole('status', { name: '加载中…' })).toBeTruthy()
    expect(screen.queryByText('正常')).toBeNull()

    reject(new Error('offline'))
    expect((await screen.findByRole('alert')).textContent).toContain('无法读取 DavMail 运行状态')
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByTestId('davmail-auth-expiry')).toBeTruthy()
  })

  test('不用 DavMail：读取中和读失败都不显示', async () => {
    setBackend('applescript')
    davmailHealthMock.mockRejectedValue(new Error('offline'))
    renderPending()
    expect(screen.queryByText('DavMail 邮件通道')).toBeNull()
    await vi.waitFor(() => expect(davmailHealthMock).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByText('DavMail 邮件通道')).toBeNull()
  })
})

describe('DavMailHealthCard — 文案', () => {
  const data = health({
    level: 'critical',
    imap_reachable: false,
    consecutive_imap_failures: 1,
    consecutive_smtp_failures: 2,
    throttle_events_5min: 4,
    uid_backfill_paused: true,
    last_oauth_error: 'AADSTS70043',
    token_mtime_iso: new Date(Date.now() - 7_200_000).toISOString()
  })

  test('中文：不出现硬编码英文，技术名只在聚焦后出现', async () => {
    await renderCard(data)
    const section = screen.getByRole('heading', { level: 2 }).closest('section')!
    expect(section.textContent).not.toMatch(
      /reachable|down|LOGIN|EWS|uid-mapper|token\.dat|Backend|:1143|:1025| ago/
    )
    expect(section.textContent).toContain('最近刷新：2 小时前')
    fireEvent.focus(screen.getByText('历史邮件编号补全已暂停'))
    expect(screen.getByRole('tooltip').textContent).toContain('补编号')
  })

  test('英文：没有中文残留，次数用单复数', async () => {
    await i18n.changeLanguage('en-US')
    try {
      await renderCard(data)
      const section = screen.getByRole('heading', { level: 2 }).closest('section')!
      expect(section.textContent).not.toMatch(/[\u4e00-\u9fff]/)
      expect(section.textContent).toContain('1 failure in a row')
      expect(section.textContent).toContain('2 failures in a row')
      expect(section.textContent).toContain('4 times')
    } finally {
      await i18n.changeLanguage('zh-CN')
    }
  })
})
