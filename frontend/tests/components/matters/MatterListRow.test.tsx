// @vitest-environment happy-dom
//
// 清单行写什么、不写什么：名称、一句现在的状态、几件等着用户；优先级只标 P0，到期只在 7 天内
// 或已逾期时写。编号、类型、干系人、更新时间和健康度不在行上。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import type { Matter, MatterAttentionSignal, MatterUpdateSummary } from '@shared/api/types/matter'
import i18n from '@shared/i18n'
import { DEFAULT_MATTER_LIST_QUERY } from '@shared/components/matters/matterListQuery'
import { resetMatterWorkspace } from '@shared/components/matters/matterWorkspaceStore'

const { MatterList } = await import('@shared/components/matters/MatterList')

await i18n.changeLanguage('zh-CN')

const NOW = new Date(2026, 7, 12, 10, 0).getTime()
const DAY = 86_400_000

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  // task 08-20：清单的折叠态住在模块级 store（跨用例存活），每个用例前复位。
  resetMatterWorkspace()
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
})

describe('MatterList row', () => {
  test('名称、现在的状态、7 天内的到期和「需要我」的数字；其余字段不上行', () => {
    renderList(
      matter({
        due_at: NOW + 2 * DAY,
        updated_at: NOW - 3 * 60 * 60 * 1000,
        matter_type: '客户交付',
        items: [
          {
            id: 1,
            kind: 'action',
            title: '给客户回签署版本',
            status: 'open',
            deleted_at: null
          } as never
        ],
        stakeholder_summary: [
          { display_name: '张三', email_normalized: 'z@example.com', is_waiting_on: true }
        ],
        stakeholder_count: 5
      }),
      {
        signals: [{ id: 7, kind: 'deadline_near', state: 'open', severity: 'warn' }],
        pending: [update(1)]
      }
    )

    expect(screen.getByText('Vendor launch')).toBeTruthy()
    expect(screen.getByText('给客户回签署版本')).toBeTruthy()
    expect(screen.getByText('后天到期')).toBeTruthy()
    expect(screen.getByText('2 件需要你')).toBeTruthy()

    for (const gone of ['MAT-0042', 'P1', '进行中', '待审阅', '临近截止', '客户交付', '+3']) {
      expect(screen.queryByText(gone)).toBeNull()
    }
    expect(screen.queryByTitle('张三')).toBeNull()
  })

  test('有现状就写现状，没有才写下一步', () => {
    renderList(matter({ current_summary: '等 Dev 的报价' }))
    expect(screen.getByText('等 Dev 的报价')).toBeTruthy()
  })

  test('P0 才标；到期超过 7 天不写，逾期要写', () => {
    renderList(matter({ priority: 'p0', due_at: NOW + 9 * DAY }))
    expect(screen.getByText('P0')).toBeTruthy()
    expect(screen.queryByText(/到期$/)).toBeNull()
    cleanup()

    renderList(matter({ due_at: NOW - DAY }))
    expect(screen.getByText('昨天到期')).toBeTruthy()
  })

  test('falls back to the localized missing-next-step copy and omits the avatar stack', () => {
    renderList(matter({ items: [], stakeholder_summary: [], stakeholder_count: 0 }))

    expect(screen.getByText(/缺少下一步/)).toBeTruthy()
    expect(screen.queryByText(/^\+/)).toBeNull()
  })

  test('search placeholder and empty state follow the current scope', () => {
    renderList(matter(), { scope: 'archived', matters: [] })

    expect(screen.getByPlaceholderText('在「已归档」里搜索…')).toBeTruthy()
    expect(screen.getByText('「已归档」里没有事项')).toBeTruthy()
  })

  test('严重的信号写在状态前面，行本身不染色', () => {
    const { container } = renderList(matter(), {
      signals: [{ id: 9, kind: 'deadline_near', state: 'open', severity: 'critical' }]
    })

    const row = container.querySelector('[data-critical="true"]')
    expect(row?.textContent).toContain('临近截止')
    expect(row?.className).not.toContain('c-fail')
  })
})

