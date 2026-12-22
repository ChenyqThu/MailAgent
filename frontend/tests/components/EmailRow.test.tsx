// @vitest-environment happy-dom

// DESIGN.md §5.1 + REVIEW-LOG C-08 Sprint 1 spot-check carry-over: EmailRow
// is one of the five core components that need a light/dark visual sanity
// check. We snapshot 8 combinations (dark × light × selected × unread ×
// failed) so a regression to any token swap is caught in CI.
//
// Sprint 12.5 — EmailRow now uses `useQueryClient` for invalidating the
// list after flag/archive writes, so every render needs a
// QueryClientProvider in the tree.

import { afterEach, describe, expect, test, beforeEach, vi } from 'vitest'
import { act, render, cleanup, fireEvent, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import { useBatch } from '@shared/state/batch'
import { usePinned } from '@shared/state/pinned'
import { useTabWorkspace } from '@shared/state/tab-workspace'
import { EmailRow } from '../../src/shared/components/email/EmailRow'
import type { EnrichedEmailMeta } from '../../src/shared/api/types'

// EmailRow renders i18n aria-labels (toolbar.toggleFlag, emailRow.togglePin/important/
// archive/…) + the NEW chip. The stored combo snapshots + the isNew assertion
// are en-US ("Flag" / "NEW"). Init i18n to en-US so t() returns real
// strings instead of raw keys (same pattern as EmailDetail/ChatSidebar tests,
// which call i18n.changeLanguage at module top-level). Without this every
// aria-label renders as its key and the 8 snapshots + NEW chip mismatch.
await i18n.changeLanguage('en-US')

function makeEmail(over: Partial<EnrichedEmailMeta> = {}): EnrichedEmailMeta {
  return {
    internal_id: 101,
    message_id: '<msg-101@example.com>',
    thread_id: 'thread-A',
    subject: 'redis timeout debug session',
    sender: 'alice@example.com',
    sender_name: 'Alice',
    date_received: '2026-05-15T09:00:00+08:00',
    mailbox: '收件箱',
    is_read: true,
    is_flagged: false,
    sync_status: 'synced',
    notion_page_id: null,
    notion_url: null,
    snippet: 'Hey, the redis client keeps timing out after 5s.',
    lang: 'en',
    ai_priority: 'critical',
    ai_action: '需要回复',
    ai_category: null,
    attach_count: 2,
    // v9 — 邮件原生 Importance 头部归一化。默认 true 保留 base fixture 的
    // 「critical priority + ❗ 重要」语义；测试要 cover 非重要场景就 override。
    is_important: true,
    processing_status: null,
    ...over
  }
}

function renderRow(props: {
  email: EnrichedEmailMeta
  selected: boolean
  isNew?: boolean
  showAddress?: boolean
  threadHead?: { memberIds: number[]; aggFlagged: boolean }
}): ReturnType<typeof render> {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } }
  })
  return render(
    <QueryClientProvider client={qc}>
      <EmailRow {...props} onSelect={() => {}} />
    </QueryClientProvider>
  )
}

function applyTheme(theme: 'dark' | 'light'): void {
  const html = document.documentElement
  html.setAttribute('data-theme', theme)
  html.classList.toggle('dark', theme === 'dark')
}

beforeEach(() => {
  cleanup()
  applyTheme('dark')
  // 时间列今年和往年的写法不同，日期固定住。
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-01T12:00:00+08:00') })
})
afterEach(() => void vi.useRealTimers())

describe('EmailRow — 8 combo render snapshots (DESIGN.md §5.1)', () => {
  const themes = ['dark', 'light'] as const
  const variants: Array<{ name: string; selected: boolean; unread: boolean; failed: boolean }> = [
    { name: 'selected-unread-normal', selected: true, unread: true, failed: false },
    { name: 'selected-read-normal', selected: true, unread: false, failed: false },
    { name: 'unselected-unread-failed', selected: false, unread: true, failed: true },
    { name: 'unselected-read-normal', selected: false, unread: false, failed: false }
  ]

  for (const theme of themes) {
    for (const v of variants) {
      test(`${theme} · ${v.name}`, () => {
        applyTheme(theme)
        const email = makeEmail({
          is_read: !v.unread,
          sync_status: v.failed ? 'failed' : 'synced'
        })
        const { container } = renderRow({ email, selected: v.selected })
        // Drill past the wrapper div + QueryClientProvider so the snapshot
        // is just the <article>.
        const article = container.querySelector('article.email-row')
        expect(article).not.toBeNull()
        expect(article).toMatchSnapshot()
      })
    }
  }
})

