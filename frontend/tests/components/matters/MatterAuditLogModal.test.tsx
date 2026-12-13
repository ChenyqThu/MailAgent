// @vitest-environment happy-dom
//
// 操作日志弹窗（task 08-25 起它是事件那一路的**唯一**去处）：全量 `matter_event`、
// 同类合并、按天分组、节点样式、actor 四档筛选。前身是 `MatterTimeline.test.tsx` ——
// 那一屏的主视图换成了 curated 进展（`MatterProgressLane.test.tsx`），事件的呈现连同
// 合并机线整体搬进这个弹窗（0825 dogfood 回修）。
// 逐 kind 的句式判定在 `tests/shared/matterTimelineModel.test.ts`（纯函数，不经 DOM）。

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
  within
} from '@testing-library/react'

import i18n from '@shared/i18n'
import type { MatterActorKind, MatterEvent } from '@shared/api/types/matter'

const { mattersApi } = vi.hoisted(() => ({ mattersApi: { timeline: vi.fn() } }))
vi.mock('@shared/components/matters/hooks', () => ({ useMattersApi: () => mattersApi }))

const { DETAIL_TIMELINE_LIMIT, MatterAuditLogModal } =
  await import('@shared/components/matters/MatterAuditLogModal')
const { NARRATIVE_CLAMP_CHARS } = await import('@shared/components/matters/MatterNarrativeBody')

function render(ui: React.ReactElement): ReturnType<typeof rtlRender> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return rtlRender(ui, {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  })
}

const T0 = Date.UTC(2026, 7, 12, 17, 30, 0)

let sequence = 0
function ev(partial: Partial<MatterEvent> & { kind: string }): MatterEvent {
  sequence += 1
  return {
    id: sequence,
    matter_id: 1,
    happened_at: T0,
    actor_kind: 'user' as MatterActorKind,
    actor_id: null,
    source: 'desktop_ui',
    item_id: null,
    update_id: null,
    resource_id: null,
    reverses_event_id: null,
    dedupe_key: `dedupe-${sequence}`,
    payload: {},
    created_at: T0,
    ...partial
  }
}

function open(events: readonly MatterEvent[]): void {
  render(
    <MatterAuditLogModal
      matterId="MAT-0042"
      open
      events={events}
      locale="zh-CN"
      onOpenChange={() => undefined}
    />
  )
}

function rows(): HTMLElement[] {
  return screen.queryAllByTestId('matter-audit-entry')
}

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

beforeEach(() => vi.clearAllMocks())

afterEach(cleanup)

describe('MatterAuditLogModal —— 超过一页的长日志', () => {
  const page = (from: number, count: number): MatterEvent[] =>
    Array.from({ length: count }, (_, index) =>
      ev({
        id: from - index,
        kind: 'note_added',
        happened_at: T0 - (10_000 - from + index) * 86_400_000,
        payload: { text: `记录 ${from - index}` }
      })
    )

  it('详情带来的刚好一页：计数写「最近 N 条」，能加载更早的，加载完计数换成全部', async () => {
    const recent = page(1000, DETAIL_TIMELINE_LIMIT)
    mattersApi.timeline.mockResolvedValue({ items: page(900, 3), next_cursor: null })
    open(recent)
    expect(screen.getByText(`最近 ${DETAIL_TIMELINE_LIMIT} 条`)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '加载更早的记录' }))
    await waitFor(() =>
      expect(mattersApi.timeline).toHaveBeenCalledWith('MAT-0042', 901, DETAIL_TIMELINE_LIMIT)
    )
    expect(await screen.findByText(`${DETAIL_TIMELINE_LIMIT + 3} 条`)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '加载更早的记录' })).toBeNull()
  })

  it('不满一页：就是全部，不出「加载更早」', () => {
    open(page(10, 5))
    expect(screen.getByText('5 条')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '加载更早的记录' })).toBeNull()
  })

  it('加载更早失败：说没加载出来，重新加载能接上', async () => {
    mattersApi.timeline.mockRejectedValueOnce(new Error('boom'))
    open(page(1000, DETAIL_TIMELINE_LIMIT))
    fireEvent.click(screen.getByRole('button', { name: '加载更早的记录' }))
    expect(await screen.findByText(i18n.t('matters.timeline.olderFailed'))).toBeTruthy()
    mattersApi.timeline.mockResolvedValue({ items: page(900, 1), next_cursor: null })
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.reload') }))
    expect(await screen.findByText(`${DETAIL_TIMELINE_LIMIT + 1} 条`)).toBeTruthy()
  })
})

