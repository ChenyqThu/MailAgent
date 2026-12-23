// @vitest-environment happy-dom
//
// task 08-20-perf-dashboards §2 —「看板信息升级」的三块新面：
//   1. 左列的系统健康（运维两页共用，只放「能回答要不要动手」的量）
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
const route = vi.hoisted(() => ({ pathname: '/admin/kanban' }))

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigateFn,
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) =>
    select({ location: route })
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
import { NAV_ENTRIES, navDomainPanelEntries } from '@shared/navigation/registry'
import { __resetNavShellForTest, domainPref, useNavShell } from '@shared/state/nav-shell'
import { useDavMailReauthStore } from '@shared/state/davmail-reauth'
import { OpsNav } from '../../src/shared/components/admin/OpsNav'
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

/** 左列和页面一起渲染，和运维这个主菜单打开时一样。 */
function renderOps(props: ComponentProps<typeof AdminPage> = {}): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(OpsNav, {
        rows: navDomainPanelEntries(NAV_ENTRIES, 'ops'),
        onEntryClick: vi.fn()
      }),
      createElement(AdminPage, props)
    )
  )
}

beforeEach(() => {
  route.pathname = '/admin/kanban'
  __resetNavShellForTest()
})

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
    // 卡里一个计数都不该有。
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

describe('系统健康 — 只放能回答「要不要动手」的量', () => {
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
    renderOps()

    // 🔴 每一项第一帧就在（占位），所以必须等到值落位再断言，否则断的是「—」。
    await waitFor(() => expect(screen.getByTestId('health-dead-letter').textContent).toContain('1'))
    const row = screen.getByTestId('system-health')
    // 🔴 判据是「最老那一档」：3 条全卡在 >30m，只给 "3" 看不出严重性。
    expect(screen.getByTestId('health-outbox').textContent).toContain('3 条 · 最久超过 30 分钟')
    expect(row.textContent).toContain('v41')
  })

  test('KOS 未启用入库 → 不出现 KOS 那一项（没开的机器不该多一个恒 0 的点）', async () => {
    primeQueries()
    statsFn.mockResolvedValue(stats())
    renderOps()

    await waitFor(() => expect(screen.getByTestId('system-health')).toBeTruthy())
    expect(screen.queryByTestId('health-kos-dead')).toBeNull()
  })

  test('KOS 入库开着 → dead 计数在场（全量口径）', async () => {
    primeQueries()
    kosStatsFn.mockResolvedValue({ enabled: true, gate: 'active', dead_count: 4 })
    statsFn.mockResolvedValue(stats())
    renderOps()

    await waitFor(() => expect(screen.queryByTestId('health-kos-dead')).not.toBeNull())
    expect(screen.getByTestId('health-kos-dead').textContent).toContain('4')
  })

  test('KOS 状态读失败 → 格子不消失，说没读到，点开去入库区重新加载', async () => {
    primeQueries()
    kosStatsFn.mockRejectedValue(new Error('E_CLI_FAILED'))
    statsFn.mockResolvedValue(stats())
    renderOps()

    const cell = await screen.findByTestId('health-kos-dead')
    expect(cell.textContent).toContain(i18n.t('admin.healthRow.readFailed'))
    expect(cell.textContent).not.toContain('E_CLI_FAILED')
    fireEvent.click(cell)
    expect(navigateFn).toHaveBeenCalledWith({ to: '/admin/llm', search: { focus: 'kos' } })
  })
})