// task 08-14 —— 默认范围改 all 后，筛选条 chip 的显隐基线要跟着从 'open' 换成 'all'，
// 否则默认态会常驻一枚多余的「范围」chip，且点「移除」会把范围退回已废弃的默认值 'open'
// （PRD 改动清单第五条：MatterList.tsx 三处硬编码 `scope !== 'open'`）。
describe('scope chip baseline follows the default scope (task 08-14)', () => {
  test('默认 all 范围下不出现范围 chip', () => {
    renderList(matter())
    expect(screen.queryByRole('button', { name: /^移除筛选/ })).toBeNull()
  })

  test('切到非 all 的范围出现 chip，点击移除复位到 all（不是旧默认值 open）', () => {
    const onQueryChange = vi.fn()
    render(
      <MatterList
        matters={[matter()]}
        query={{ ...DEFAULT_MATTER_LIST_QUERY, scope: 'done' }}
        onQueryChange={onQueryChange}
        scopeTotal={1}
        tags={[]}
        selectedId={null}
        search=""
        onSearchChange={vi.fn()}
        onSelect={vi.fn()}
        onCreate={vi.fn()}
        onManageTags={vi.fn()}
      />
    )

    const chip = screen.getByRole('button', { name: '移除筛选：已完成' })
    fireEvent.click(chip)
    expect(onQueryChange).toHaveBeenCalledWith(expect.objectContaining({ scope: 'all' }))
  })
})

function renderList(
  value: Matter,
  options: {
    signals?: MatterAttentionSignal[]
    pending?: MatterUpdateSummary[]
    scope?: 'open' | 'archived'
    matters?: Matter[]
  } = {}
): ReturnType<typeof render> {
  const matters = options.matters ?? [value]
  return render(
    <MatterList
      matters={matters}
      // 不传 scope 时走查询模型自己的默认值（task 08-14 起是 'all'），不要在这里另手抄一份
      // 「默认 scope」的假设 —— 之前手抄的 'open' 与真实默认值分道扬镳后，默认态多出一枚
      // 「范围」筛选 chip，把这条本来测「三行密度」的用例带崩（与 scope 无关的假红）。
      query={{
        ...DEFAULT_MATTER_LIST_QUERY,
        scope: options.scope ?? DEFAULT_MATTER_LIST_QUERY.scope
      }}
      onQueryChange={vi.fn()}
      scopeTotal={matters.length}
      tags={[]}
      selectedId={null}
      attention={new Map(options.signals ? [[value.public_id, options.signals]] : [])}
      updates={new Map(options.pending ? [[value.public_id, options.pending]] : [])}
      search=""
      onSearchChange={vi.fn()}
      onSelect={vi.fn()}
      onCreate={vi.fn()}
      onManageTags={vi.fn()}
    />
  )
}

function update(id: number): MatterUpdateSummary {
  return {
    id,
    review_status: 'pending',
    summary: null,
    created_at: NOW,
    change_count: 2,
    is_stale: false,
    agent_run_id: 9,
    confidence: null,
    anchored_matter_version: 3,
    created_by_kind: 'agent'
  }
}

function matter(overrides: Partial<Matter> = {}): Matter {
  return {
    id: 42,
    public_id: 'MAT-0042',
    title: 'Vendor launch',
    background: '',
    goal: '',
    matter_type: null,
    tags: [],
    status: 'active',
    health: 'on_track',
    priority: 'p1',
    owner_id: null,
    source: 'desktop_ui',
    due_at: null,
    waiting_context: null,
    next_attention_at: null,
    attention_reason: null,
    last_activity_at: null,
    latest_accepted_update_id: null,
    current_summary: null,
    summary_at: null,
    summary_by_kind: null,
    summary_by_id: null,
    version: 3,
    archived_at: null,
    archived_by_kind: null,
    archived_by_id: null,
    deleted_at: null,
    deleted_by_kind: null,
    deleted_by_id: null,
    purge_after: null,
    created_at: NOW - 30 * DAY,
    updated_at: NOW - DAY,
    ...overrides
  }
}