describe('MatterAuditLogModal', () => {
  it('渲染叙述句，不是「更新事项 / 改动字段：…」的裸审计观感', () => {
    open([
      ev({
        kind: 'matter_updated',
        payload: {
          fields: ['status', 'priority'],
          changes: [
            { field: 'status', from: 'active', to: 'waiting' },
            { field: 'priority', from: 'p2', to: 'p0' }
          ]
        }
      })
    ])
    expect(screen.getByText('状态 进行中 → 等待中，优先级 P2 → P0')).toBeTruthy()
  })

  it('老行（payload 无 changes 键）降级到字段名，不崩也不空', () => {
    open([ev({ kind: 'matter_updated', payload: { fields: ['status', 'priority'] } })])
    expect(screen.getByText('更新了事项')).toBeTruthy()
    expect(screen.getByText('改动：状态、优先级')).toBeTruthy()
  })

  // 0825 dogfood：平铺出来「日志 UI 体验很不好」——一次操作扇出十几行。合并回来了，
  // 但**一条都不能丢**：下面两条是这次回修的看门人（合并成一条 / 展开见全部明细）。
  it('🔴 同类连发合并成一条带计数的条目', () => {
    open(
      Array.from({ length: 6 }, (_, index) =>
        ev({
          kind: 'resource_linked',
          actor_kind: 'agent',
          source: 'matter_followup',
          payload: { title: `资料 ${index}`, resource_kind: 'email' }
        })
      )
    )
    expect(rows()).toHaveLength(1)
    expect(screen.getByText('关联了 6 份资料')).toBeTruthy()
    // 合并的是渲染行，不是记录数：右上角计数仍说 6 条。
    expect(screen.getByText('6 条')).toBeTruthy()
  })

  it('🔴 展开后明细一条不少（可追溯没有让步）', () => {
    open(
      Array.from({ length: 6 }, (_, index) =>
        ev({
          kind: 'resource_linked',
          actor_kind: 'agent',
          source: 'matter_followup',
          payload: { title: `资料 ${index}`, resource_kind: 'email' }
        })
      )
    )
    const toggle = screen.getByRole('button', { name: /展开 6 条明细/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')

    const details = within(rows()[0]).getAllByRole('listitem')
    expect(details).toHaveLength(6)
    expect(details[0].textContent).toContain('关联了邮件《资料 0》')
    expect(details[5].textContent).toContain('关联了邮件《资料 5》')
  })

  // codex 反例 #10（合并机线随原时间线一起搬过来，这条纪律也一起搬）：展开态记在
  // `group.head.id` 上时，同 burst 新到一条更新的事件会换掉 head ⇒ 组的 key 变了 ⇒
  // 已展开的明细**无提示地收起**。
  it('同 burst 新增更新成员后，已展开的明细不会无提示收起', () => {
    const older = Array.from({ length: 6 }, (_, index) =>
      ev({
        kind: 'resource_linked',
        happened_at: T0 - (index + 1) * 1_000,
        payload: { title: `资料 ${index}`, resource_kind: 'email' }
      })
    )
    const view = render(
      <MatterAuditLogModal
        matterId="MAT-0042"
        open
        events={older}
        locale="zh-CN"
        onOpenChange={() => undefined}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /展开 6 条明细/ }))
    expect(within(rows()[0]).getAllByRole('listitem')).toHaveLength(6)

    view.rerender(
      <MatterAuditLogModal
        matterId="MAT-0042"
        open
        events={[
          ev({
            kind: 'resource_linked',
            happened_at: T0,
            payload: { title: '资料 6', resource_kind: 'email' }
          }),
          ...older
        ]}
        locale="zh-CN"
        onOpenChange={() => undefined}
      />
    )
    expect(screen.getByText('关联了 7 份资料')).toBeTruthy()
    expect(within(rows()[0]).getAllByRole('listitem')).toHaveLength(7)
  })

  it('单条事件不显示展开钮', () => {
    open([ev({ kind: 'matter_created' })])
    expect(screen.queryByRole('button', { name: /展开/ })).toBeNull()
  })

  it('审计档事件同样在场（弹窗是完整时间线，不分业务/审计档）', () => {
    open([
      ev({ kind: 'matter_created' }),
      ev({ kind: 'chat_scope_expanded', payload: { session_id: 's1' } }),
      ev({ kind: 'matter_updated', payload: { fields: ['tags'], changes: [] } })
    ])
    // 三条 kind 各不相同 ⇒ 合并键各不相同 ⇒ 仍是三行。
    expect(rows()).toHaveLength(3)
    expect(screen.getByText('扩大了事项对话的检索范围')).toBeTruthy()
    expect(screen.getByText('3 条')).toBeTruthy() // 计数 = 全量，不是"业务档那几条"
  })

  it('curated 进展的维护动作也在日志里（谁动了哪一条）', () => {
    open([
      ev({
        kind: 'progress_added',
        actor_kind: 'agent',
        source: 'matter_chat',
        payload: { progress_id: 4, kind: 'decision', title: 'Q4 预算已定' }
      })
    ])
    expect(screen.getByText('记了一条进展「Q4 预算已定」')).toBeTruthy()
  })

  it('按天分组（跨天的两条各有一个天头）', () => {
    open([
      ev({ kind: 'matter_created', happened_at: T0 - 3 * 86_400_000 }),
      ev({ kind: 'item_created', happened_at: T0, payload: { kind: 'action', title: '跟进' } })
    ])
    expect(screen.getAllByTestId('matter-audit-day')).toHaveLength(2)
    expect(rows()).toHaveLength(2)
  })

  it('时间戳乱序的两条不会切出重复天头（后端是 id DESC，不是按时间）', () => {
    open([
      ev({ kind: 'matter_created', happened_at: T0 - 3_600_000 }),
      ev({ kind: 'item_created', happened_at: T0, payload: { kind: 'action', title: '跟进' } })
    ])
    expect(screen.getAllByTestId('matter-audit-day')).toHaveLength(1)
  })

  it('外部 Agent 经 MCP 的操作显示「MCP · 密钥名」；其他 actor 不受影响', () => {
    open([
      ev({
        kind: 'matter_created',
        actor_kind: 'agent',
        actor_id: 'mcp:Notion Agent',
        happened_at: T0
      }),
      ev({
        kind: 'matter_created',
        actor_kind: 'system',
        actor_id: null,
        happened_at: T0 - 600_000
      })
    ])
    const [mcpRow, systemRow] = rows()
    expect(within(mcpRow).getByText('· MCP · Notion Agent')).toBeTruthy()
    expect(within(mcpRow).queryByText('Agent')).toBeNull()
    expect(within(systemRow).getByText('· 系统')).toBeTruthy()
  })

  it('actor 四档筛选', () => {
    open([
      ev({ kind: 'matter_created', actor_kind: 'user' }),
      ev({
        kind: 'update_proposed',
        actor_kind: 'agent',
        source: 'agent_run',
        payload: { update_id: 1, run_id: 1, change_count: 2 }
      }),
      ev({ kind: 'agent_binding_changed', actor_kind: 'agent', payload: { fields: ['tags'] } })
    ])
    expect(rows()).toHaveLength(3)

    fireEvent.click(screen.getByRole('tab', { name: 'Agent' }))
    expect(rows()).toHaveLength(2)
    expect(screen.getByText('跟进运行完成 · 发现 2 项变化，生成 1 份提案')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: '我' }))
    expect(rows()).toHaveLength(1)
    expect(screen.getByText('创建了事项')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: '系统' }))
    expect(rows()).toHaveLength(0)
    expect(screen.getByText('这个筛选下没有记录。')).toBeTruthy()
  })
})