describe('系统健康的每一项能点到对应小节', () => {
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
    renderOps()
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

  test('正常的项也能点，去对应的小节；没有对应小节的不是按钮', async () => {
    statsFn.mockResolvedValue({
      ...stats(),
      sync_store: { ...stats().sync_store, by_status: { synced: 11, dead_letter: 0 } }
    })
    renderOps()
    await waitFor(() => expect(screen.getByTestId('health-dead-letter').textContent).toContain('0'))
    fireEvent.click(screen.getByRole('button', { name: '没写进 Notion：0，点击查看' }))
    expect(scrolled).toHaveBeenLastCalledWith('deadLetter')
    fireEvent.click(screen.getByTestId('health-backend'))
    expect(scrolled).toHaveBeenLastCalledWith('database')
    // 告警都来自 DavMail；没启用 DavMail 时没有地方可去。
    expect(screen.getByTestId('health-alerts').tagName).toBe('DIV')
  })

  test('已经在这一页，再点同一项会再滚一次', async () => {
    renderOps()
    const cell = await screen.findByRole('button', { name: '没写进 Notion：1，点击处理' })
    fireEvent.click(cell)
    fireEvent.click(cell)
    expect(scrolled).toHaveBeenCalledTimes(2)
    expect(navigateFn).not.toHaveBeenCalled()
  })

  test('在 AI 用量页：点同步那边的项先换页，带上要滚到的小节', async () => {
    route.pathname = '/admin/llm'
    davmailHealthFn.mockResolvedValue({ ...davmail, auth_days_left: 20 })
    renderOps()
    fireEvent.click(await screen.findByRole('button', { name: '没写进 Notion：1，点击处理' }))
    expect(navigateFn).toHaveBeenLastCalledWith({
      to: '/admin/kanban',
      search: { focus: 'deadLetter' }
    })
    fireEvent.click(await screen.findByTestId('health-davmail'))
    expect(navigateFn).toHaveBeenLastCalledWith({
      to: '/admin/kanban',
      search: { focus: 'davmail' }
    })
    expect(scrolled).not.toHaveBeenCalled()
  })

  test('同步状态那一行有圆点并能读出来，只在它的项需要处理时出现', async () => {
    kosStatsFn.mockResolvedValue({ enabled: true, gate: 'active', dead_count: 4 })
    renderOps()
    await screen.findByRole('button', { name: '没写进 Notion：1，点击处理' })
    const nav = screen.getByRole('navigation', { name: '运维' })
    expect(within(nav).getByRole('img', { name: '有需要处理的项' })).toBeTruthy()
    cleanup()

    // 只剩知识大脑入库需要处理：那是 AI 用量页的事。
    statsFn.mockResolvedValue({
      ...stats(),
      sync_store: { ...stats().sync_store, by_status: { synced: 11, dead_letter: 0 } }
    })
    renderOps()
    await screen.findByRole('button', { name: /^知识大脑入库：4 封需处理/ })
    await waitFor(() => expect(screen.getByTestId('health-dead-letter').textContent).toContain('0'))
    expect(screen.queryByRole('img', { name: '有需要处理的项' })).toBeNull()
  })

  test('标题旁的总状态和左列同一份判断：有要处理的写几项，都正常才写「正常」', async () => {
    davmailHealthFn.mockResolvedValue(davmail)
    renderPage()
    // 数据库本身是好的，但 DavMail 连不上、还有一封没写进 Notion。
    expect((await screen.findByText('2 项需要处理')).closest('.text-fail')).not.toBeNull()
    expect(screen.queryByRole('button', { name: '2 项需要处理' })).toBeNull()
    cleanup()

    davmailHealthFn.mockResolvedValue({ enabled: false })
    statsFn.mockResolvedValue({
      ...stats({ _source: 'live_query', by_status: {}, by_target: {}, age_buckets: {} }),
      sync_store: { ...stats().sync_store, by_status: { synced: 11 } }
    })
    renderPage()
    const header = (await screen.findByRole('heading', { level: 1 })).closest('header')!
    await waitFor(() => expect(within(header).getByText('正常')).toBeTruthy())
    cleanup()

    // 左列各项都正常，但本页的明细没读到。
    deadLetterListFn.mockReset()
    deadLetterListFn.mockRejectedValue(new Error('boom'))
    renderPage()
    await screen.findByText(/没读到：/)
    expect(
      within(screen.getByRole('heading', { level: 1 }).closest('header')!).queryByText('正常')
    ).toBeNull()
  })

  test('缺表也算需要处理，左列说出缺几张', async () => {
    healthFn.mockResolvedValue({
      db_accessible: true,
      db_version: 41,
      db_version_expected: 41,
      schema_ok: false,
      tables_present: [],
      tables_missing: ['email_body', 'email_outbox'],
      healthy: false,
      notes: []
    })
    renderOps()
    fireEvent.focus(await screen.findByRole('button', { name: '数据库版本：v41，点击处理' }))
    expect(screen.getByRole('tooltip').textContent).toBe('应为 v41、缺少 2 张表')
  })

  test('左列收起时总状态是按钮，点了展开左列', async () => {
    act(() => {
      useNavShell.setState({ domain: 'ops' })
      useNavShell.getState().setCollapsed('ops', true)
    })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: '1 项需要处理' }))
    expect(domainPref(useNavShell.getState().prefs, 'ops').collapsed).toBe(false)
  })

  test('DavMail：端口不通滚到小节并说明原因，登录问题直接开重新认证', async () => {
    davmailHealthFn.mockResolvedValue(davmail)
    renderOps()
    fireEvent.click(await screen.findByRole('button', { name: /^DavMail 邮件通道：需要处理/ }))
    expect(scrolled).toHaveBeenCalledWith('davmail')
    expect(useDavMailReauthStore.getState().open).toBe(false)
    cleanup()

    davmailHealthFn.mockResolvedValue({ ...davmail, auth_days_left: -1 })
    renderOps()
    fireEvent.click(await screen.findByRole('button', { name: /^DavMail 邮件通道：需要处理/ }))
    expect(useDavMailReauthStore.getState().open).toBe(true)
  })

  test('KOS 积压去用量看板', async () => {
    kosStatsFn.mockResolvedValue({ enabled: true, gate: 'active', dead_count: 4 })
    renderOps()
    fireEvent.click(await screen.findByRole('button', { name: /^知识大脑入库：4 封需处理/ }))
    expect(navigateFn).toHaveBeenCalledWith({ to: '/admin/llm', search: { focus: 'kos' } })
  })

  test('等待回写卡住时，点了滚到派发队列', async () => {
    primeQueries()
    statsFn.mockResolvedValue(
      stats({
        _source: 'live_query',
        by_status: { pending: 2 },
        age_buckets: { lt_1m: 0, lt_5m: 0, lt_30m: 0, gt_30m: 2 }
      })
    )
    renderOps()
    fireEvent.click(
      await screen.findByRole('button', { name: /^等待回写：2 条 · 最久超过 30 分钟/ })
    )
    expect(scrolled).toHaveBeenCalledWith('outbox')
  })

  test('严重告警大于 0 时，点了去 DavMail 小节（告警都来自 DavMail 状态）', async () => {
    davmailHealthFn.mockResolvedValue({ ...davmail, level: 'ok', imap_reachable: true })
    systemAlertsFn.mockResolvedValue({
      alerts: [],
      critical_count: 2,
      warning_count: 0,
      generated_at: ''
    })
    renderOps()
    fireEvent.click(await screen.findByRole('button', { name: /^严重告警：2/ }))
    expect(scrolled).toHaveBeenCalledWith('davmail')
  })

  test('带 focus 进来：数据落定后展开并滚动一次', async () => {
    renderOps({ focus: 'deadLetter' })
    expect(await screen.findByText('失败邮件 1')).toBeTruthy()
    await waitFor(() => expect(scrolled).toHaveBeenCalledWith('deadLetter'))
    expect(scrolled).toHaveBeenCalledTimes(1)
  })

  test('说明用悬停提示显示，键盘聚焦也能看到', async () => {
    renderOps()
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
    renderOps()
    expect(await screen.findByText('没能取到邮件内容')).toBeTruthy()
    expect(screen.queryByText('fetch_failed')).toBeNull()
    expect(screen.queryByText('brand_new')).toBeNull()
    expect(screen.getByTitle('brand_new').textContent).toBe(i18n.t('common.unknownValue'))
  })
})