describe('EmailRow — semantic behaviour', () => {
  test('旗标按钮的读屏标签说明下一步动作', () => {
    const labelFor = (over: Partial<EnrichedEmailMeta>): string | null | undefined => {
      cleanup()
      return renderRow({ email: makeEmail(over), selected: false })
        .container.querySelector('.ricon-flag')
        ?.getAttribute('aria-label')
    }
    expect(labelFor({})).toBe('Flag')
    expect(labelFor({ is_flagged: true })).toBe('Mark as done')
    expect(labelFor({ processing_status: '已完成' })).toBe('Clear done')
  })

  test('旗标、置顶和线程折叠悬停有说明和键位；线程折叠按钮说明有几封', () => {
    const qc = new QueryClient()
    const row = (expanded: boolean, selected = true): React.ReactElement => (
      <QueryClientProvider client={qc}>
        <EmailRow
          email={makeEmail()}
          selected={selected}
          threadChevron={{ isHead: true, expanded, count: 3 }}
          onSelect={() => {}}
        />
      </QueryClientProvider>
    )
    const { container, rerender } = render(row(false))
    fireEvent.mouseEnter(container.querySelector('.ricon-flag')!.parentElement!)
    expect(screen.getByRole('tooltip').textContent).toBe('FlagS')
    fireEvent.mouseEnter(container.querySelector('.ricon-pin')!.parentElement!)
    expect(screen.getAllByRole('tooltip').some((tip) => tip.textContent === 'PinP')).toBe(true)
    fireEvent.mouseEnter(container.querySelector('.thread-chevron-btn')!)
    expect(
      screen.getAllByRole('tooltip').some((tip) => tip.textContent === 'Expand thread (3 messages)→ / ←')
    ).toBe(true)
    expect(screen.getByRole('button', { name: 'Expand thread (3 messages)' })).toBeTruthy()
    rerender(row(true))
    expect(screen.getByRole('button', { name: 'Collapse thread' })).toBeTruthy()
  })

  test('不是按键作用对象的行：图标悬停只有说明，不标 S / P / → ←', () => {
    const qc = new QueryClient()
    const { container } = render(
      <QueryClientProvider client={qc}>
        <EmailRow
          email={makeEmail()}
          selected={false}
          threadChevron={{ isHead: true, expanded: false, count: 3 }}
          onSelect={() => {}}
        />
      </QueryClientProvider>
    )
    fireEvent.mouseEnter(container.querySelector('.ricon-flag')!.parentElement!)
    expect(screen.getByRole('tooltip').textContent).toBe('Flag')
    fireEvent.mouseEnter(container.querySelector('.ricon-pin')!.parentElement!)
    expect(screen.getAllByRole('tooltip').some((tip) => tip.textContent === 'Pin')).toBe(true)
    fireEvent.mouseEnter(container.querySelector('.thread-chevron-btn')!)
    expect(
      screen
        .getAllByRole('tooltip')
        .some((tip) => tip.textContent === 'Expand thread (3 messages)')
    ).toBe(true)
  })

  test('批量模式下，读屏能听到这一行选没选中', () => {
    const { container } = renderRow({ email: makeEmail(), selected: false })
    const row = container.querySelector('article')
    expect(row?.getAttribute('aria-pressed')).toBeNull()
    act(() => useBatch.getState().enter())
    expect(row?.getAttribute('aria-pressed')).toBe('false')
    act(() => useBatch.getState().toggle(101))
    expect(row?.getAttribute('aria-pressed')).toBe('true')
    act(() => useBatch.getState().exit())
  })

  test('⇧ 点击延伸批量选择，不打开邮件，也不选中行里的文字', () => {
    const extended: number[] = []
    const opened: number[] = []
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <EmailRow
          email={makeEmail()}
          selected={false}
          onSelect={() => opened.push(101)}
          onExtendSelection={(id) => extended.push(id)}
        />
      </QueryClientProvider>
    )
    const row = container.querySelector('article')!
    // fireEvent 返回 false = 默认行为（浏览器扩选文字）被拦下；普通点击不受影响。
    expect(fireEvent.mouseDown(row)).toBe(true)
    expect(fireEvent.mouseDown(row, { shiftKey: true })).toBe(false)
    expect(document.activeElement).toBe(row)
    fireEvent.click(row, { shiftKey: true })
    expect([extended, opened]).toEqual([[101], []])
  })

  test('double-click does not retain; context menu retains the same tab without duplicates', async () => {
    useTabWorkspace.setState({ tabs: [], domain: 'mail', selected: {}, emailOpenInNewTab: false })
    useTabWorkspace.getState().browseTab('email', 101)
    const { container } = renderRow({ email: makeEmail(), selected: true })
    const row = container.querySelector('article')
    if (!row) throw new Error('Missing email row')
    fireEvent.doubleClick(row)
    expect(useTabWorkspace.getState().tabs[0].pinned).toBe(false)
    fireEvent.contextMenu(row)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Open in new tab' }))
    expect(useTabWorkspace.getState().tabs).toHaveLength(1)
    expect(useTabWorkspace.getState().tabs[0].pinned).toBe(true)
  })
  test('ai-strip shows the action label in the interface language', () => {
    const { container } = renderRow({
      email: makeEmail({ ai_action: '需要回复' }),
      selected: false
    })
    expect(container.querySelector('[title="Reply needed"]')?.textContent).toBe('Reply needed')
    expect(container.textContent).not.toContain('需要回复')
  })

  test('lang=zh suppresses the EN pip; lang=en shows it', () => {
    const enRow = renderRow({ email: makeEmail({ lang: 'en' }), selected: false })
    expect(enRow.container.textContent).toContain('EN')
    cleanup()
    const zhRow = renderRow({ email: makeEmail({ lang: 'zh' }), selected: false })
    expect(zhRow.container.textContent).not.toContain('EN')
  })

  test('isNew adds a NEW chip in the ai-strip', () => {
    // Sprint 12 — NEW now lives at the end of the .ai-strip (mono mockup
    // line), so it still reads as a chip but inside the priority row.
    const withBadge = renderRow({ email: makeEmail(), selected: false, isNew: true })
    expect(withBadge.container.textContent).toContain('NEW')
    cleanup()
    const without = renderRow({ email: makeEmail(), selected: false })
    expect(without.container.textContent).not.toContain('NEW')
  })

  test('有姓名只显示姓名；列表里有同名的另一个地址才跟上地址；没有姓名显示地址', () => {
    const sender = (over: Partial<EnrichedEmailMeta>, showAddress?: boolean): string => {
      cleanup()
      const { container } = renderRow({
        email: makeEmail({ lang: 'zh', ...over }),
        selected: false,
        showAddress
      })
      return container.querySelector('.sender-line')!.textContent!.trim()
    }
    expect(sender({})).toBe('Alice')
    expect(sender({ sender_name: null, sender: '"Alice" <alice@example.com>' })).toBe('Alice')
    expect(sender({}, true)).toBe('Alice, alice@example.com')
    expect(sender({ sender_name: null, sender: 'bob.smith@example.com' })).toBe(
      'bob.smith@example.com'
    )
    expect(
      sender({ sender_name: 'bob.smith@example.com', sender: 'bob.smith@example.com' }, true)
    ).toBe('bob.smith@example.com')
  })

  test('悬停发件人看到姓名和地址，悬停时间看到完整时间', () => {
    vi.useFakeTimers({ now: new Date('2026-06-01T12:00:00+08:00') })
    const { container } = renderRow({ email: makeEmail(), selected: false })
    const tipOf = (selector: string): string | null => {
      fireEvent.mouseEnter(container.querySelector(selector)!)
      act(() => void vi.advanceTimersByTime(500))
      const text = screen.getByRole('tooltip').textContent
      fireEvent.mouseLeave(container.querySelector(selector)!)
      return text
    }
    expect(tipOf('.sender-line')).toBe('Alice\nalice@example.com')
    expect(container.querySelector('.row-time')?.textContent).toMatch(/^May 1[45]$/)
    expect(tipOf('.row-time')).toMatch(/2026.*:00/)
  })

  test('附件只在状态行里标一次，带数量；没有 AI 标签的邮件也标', () => {
    const icons = (over: Partial<EnrichedEmailMeta>): string[] => {
      cleanup()
      renderRow({ email: makeEmail(over), selected: false })
      return screen
        .queryAllByRole('img', { name: /attachment/ })
        .map((icon) => `${icon.closest('.ai-strip') !== null} ${icon.textContent}`)
    }
    expect(icons({ attach_count: 2 })).toEqual(['true 2'])
    expect(icons({ attach_count: 1, ai_priority: null, ai_action: null })).toEqual(['true 1'])
    expect(icons({ attach_count: 0 })).toEqual([])
  })

  test('线程虚拟头: aggFlagged 让母行显示红旗, 哪怕最新一封自己没标', () => {
    // 虚拟头代表整条线程 —— 「线程里还有待办」必须在折叠态可见, 否则用户要展开
    // 才知道。aggFlagged 优先于最新一封自己的 done 态 (owner 拍板的显示顺序)。
    const { container } = renderRow({
      email: makeEmail({ is_flagged: false, processing_status: '已完成' }),
      selected: false,
      threadHead: { memberIds: [101, 102], aggFlagged: true }
    })
    const article = container.querySelector('article.email-row')
    expect(article?.getAttribute('data-flag')).toBe('flagged')
    expect(container.querySelector('.ricon-flag')?.getAttribute('data-flag-state')).toBe('1')
  })

  test('线程虚拟头: 无成员带旗 → 退到最新一封自己的 done 态', () => {
    const { container } = renderRow({
      email: makeEmail({ is_flagged: false, processing_status: '已完成' }),
      selected: false,
      threadHead: { memberIds: [101, 102], aggFlagged: false }
    })
    expect(container.querySelector('article.email-row')?.getAttribute('data-flag')).toBe('done')
  })

  test('线程虚拟头: 任一成员置顶 → 母行 pin 亮 (聚合), 无 threadHead 时只看自己', () => {
    // pin 态活在 usePinned zustand 镜像里, 不在 email 记录上。
    usePinned.getState().setPinned([102])
    const agg = renderRow({
      email: makeEmail({ internal_id: 101 }),
      selected: false,
      threadHead: { memberIds: [101, 102], aggFlagged: false }
    })
    expect(agg.container.querySelector('article.email-row')?.getAttribute('data-pinned')).toBe(
      'true'
    )
    cleanup()
    const solo = renderRow({ email: makeEmail({ internal_id: 101 }), selected: false })
    expect(solo.container.querySelector('article.email-row')?.getAttribute('data-pinned')).toBe(
      'false'
    )
    usePinned.getState().setPinned([])
  })

  test('data-* attributes drive CSS state (read / flag / priority)', () => {
    // Sprint 12 — row state is data-attribute driven so authored CSS can
    // handle the read/flag/priority washes without per-state JSX branches.
    const { container } = renderRow({
      email: makeEmail({
        is_read: false,
        is_flagged: true,
        ai_priority: 'urgent'
      }),
      selected: false
    })
    const article = container.querySelector('article.email-row')
    expect(article?.getAttribute('data-read')).toBe('false')
    expect(article?.getAttribute('data-flag')).toBe('flagged')
    expect(article?.getAttribute('data-priority')).toBe('urg')
  })
})
