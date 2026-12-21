// 例行任务概览的行推导（阶段 6 契约第 4 节的表，逐条对照）。

import { describe, expect, test } from 'vitest'

import type { ReportAgentConfig } from '@shared/api/types'
import type { Matter } from '@shared/api/types/matter'
import i18n from '@shared/i18n'
import {
  agentRoutineRow,
  collapseMatterRows,
  matterRoutineRow,
  sortRoutineRows,
  type RoutineRow
} from '@shared/components/settings/routines/routineRows'

await i18n.changeLanguage('zh-CN')
const t = i18n.t.bind(i18n) as (key: string, options?: Record<string, unknown>) => string
const LOCALE = 'zh-CN'

const DAILY_RULE = {
  freq: 'daily',
  interval: 1,
  weekdays: [],
  monthMode: 'date',
  monthDay: 1,
  ordinal: 1,
  weekday: 1,
  hour: 9,
  minute: 0,
  clamp: true
} as const

function agent(patch: Partial<ReportAgentConfig>): ReportAgentConfig {
  return {
    id: 'agent-1',
    type: 'custom',
    enabled: true,
    title: '虚构助手',
    trigger: null,
    ...patch
  } as ReportAgentConfig
}

function matter(patch: Partial<Matter>): Matter {
  return {
    id: 1,
    public_id: 'M-1',
    title: '虚构事项',
    status: 'active',
    agent_enabled: 1,
    schedule_json: null,
    ...patch
  } as Matter
}

const schedule = (id: string, enabled = true): Record<string, unknown> => ({
  id,
  kind: 'schedule',
  enabled,
  rule: DAILY_RULE,
  anchor: '2026-01-01',
  timezone: 'America/Los_Angeles'
})
const envelope = (...triggers: Record<string, unknown>[]): string =>
  JSON.stringify({ v: 2, triggers })

describe('自定义助手：进列表和「生效中」', () => {
  test('不是 custom 的行、没有触发条件的行不进列表', () => {
    expect(
      agentRoutineRow(agent({ type: 'report', trigger: { v: 1, kind: 'email_filter' } }), t, LOCALE)
    ).toBeNull()
    expect(agentRoutineRow(agent({ trigger: null }), t, LOCALE)).toBeNull()
    expect(agentRoutineRow(agent({ trigger: { v: 2, triggers: [] } }), t, LOCALE)).toBeNull()
  })

  test('v1 单条视为启用；助手启用时生效中', () => {
    const row = agentRoutineRow(agent({ trigger: { v: 1, kind: 'email_filter' } }), t, LOCALE)
    expect(row).toMatchObject({ kind: 'agent', id: 'agent-1', name: '虚构助手', active: true })
  })

  test('助手停用时已停用，即使触发条件都启用', () => {
    const row = agentRoutineRow(
      agent({ enabled: false, trigger: { v: 1, kind: 'email_filter' } }),
      t,
      LOCALE
    )
    expect(row?.active).toBe(false)
  })

  test('v2 全部触发条件停用：仍进列表，已停用，摘要为空', () => {
    const row = agentRoutineRow(
      agent({
        trigger: {
          v: 2,
          triggers: [{ id: 'trg_a', enabled: false, kind: 'email_filter' }]
        }
      }),
      t,
      LOCALE
    )
    expect(row).toMatchObject({ active: false, summary: '' })
  })

  test('v2 至少一条启用：生效中，摘要只写启用的那条', () => {
    const row = agentRoutineRow(
      agent({
        trigger: {
          v: 2,
          triggers: [
            { id: 'trg_a', enabled: false, kind: 'email_filter' },
            { id: 'trg_b', enabled: true, kind: 'calendar_event_change' }
          ]
        }
      }),
      t,
      LOCALE
    )
    expect(row).toMatchObject({ active: true, summary: '日历变化触发' })
  })
})

describe('事项跟进：进列表和「生效中」', () => {
  test('已结束、已取消的事项不进列表', () => {
    for (const status of ['done', 'canceled'] as const) {
      expect(
        matterRoutineRow(matter({ status, schedule_json: envelope(schedule('mtr_a')) }), t, LOCALE)
      ).toBeNull()
    }
  })

  test('没有触发条件、只有手动触发的事项不进列表', () => {
    expect(matterRoutineRow(matter({ schedule_json: null }), t, LOCALE)).toBeNull()
    expect(
      matterRoutineRow(
        matter({ schedule_json: envelope({ id: 'mtr_m', kind: 'manual', enabled: true }) }),
        t,
        LOCALE
      )
    ).toBeNull()
  })

  test('有一条非手动触发条件、agent_enabled 为真：生效中', () => {
    const row = matterRoutineRow(
      matter({
        schedule_json: envelope({ id: 'mtr_m', kind: 'manual', enabled: true }, schedule('mtr_a'))
      }),
      t,
      LOCALE
    )
    expect(row).toMatchObject({ kind: 'matter', id: 'M-1', name: '虚构事项', active: true })
  })

  test('agent_enabled 为假：已停用', () => {
    for (const off of [0, false, undefined]) {
      const row = matterRoutineRow(
        matter({ agent_enabled: off, schedule_json: envelope(schedule('mtr_a')) }),
        t,
        LOCALE
      )
      expect(row?.active).toBe(false)
    }
  })

  test('非手动触发条件全部停用：仍进列表，已停用；手动那条启用也不算', () => {
    const row = matterRoutineRow(
      matter({
        schedule_json: envelope(
          { id: 'mtr_m', kind: 'manual', enabled: true },
          schedule('mtr_a', false)
        )
      }),
      t,
      LOCALE
    )
    expect(row).toMatchObject({ active: false, summary: '' })
  })

  test('老的单对象形状视为一条启用的定时', () => {
    const legacy = JSON.stringify({
      kind: 'schedule',
      rule: DAILY_RULE,
      anchor: '2026-01-01',
      timezone: 'America/Los_Angeles'
    })
    expect(matterRoutineRow(matter({ schedule_json: legacy }), t, LOCALE)?.active).toBe(true)
  })
})