describe('MatterAuditLogModal —— 事件正文', () => {
  const PROSE = '对方法务已回签补充协议，卡在我方财务开票；下一步 8/15 前把发票寄出。'
  // 🔴 两侧都锚在**同一个常量**上，别写死字数：门槛调一档时，写死的 fixture 会静默
  // 落到门槛的另一侧，于是「短正文不 clamp」和「长正文有展开钮」两条同时变成空转。
  const LONG = '进'.repeat(NARRATIVE_CLAMP_CHARS + 1)

  function summaryEvent(narrative: Record<string, unknown>): MatterEvent {
    return ev({
      kind: 'matter_updated',
      payload: {
        fields: ['current_summary'],
        changes: [{ field: 'current_summary', from: '旧摘要', to: '新摘要' }],
        narrative
      }
    })
  }

  it('摘要正文落到 DOM —— 时间线上看得见「事情本身写了什么」', () => {
    open([summaryEvent({ text: PROSE })])
    expect(screen.getByText('改写了当前状态摘要')).toBeTruthy()
    expect(screen.getByTestId('matter-narrative-body').textContent).toContain(PROSE)
  })

  it('🔴 存量老行（无 narrative）不渲染正文块，也不崩', () => {
    open([
      ev({
        kind: 'matter_updated',
        payload: {
          fields: ['current_summary'],
          changes: [{ field: 'current_summary', from: '旧', to: '新' }]
        }
      })
    ])
    expect(screen.getByText('改写了当前状态摘要')).toBeTruthy()
    expect(screen.queryByTestId('matter-narrative-body')).toBeNull()
  })

  it('短正文不 clamp、不给展开钮（否则按钮点开什么也没多）', () => {
    // 🔴 规则是「过门槛才 clamp」而不是「一律 clamp、过门槛才给按钮」—— 后者会在窄
    // 容器下切掉短正文却不给展开入口（藏内容）。这条断言就是那条规则的看门人。
    expect(PROSE.length).toBeLessThanOrEqual(NARRATIVE_CLAMP_CHARS)
    open([summaryEvent({ text: PROSE })])
    expect(screen.queryByRole('button', { name: '展开全文' })).toBeNull()
    expect(screen.getByTestId('matter-narrative-body').querySelector('p')?.className).not.toContain(
      'line-clamp-3'
    )
  })

  it('长正文 clamp 到 3 行 + 展开全文可逆', () => {
    open([summaryEvent({ text: LONG })])
    const paragraph = (): Element | null =>
      screen.getByTestId('matter-narrative-body').querySelector('p')
    expect(paragraph()?.className).toContain('line-clamp-3')

    const toggle = screen.getByRole('button', { name: '展开全文' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(paragraph()?.className).not.toContain('line-clamp-3')
    fireEvent.click(screen.getByRole('button', { name: '收起' }))
    expect(paragraph()?.className).toContain('line-clamp-3')
  })

  it('后端截断过才加省略号 + 「只是摘录」提示；clamp 不加（展开就能看全）', () => {
    const { unmount } = render(
      <MatterAuditLogModal
        matterId="MAT-0042"
        open
        events={[summaryEvent({ text: PROSE })]}
        locale="zh-CN"
        onOpenChange={() => undefined}
      />
    )
    expect(screen.getByTestId('matter-narrative-body').textContent).not.toContain(`${PROSE}…`)
    expect(screen.queryByText(/只是摘录/)).toBeNull()
    unmount()

    open([summaryEvent({ text: PROSE, truncated: true })])
    expect(screen.getByTestId('matter-narrative-body').textContent).toContain(`${PROSE}…`)
    expect(screen.getByText(/只是摘录/)).toBeTruthy()
  })

  it('合并组的正文在展开的明细里一条不丢', () => {
    open([
      ev({
        kind: 'item_created',
        happened_at: T0,
        payload: { kind: 'note', title: '甲', narrative: { text: '备注甲的正文' } }
      }),
      ev({
        kind: 'item_created',
        happened_at: T0 - 3_000,
        payload: { kind: 'note', title: '乙', narrative: { text: '备注乙的正文' } }
      })
    ])
    // 计数句本身不挂正文（从两条备注里挑一条说"这就是进展"是撒谎）。
    expect(screen.getByText('新增了 2 个条目')).toBeTruthy()
    expect(screen.queryByTestId('matter-narrative-body')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /展开 2 条明细/ }))
    expect(screen.getAllByTestId('matter-narrative-body').map((node) => node.textContent)).toEqual([
      '备注甲的正文',
      '备注乙的正文'
    ])
  })
})
