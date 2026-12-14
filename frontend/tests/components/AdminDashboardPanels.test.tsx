// @vitest-environment happy-dom
//
// task 08-20-perf-dashboards §2 —「看板信息升级」的三块新面：
//   1. 顶部健康状态行（两个看板共用，只放「能回答要不要动手」的量）
//   2. 派发队列 (outbox) 卡 —— 数据一直在 admin stats 的返回体里，此前前端类型
//      没声明 → 队列积压在 UI 上完全不可见
//   3. 死信区改「计数 + 展开」—— 正常态 0 条，不该让一张 50 行的表铺满首屏
//
// 🔴 outbox 的 `age_buckets` 只统计 **pending** 行；`by_target` 不含 done。测的是
// 「最老那一档决定颜色」这条判据：3 条卡了半小时比 30 条刚进队列糟得多，只给条数
// 看不出来。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, type ComponentProps } from 'react'

import type { AdminStatsData, DeadLetterItem } from '../../src/shared/api/types'

const healthFn = vi.fn()
const statsFn = vi.fn()
const deadLetterListFn = vi.fn()
const systemAlertsFn = vi.fn()
const kosStatsFn = vi.fn()
const davmailHealthFn = vi.fn()
const navigateFn = vi.fn()

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigateFn
}))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    admin: {
      health: healthFn,
      stats: statsFn,
      deadLetterList: deadLetterListFn,
      deadLetterRetry: vi.fn(),
      deadLetterDelete: vi.fn(),
      davmailHealth: davmailHealthFn,
      systemAlerts: systemAlertsFn
    },
    kos: { stats: kosStatsFn }
  })
}))

import i18n from '@shared/i18n'
import { qk } from '@shared/lib/queryKeys'
import { useDavMailReauthStore } from '@shared/state/davmail-reauth'
import { AdminPage } from '../../src/shared/components/admin/AdminPage'

await i18n.changeLanguage('zh-CN')

function stats(outbox?: AdminStatsData['outbox']): AdminStatsData {
  return {
    sync_store: {
      total_emails: 12,
      by_status: { synced: 11, dead_letter: 1 },
      by_mailbox: { 收件箱: 12 },
      failure_queue: 0,
      last_max_row_id: 99,
      last_sync_time: null,
      db_size_mb: 1,
      db_size_bytes: 1024
    },
    ...(outbox ? { outbox } : {})
  }
}

function deadLetterRow(id: number): DeadLetterItem {
  return {
    internal_id: id,
    mailbox: '收件箱',
    subject: `失败邮件 ${id}`,
    sender: 'a@example.test',
    date_received: null,
    retry_count: 5,
    sync_status: 'dead_letter',
    sync_error: 'boom',
    updated_at: Date.now() / 1000 - 120
  }
}