describe('摘要', () => {
  const agentSummary = (entry: Record<string, unknown>): string | undefined =>
    agentRoutineRow(
      agent({ trigger: { v: 1, ...entry } as ReportAgentConfig['trigger'] }),
      t,
      LOCALE
    )?.summary

  test('助手的五种触发方式各用现有文案', () => {
    expect(agentSummary({ kind: 'cron', cron: '0 9 * * 1', timezone: 'Asia/Tokyo' })).toBe(
      '定时：0 9 * * 1（Asia/Tokyo）'
    )
    expect(agentSummary({ kind: 'cron', cron: '0 9 * * 1' })).toBe('定时：0 9 * * 1（UTC）')
    expect(
      agentSummary({
        kind: 'schedule',
        rule: DAILY_RULE,
        anchor: '2026-01-01',
        timezone: 'America/Los_Angeles'
      })
    ).toMatch(/^定时：每天 .*9:00.*（America\/Los_Angeles）$/)
    expect(agentSummary({ kind: 'email_filter' })).toBe('邮件事件触发')
    expect(agentSummary({ kind: 'calendar_event_change' })).toBe('日历变化触发')
    expect(agentSummary({ kind: 'calendar_before_start', lead_seconds: 900 })).toBe(
      '会前触发（提前 15 分钟）'
    )
  })

  const matterSummary = (...triggers: Record<string, unknown>[]): string | undefined =>
    matterRoutineRow(matter({ schedule_json: envelope(...triggers) }), t, LOCALE)?.summary

  test('事项的定时、事件、条件各用现有文案', () => {
    expect(matterSummary(schedule('mtr_a'))).toMatch(/^每天 .*9:00/)
    expect(
      matterSummary({
        id: 'mtr_e',
        kind: 'event',
        enabled: true,
        event_type: 'calendar_event_ended'
      })
    ).toBe('当关联的会议结束时')
    expect(
      matterSummary({
        id: 'mtr_e',
        kind: 'event',
        enabled: true,
        event_type: 'resource_linked_mail'
      })
    ).toBe('当关联了新的邮件或会话时')
    expect(
      matterSummary({
        id: 'mtr_e',
        kind: 'event',
        enabled: true,
        event_type: 'resource_doc_updated'
      })
    ).toBe('当关联文档有新版本时')
    expect(
      matterSummary({ id: 'mtr_c', kind: 'condition', enabled: true, condition: 'action_overdue' })
    ).toBe('有未完成的行动项已过期')
    expect(
      matterSummary({ id: 'mtr_c', kind: 'condition', enabled: true, condition: 'health_down' })
    ).toBe('健康度变为有风险')
    expect(
      matterSummary({ id: 'mtr_c', kind: 'condition', enabled: true, condition: 'wait_overdue' })
    ).toBe('等待某人超过 7 天')
  })

  test('最多写两条，多的写「等 n 条」；停用的不写', () => {
    expect(
      matterSummary(
        { id: 'mtr_c1', kind: 'condition', enabled: true, condition: 'health_down' },
        { id: 'mtr_c2', kind: 'condition', enabled: false, condition: 'action_overdue' },
        { id: 'mtr_c3', kind: 'condition', enabled: true, condition: 'wait_overdue' }
      )
    ).toBe('健康度变为有风险 · 等待某人超过 7 天')
    expect(
      matterSummary(
        { id: 'mtr_c1', kind: 'condition', enabled: true, condition: 'health_down' },
        { id: 'mtr_c2', kind: 'condition', enabled: true, condition: 'action_overdue' },
        { id: 'mtr_c3', kind: 'condition', enabled: true, condition: 'wait_overdue' }
      )
    ).toBe('健康度变为有风险 · 有未完成的行动项已过期 等 3 条')
  })
})

describe('排序和收起', () => {
  const row = (kind: RoutineRow['kind'], name: string, active: boolean): RoutineRow => ({
    kind,
    id: `${kind}-${name}`,
    name,
    active,
    summary: ''
  })

  test('生效中在前；同状态内助手在前；再按名称', () => {
    const sorted = sortRoutineRows(
      [
        row('matter', '乙', false),
        row('agent', 'B', false),
        row('matter', '甲', true),
        row('matter', 'A', true),
        row('agent', 'Z', true)
      ],
      'en'
    )
    expect(sorted.map((r) => `${r.kind}:${r.name}:${r.active}`)).toEqual([
      'agent:Z:true',
      'matter:A:true',
      'matter:甲:true',
      'agent:B:false',
      'matter:乙:false'
    ])
  })

  test('事项行超过 10 行时其余收起，助手行不受影响', () => {
    const rows = [
      ...Array.from({ length: 12 }, (_, i) =>
        row('matter', `m${String(i).padStart(2, '0')}`, true)
      ),
      row('agent', 'late', false)
    ]
    const { visible, hidden } = collapseMatterRows(rows)
    expect(hidden).toBe(2)
    expect(visible.filter((r) => r.kind === 'matter')).toHaveLength(10)
    expect(visible.some((r) => r.kind === 'agent')).toBe(true)
    expect(collapseMatterRows(rows.slice(0, 10)).hidden).toBe(0)
  })
})
