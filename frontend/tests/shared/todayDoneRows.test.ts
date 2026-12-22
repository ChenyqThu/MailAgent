// 「已替你做的」的行模型：三个来源各说成哪一句、报告只留今天的、时间单位、排序。

import { describe, expect, test } from 'vitest'

import type { AssistantActivityData } from '../../src/shared/api/assistant'
import type { ReportListItem } from '../../src/shared/api/types'
import { buildDoneRows, type TodayDoneRow } from '../../src/shared/components/today/todayDoneRows'
import type { TodayRunItem } from '../../src/shared/components/today/todayGroups'
import i18n from '../../src/shared/i18n'

type Entry = AssistantActivityData['done'][number]

const NOW = Date.UTC(2026, 7, 31, 12, 0, 0)
const DAY = { startMs: NOW - 12 * 3600_000, endMs: NOW + 12 * 3600_000 }
const zh = i18n.getFixedT('zh-CN')

function entry(over: Partial<Entry>): Entry {
  return {
    key: 'k',
    kind: 'task_finished',
    at_ms: NOW,
    title: '订会议室',
    matter_public_id: 'MAT-1',
    matter_title: '演示间预算',
    matter_builtin: null,
    item_id: 7,
    undo: null,
    reason: null,
    agent_id: null,
    agent_name: null,
    tool_name: null,
    count: null,
    ...over
  }
}
function report(over: Partial<ReportListItem>): ReportListItem {
  return {
    id: 'rp',
    cadence: 'daily',
    headline: '日报',
    created_at: null,
    generated_at: null,
    ...over
  } as ReportListItem
}
function run(jobId: number, at: number, sessionId: number | null): TodayRunItem {
  return {
    id: `run:${jobId}`,
    source: 'run',
    state: 'completed',
    title: '邮件整理',
    triageLogic: '',
    at,
    agentId: 'tidy',
    link: { jobId, sessionId }
  }
}

function build(input: Partial<Parameters<typeof buildDoneRows>[0]>): TodayDoneRow[] {
  return buildDoneRows({ done: [], runs: [], reports: [], ...input }, DAY, zh)
}

describe('做过的事', () => {
  const textOf = (over: Partial<Entry>): string => build({ done: [entry(over)] })[0]!.text

  test('每一种各说成一句', () => {
    expect(textOf({ kind: 'task_added' })).toBe('把「订会议室」加进了「演示间预算」')
    expect(textOf({ kind: 'task_added', matter_title: 'Inbox', matter_builtin: 'inbox' })).toBe(
      '把「订会议室」加进了「收集箱」'
    )
    expect(textOf({ kind: 'task_finished' })).toBe('把「订会议室」标成完成')
    expect(textOf({ kind: 'task_finished', reason: 'replied_teams' })).toBe(
      '看到已经在 Teams 回过，把「订会议室」标成完成'
    )
    expect(textOf({ kind: 'task_delivered' })).toBe('做完了「订会议室」')
    expect(
      textOf({ kind: 'agent_write', agent_id: 'tidy', agent_name: '邮件整理', count: 3 })
    ).toMatch(/，共 3 次 · 邮件整理$/)
    expect(textOf({ kind: 'agent_write', agent_id: 'tidy', count: 1 })).not.toContain('次')
  })

  test('没有任务可以打开的没有落点；缺事项编号的不给撤销', () => {
    expect(build({ done: [entry({ item_id: null })] })[0]!.link).toBeNull()
    const undo = { type: 'reopen', item_id: 7 } as const
    expect(build({ done: [entry({ undo })] })[0]!.undo).toEqual({
      target: undo,
      matterPublicId: 'MAT-1'
    })
    expect(build({ done: [entry({ undo, matter_public_id: null })] })[0]!.undo).toBeNull()
  })
})

test('报告只留今天的，秒折算成毫秒；还没生成完的按创建时刻算', () => {
  const rows = build({
    reports: [
      report({ id: '今天', generated_at: (NOW - 3600_000) / 1000 }),
      report({ id: '前天', generated_at: (NOW - 48 * 3600_000) / 1000 }),
      report({ id: '没写完', headline: '', created_at: NOW / 1000 })
    ]
  })
  expect(rows.map((row) => row.key)).toEqual(['report:没写完', 'report:今天'])
  expect(rows[1]!.atMs).toBe(NOW - 3600_000)
  expect(rows[0]!.text).toBe(`生成了报告「${zh('agents.cadence.daily')}」`)
})

test('三个来源合成一列，从新到旧；没有会话的运行点不开', () => {
  const rows = build({
    done: [entry({ key: '中', at_ms: NOW - 2000 })],
    runs: [run(1, NOW - 1000, 9), run(2, NOW - 4000, null)],
    reports: [report({ generated_at: (NOW - 3000) / 1000 })]
  })
  expect(rows.map((row) => row.key)).toEqual(['run:1', '中', 'report:rp', 'run:2'])
  expect(rows.map((row) => row.link?.kind)).toEqual(['run', 'task', 'report', undefined])
})