function renderPage(props: ComponentProps<typeof AdminPage> = {}): QueryClient {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(createElement(QueryClientProvider, { client: qc }, createElement(AdminPage, props)))
  return qc
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function primeQueries(): void {
  healthFn.mockResolvedValue({
    db_accessible: true,
    db_version: 41,
    db_version_expected: 41,
    schema_ok: true,
    tables_present: ['email_metadata'],
    tables_missing: [],
    healthy: true,
    notes: []
  })
  systemAlertsFn.mockResolvedValue({
    alerts: [],
    critical_count: 0,
    warning_count: 0,
    generated_at: ''
  })
  kosStatsFn.mockResolvedValue({ enabled: false, gate: 'flag_off' })
  deadLetterListFn.mockResolvedValue([])
  davmailHealthFn.mockResolvedValue({ enabled: false })
}

describe('AdminPage — 派发队列 (outbox) 卡', () => {
  test('渲染 by_status / by_target / age_buckets 三段', async () => {
    primeQueries()
    statsFn.mockResolvedValue(
      stats({
        _source: 'live_query',
        total: 40,
        by_status: { pending: 3, processing: 1, failed: 2, dead_letter: 0, done: 34 },
        by_target: { mailapp: 4, notion: 2 },
        age_buckets: { lt_1m: 1, lt_5m: 1, lt_30m: 0, gt_30m: 1 }
      })
    )
    renderPage()

    const card = await waitFor(() => screen.getByTestId('admin-outbox'))
    // 派发目标用产品里的叫法，不显示内部代号。
    expect(card.textContent).toContain('邮箱')
    expect(card.textContent).not.toContain('mailapp')
    expect(card.textContent).toContain('Notion')
    // 年龄四档全在（含 0 的档也要在：缺档 = 读者以为没这个区间）。
    expect(card.textContent).toContain('超过 30 分钟')
    expect(card.textContent).toContain('1 分钟内')
  })

  test('_source=error → 说「读取失败」而不是画一排 0（0 会被当成队列是空的）', async () => {
    primeQueries()
    statsFn.mockResolvedValue(
      stats({ _source: 'error', _error: 'OperationalError: no such table: email_outbox' })
    )
    renderPage()

    const card = await waitFor(() => screen.getByTestId('admin-outbox'))
    expect(card.textContent).toContain('读取失败')
    // 原始报错只进「复制详情」。
    expect(card.textContent).not.toContain('no such table')
    expect(within(card).getByRole('button', { name: i18n.t('common.copyDetails') })).toBeTruthy()
    // 卡里一个计数都不该有（「待派发」这个词在顶部健康行也出现，所以限定在卡内）。
    expect(within(card).queryByText(i18n.t('admin.outbox.pending'))).toBeNull()
  })

  test('返回体没有 outbox 段（老后端）→ 整块不渲染', async () => {
    primeQueries()
    statsFn.mockResolvedValue(stats())
    renderPage()

    await waitFor(() => expect(screen.getAllByText('v41').length).toBeGreaterThan(0))
    expect(screen.queryByTestId('admin-outbox')).toBeNull()
  })
})

describe('AdminPage — 死信「计数 + 展开」', () => {
  test('默认收起：给计数不给 50 行表格', async () => {
    primeQueries()
    statsFn.mockResolvedValue(stats())
    deadLetterListFn.mockResolvedValue([deadLetterRow(1), deadLetterRow(2)])
    renderPage()

    await waitFor(() => expect(screen.getByTestId('dead-letter-toggle')).toBeTruthy())
    // 明细行不在 DOM 里（不是 display:none —— 收起就不该渲染 50 行）。
    expect(screen.queryByText('失败邮件 1')).toBeNull()
    expect(screen.getByTestId('dead-letter-toggle').getAttribute('aria-expanded')).toBe('false')
  })

  test('点开 → 表格与 retry/delete 交互原样在场', async () => {
    primeQueries()
    statsFn.mockResolvedValue(stats())
    deadLetterListFn.mockResolvedValue([deadLetterRow(1), deadLetterRow(2)])
    renderPage()

    const toggle = await waitFor(() => screen.getByTestId('dead-letter-toggle'))
    fireEvent.click(toggle)

    expect(screen.getByText('失败邮件 1')).toBeTruthy()
    expect(screen.getByText('失败邮件 2')).toBeTruthy()
    // 按 role 取而不是按文案取：「重试」同时是表头列名 admin.col.retries。
    expect(screen.getAllByRole('button', { name: i18n.t('admin.retry') }).length).toBe(2)
  })

  test('错误列写人话分类，后端原文只进「复制详情」', async () => {
    primeQueries()
    statsFn.mockResolvedValue(stats())
    deadLetterListFn.mockResolvedValue([
      { ...deadLetterRow(1), sync_error: 'httpx.ConnectError: [Errno 61] Connection refused' },
      { ...deadLetterRow(2), sync_error: 'APIResponseError: Title is not a property that exists.' }
    ])
    renderPage()

    fireEvent.click(await waitFor(() => screen.getByTestId('dead-letter-toggle')))
    expect(screen.getByText('连不上 Notion')).toBeTruthy()
    expect(screen.getByText('数据库字段和邮件对不上')).toBeTruthy()
    expect(screen.queryByText(/ConnectError|is not a property/)).toBeNull()
    expect(screen.getAllByRole('button', { name: '复制详情' })).toHaveLength(2)
  })

  test('0 条时不出现展开按钮（没有可展开的东西）', async () => {
    primeQueries()
    statsFn.mockResolvedValue(stats())
    renderPage()

    await waitFor(() => expect(screen.getByText(i18n.t('admin.noDeadLetter'))).toBeTruthy())
    expect(screen.queryByTestId('dead-letter-toggle')).toBeNull()
  })

  // 🔴 后台不可达时绝不能说「无死信邮件」：用户正是觉得出问题才来看这页。
  test('读失败 → 说「无法读取」+ 重新加载，不显示绿色的「无死信邮件」；重试成功后才落真空态', async () => {
    primeQueries()
    statsFn.mockResolvedValue(stats())
    deadLetterListFn.mockReset()
    deadLetterListFn.mockRejectedValueOnce(
      Object.assign(new Error('fetch failed'), { code: 'E_NETWORK' })
    )
    deadLetterListFn.mockResolvedValueOnce([])
    renderPage()

    await waitFor(() => expect(screen.getByText(i18n.t('admin.deadLetterLoadError'))).toBeTruthy())
    expect(screen.queryByText(i18n.t('admin.noDeadLetter'))).toBeNull()
    const heading = screen.getByText(i18n.t('admin.deadLetter'), { selector: 'h2' })
    expect(heading.textContent).toContain('—')
    expect(heading.querySelector('svg.text-ok')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.reload') }))
    await waitFor(() => expect(screen.getByText(i18n.t('admin.noDeadLetter'))).toBeTruthy())
  })

  // 上次读到的是空表、这次刷新失败：旧的「0 条」不能再当成「没有死信」报绿。
  test('先读到空表、刷新再失败 → 不再显示绿色的「无死信邮件」，计数为「—」', async () => {
    primeQueries()
    statsFn.mockResolvedValue(stats())
    deadLetterListFn.mockReset()
    deadLetterListFn.mockResolvedValueOnce([])
    deadLetterListFn.mockRejectedValueOnce(
      Object.assign(new Error('fetch failed'), { code: 'E_NETWORK' })
    )
    const qc = renderPage()

    await waitFor(() => expect(screen.getByText(i18n.t('admin.noDeadLetter'))).toBeTruthy())
    await act(() => qc.refetchQueries({ queryKey: qk.admin.deadLetter() }))

    await waitFor(() => expect(screen.getByText(i18n.t('admin.deadLetterLoadError'))).toBeTruthy())
    expect(screen.queryByText(i18n.t('admin.noDeadLetter'))).toBeNull()
    const heading = screen.getByText(i18n.t('admin.deadLetter'), { selector: 'h2' })
    expect(heading.textContent).toContain('—')
    expect(heading.closest('section')?.querySelector('svg.text-ok')).toBeNull()
  })

  test('健康明细与同步统计读失败 → 各自说「无法读取」，不是整块消失', async () => {
    primeQueries()
    healthFn.mockReset()
    healthFn.mockRejectedValue(Object.assign(new Error('fetch failed'), { code: 'E_NETWORK' }))
    statsFn.mockRejectedValue(Object.assign(new Error('fetch failed'), { code: 'E_NETWORK' }))
    renderPage()

    await waitFor(() => expect(screen.getByText(i18n.t('admin.healthLoadError'))).toBeTruthy())
    expect(screen.getByText(i18n.t('admin.statsLoadError'))).toBeTruthy()
  })
})

describe('SystemHealthRow — 只放能回答「要不要动手」的量', () => {
  test('死信 / outbox 待派发带最老年龄档 / 严重告警各占一格', async () => {
    primeQueries()
    statsFn.mockResolvedValue(
      stats({
        _source: 'live_query',
        by_status: { pending: 3 },
        // 2 条刚进队列 + 1 条卡了半小时：要的是**最老**那一档，不是最多那一档、
        // 也不是从新往老数到的第一档。
        age_buckets: { lt_1m: 2, lt_5m: 0, lt_30m: 0, gt_30m: 1 }
      })
    )
    renderPage()

    // 🔴 状态行本身第一帧就在（占位），所以必须等到值落位再断言，否则断的是「—」。
    await waitFor(() => expect(screen.getByTestId('health-dead-letter').textContent).toContain('1'))
    const row = screen.getByTestId('system-health-row')
    // 🔴 判据是「最老那一档」：3 条全卡在 >30m，只给 "3" 看不出严重性。
    expect(screen.getByTestId('health-outbox').textContent).toContain('3 条 · 最久超过 30 分钟')
    expect(row.textContent).toContain('v41')
  })

  test('KOS 未启用入库 → 不出现 KOS 那一格（没开的机器不该多一个恒 0 的点）', async () => {
    primeQueries()
    statsFn.mockResolvedValue(stats())
    renderPage()

    await waitFor(() => expect(screen.getByTestId('system-health-row')).toBeTruthy())
    expect(screen.queryByTestId('health-kos-dead')).toBeNull()
  })

  test('KOS 入库开着 → dead 计数在场（全量口径）', async () => {
    primeQueries()
    kosStatsFn.mockResolvedValue({ enabled: true, gate: 'active', dead_count: 4 })
    statsFn.mockResolvedValue(stats())
    renderPage()

    await waitFor(() => expect(screen.queryByTestId('health-kos-dead')).not.toBeNull())
    expect(screen.getByTestId('health-kos-dead').textContent).toContain('4')
  })

  test('KOS 状态读失败 → 格子不消失，说没读到，点开去入库区重新加载', async () => {
    primeQueries()
    kosStatsFn.mockRejectedValue(new Error('E_CLI_FAILED'))
    statsFn.mockResolvedValue(stats())
    renderPage()

    const cell = await screen.findByTestId('health-kos-dead')
    expect(cell.textContent).toContain(i18n.t('admin.healthRow.readFailed'))
    expect(cell.textContent).not.toContain('E_CLI_FAILED')
    fireEvent.click(cell)
    expect(navigateFn).toHaveBeenCalledWith({ to: '/admin/llm', search: { focus: 'kos' } })
  })
})

describe('AdminPage — 健康行的格子能点到对应区块', () => {
  const davmail = {
    enabled: true,
    level: 'critical',
    last_probe_at: null,
    imap_reachable: false,
    smtp_reachable: true,
    consecutive_imap_failures: 3,
    consecutive_smtp_failures: 0,
    token_age_days: 1,
    token_mtime_iso: null,
    auth_days_left: 20,
    throttle_events_5min: 0,
    last_oauth_error: null,
    last_oauth_error_at: null,
    uid_backfill_paused: false
  }
  const scrolled = vi.fn()

  beforeEach(() => {
    primeQueries()
    statsFn.mockResolvedValue(stats())
    deadLetterListFn.mockResolvedValue([deadLetterRow(1)])
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled(this.getAttribute('data-section'))
    }
    useDavMailReauthStore.setState({ open: false })
  })

  test('死信：先展开明细再滚动过去，焦点到标题', async () => {
    renderPage()
    const cell = await screen.findByRole('button', { name: '没写进 Notion：1，点击处理' })
    await screen.findByTestId('dead-letter-toggle')
    // 没展开就滚，页面不够长，明细会落在屏幕外。
    let expandedWhenScrolled = false
    scrolled.mockImplementationOnce(() => {
      expandedWhenScrolled = screen.queryByText('失败邮件 1') !== null
    })
    fireEvent.click(cell)
    expect(scrolled).toHaveBeenCalledWith('deadLetter')
    expect(expandedWhenScrolled).toBe(true)
    expect(document.activeElement?.tagName).toBe('H2')
    expect(document.activeElement?.textContent).toContain('没写进 Notion 的邮件')
  })

  test('没有问题的格子不是按钮', async () => {
    statsFn.mockResolvedValue({
      ...stats(),
      sync_store: { ...stats().sync_store, by_status: { synced: 11, dead_letter: 0 } }
    })
    renderPage()
    await waitFor(() => expect(screen.getByTestId('health-dead-letter').textContent).toContain('0'))
    expect(screen.getByTestId('health-dead-letter').tagName).toBe('DIV')
    expect(screen.getByTestId('health-backend').tagName).toBe('DIV')
  })

  test('DavMail：端口不通滚到卡片，登录问题直接开重新认证', async () => {
    davmailHealthFn.mockResolvedValue(davmail)
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /^DavMail 邮件通道：严重/ }))
    expect(scrolled).toHaveBeenCalledWith('davmail')
    expect(useDavMailReauthStore.getState().open).toBe(false)
    cleanup()

    davmailHealthFn.mockResolvedValue({ ...davmail, auth_days_left: -1 })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /^DavMail 邮件通道：严重/ }))
    expect(useDavMailReauthStore.getState().open).toBe(true)
  })

  test('KOS 积压去用量看板', async () => {
    kosStatsFn.mockResolvedValue({ enabled: true, gate: 'active', dead_count: 4 })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /^知识大脑入库需处理：4/ }))
    expect(navigateFn).toHaveBeenCalledWith({ to: '/admin/llm', search: { focus: 'kos' } })
  })

  test('派发队列卡住时格子能点，滚到派发队列卡', async () => {
    primeQueries()
    statsFn.mockResolvedValue(
      stats({
        _source: 'live_query',
        by_status: { pending: 2 },
        age_buckets: { lt_1m: 0, lt_5m: 0, lt_30m: 0, gt_30m: 2 }
      })
    )
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /^待派发/ }))
    expect(scrolled).toHaveBeenCalledWith('outbox')
  })

  test('严重告警大于 0 时能点，去 DavMail 卡（告警都来自 DavMail 状态）', async () => {
    davmailHealthFn.mockResolvedValue({ ...davmail, level: 'ok', imap_reachable: true })
    systemAlertsFn.mockResolvedValue({
      alerts: [],
      critical_count: 2,
      warning_count: 0,
      generated_at: ''
    })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /^严重告警：2/ }))
    expect(scrolled).toHaveBeenCalledWith('davmail')
  })

  test('带 focus 进来：数据落定后展开并滚动一次', async () => {
    renderPage({ focus: 'deadLetter' })
    expect(await screen.findByText('失败邮件 1')).toBeTruthy()
    await waitFor(() => expect(scrolled).toHaveBeenCalledWith('deadLetter'))
    expect(scrolled).toHaveBeenCalledTimes(1)
  })

  test('说明用悬停提示显示，键盘聚焦也能看到', async () => {
    renderPage()
    fireEvent.focus(await screen.findByTestId('health-db-version'))
    expect(screen.getByRole('tooltip').textContent).toBe('应为 v41')
  })

  test('状态分布显示能看懂的状态名，没见过的状态显示通用说法、原值放悬停说明', async () => {
    statsFn.mockResolvedValue({
      ...stats(),
      sync_store: {
        ...stats().sync_store,
        by_status: { synced: 11, fetch_failed: 2, brand_new: 1 }
      }
    })
    renderPage()
    expect(await screen.findByText('没能取到邮件内容')).toBeTruthy()
    expect(screen.queryByText('fetch_failed')).toBeNull()
    expect(screen.queryByText('brand_new')).toBeNull()
    expect(screen.getByTitle('brand_new').textContent).toBe(i18n.t('common.unknownValue'))
  })
})
