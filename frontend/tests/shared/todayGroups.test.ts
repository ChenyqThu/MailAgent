// 「正在做」和「已替你做的」里运行、派发的分组模型（阶段 1B 契约 4.4、4.5）。
//
// 钉的是三件「改了会静默错」的事：
//   ① 9 值读态 → 组的映射（等批准和已过期的运行不进、昨天跑完的不进）；
//   ② 组序与组内排序（排队的在后，其余按发生时刻降序）；
//   ③ 🔴 时间戳单位归一：run 是**秒**、matter 是**毫秒**，混用差 1000 倍。
//
// 期望值手写，不从被测函数反推。

import type { TFunction } from 'i18next'
import { describe, expect, test } from 'vitest'

import type { AgentRunHistoryItem, AgentRunState } from '../../src/shared/api/types'
import { MATTER_ITEM_DISPATCH_STATES } from '../../src/shared/api/types/matter'
import type { MatterItemDispatch, MatterItemDispatchState } from '../../src/shared/api/types/matter'
import {
  TODAY_GROUP_IDS,
  buildTodayItems,
  epochToMs,
  groupTodayItems,
  todayGroupOf,
  type TodayGroupId,
  type TodayItem
} from '../../src/shared/components/today/todayGroups'

const NOW_MS = Date.UTC(2026, 7, 25, 12, 0, 0)
const DAY_START_MS = NOW_MS - 8 * 3600_000
const SECOND = 1000

/** 测试用 translate：把 key 与插值拼成可断言的串（不依赖真实文案）。 */
const t = ((key: string, options?: Record<string, unknown>): string =>
  options === undefined ? key : `${key}(${JSON.stringify(options)})`) as unknown as TFunction

const ctx = {
  t,
  agentTitles: new Map([
    ['weekly-digest', '周报 Agent'],
    ['invoice-check', '发票 Agent']
  ]),
  formatDateTime: (iso: string) => `@${iso}`
}

function run(over: Partial<AgentRunHistoryItem> & { state: AgentRunState }): AgentRunHistoryItem {
  return {
    jobId: 1,
    agentId: 'weekly-digest',
    createdAt: NOW_MS / SECOND - 600,
    ...over
  }
}

function dispatchRow(over: Partial<MatterItemDispatch> = {}): MatterItemDispatch {
  return {
    id: 31,
    matter_id: 12,
    item_id: 44,
    state: 'running',
    executor_kind: 'agent',
    executor_id: 'matter_followup',
    exec_profile: 'propose_only',
    question: null,
    answers: [],
    update_id: null,
    async_job_id: 900,
    attempt_count: 1,
    error: null,
    created_by_kind: 'user',
    created_by_id: null,
    dispatched_at: NOW_MS - 300_000,
    awaiting_since: null,
    delivered_at: null,
    ended_at: null,
    created_at: NOW_MS - 300_000,
    updated_at: NOW_MS - 90_000,
    matter_public_id: 'm-abc',
    matter_title: '供应商比价',
    item_title: '把报价单发给财务',
    item_kind: 'action',
    ...over
  }
}

function idsOf(groups: ReturnType<typeof groupTodayItems>, id: TodayGroupId): string[] {
  return groups.find((group) => group.id === id)?.items.map((item) => item.id) ?? []
}

describe('todayGroupOf — 9 值读态 → 组', () => {
  const cases: ReadonlyArray<[AgentRunState, TodayGroupId | null]> = [
    ['paused_pending', null],
    ['queued', 'inProgress'],
    ['running', 'inProgress'],
    ['paused_expired', null],
    ['failed', 'attention'],
    ['completed', 'recent'],
    ['skipped', null],
    ['paused_approved', 'recent'],
    ['paused_rejected', null]
  ]

  test.each(cases)('%s → %s（终态按今天的计）', (state, expected) => {
    const items = buildTodayItems({ runs: [run({ state })] }, ctx)
    expect(todayGroupOf(items[0]!, DAY_START_MS)).toBe(expected)
  })

  test('🔴 等批准和已过期的运行不进这一节：前者在牌堆里，后者在「已失效」分组里', () => {
    const groups = groupTodayItems(
      buildTodayItems(
        {
          runs: [
            run({ jobId: 1, state: 'paused_pending' }),
            run({ jobId: 2, state: 'paused_expired' })
          ]
        },
        ctx
      ),
      DAY_START_MS
    )
    expect(groups).toEqual([])
  })

  test('昨天跑完的 run 不进，哪怕还不到 24 小时', () => {
    const at = (ms: number): TodayGroupId | null => {
      const done = run({ state: 'completed', finishedAt: ms / SECOND })
      return todayGroupOf(buildTodayItems({ runs: [done] }, ctx)[0]!, DAY_START_MS)
    }
    expect(at(DAY_START_MS - 1000)).toBeNull()
    expect(at(DAY_START_MS)).toBe('recent')
  })
})

describe('groupTodayItems — 组序与组内排序', () => {
  test('组序恒 = TODAY_GROUP_IDS，空组不返回', () => {
    const groups = groupTodayItems(
      buildTodayItems(
        {
          runs: [
            run({ jobId: 1, state: 'failed', finishedAt: NOW_MS / SECOND - 60 }),
            run({ jobId: 3, state: 'running', agentId: 'invoice-check' })
          ]
        },
        ctx
      ),
      DAY_START_MS
    )
    expect(groups.map((group) => group.id)).toEqual(['inProgress', 'attention'])
    // 手写 canary：组序表本身没被改过。
    expect([...TODAY_GROUP_IDS]).toEqual(['inProgress', 'attention', 'recent'])
  })

  test('组内按发生时刻降序（最新的在最上）', () => {
    const groups = groupTodayItems(
      buildTodayItems(
        {
          runs: [
            run({ jobId: 10, state: 'failed', finishedAt: NOW_MS / SECOND - 900 }),
            run({
              jobId: 11,
              state: 'failed',
              agentId: 'invoice-check',
              finishedAt: NOW_MS / SECOND - 60
            })
          ]
        },
        ctx
      ),
      DAY_START_MS
    )
    expect(idsOf(groups, 'attention')).toEqual(['run:11', 'run:10'])
  })

  test('排队的在正在跑的后面，哪怕派得更晚', () => {
    const groups = groupTodayItems(
      buildTodayItems(
        {
          runs: [],
          dispatches: [
            dispatchRow({ id: 1, state: 'queued', dispatched_at: NOW_MS - 1_000 }),
            dispatchRow({ id: 2, state: 'running', dispatched_at: NOW_MS - 600_000 }),
            dispatchRow({ id: 3, state: 'running', dispatched_at: NOW_MS - 60_000 })
          ]
        },
        ctx
      ),
      DAY_START_MS
    )
    expect(idsOf(groups, 'inProgress')).toEqual(['dispatch:3', 'dispatch:2', 'dispatch:1'])
  })

  test('几百条不丢', () => {
    const runs = Array.from({ length: 300 }, (_unused, index) =>
      run({ jobId: 100 + index, state: 'completed', finishedAt: NOW_MS / SECOND - index * 60 })
    )
    expect(
      idsOf(groupTodayItems(buildTodayItems({ runs }, ctx), DAY_START_MS), 'recent')
    ).toHaveLength(300)
  })
})

describe('🔴 时间戳单位归一（async_jobs 秒 / matter 毫秒）', () => {
  test('epochToMs 按量级判别，两种输入落到同一轴', () => {
    expect(epochToMs(NOW_MS / SECOND)).toBe(NOW_MS)
    expect(epochToMs(NOW_MS)).toBe(NOW_MS)
    expect(epochToMs(null)).toBe(0)
  })

  test('run（秒）与派发（毫秒）在同一组里按真实时刻排序', () => {
    // 派发比 run 晚 50 秒失败 —— 更新，必须排在前面。
    // 🔴 不折算时 run 的 `at` 是 1.7e9 量级、恒小于任何毫秒时刻，降序会把它排到最后 ——
    // 所以让 run 是更新的那条：断言写成派发在前就抓不到这个 bug。
    const groups = groupTodayItems(
      buildTodayItems(
        {
          runs: [run({ jobId: 7, state: 'failed', finishedAt: NOW_MS / SECOND - 50 })],
          dispatches: [dispatchRow({ state: 'failed', ended_at: NOW_MS - 100_000 })]
        },
        ctx
      ),
      DAY_START_MS
    )
    expect(idsOf(groups, 'attention')).toEqual(['run:7', 'dispatch:31'])
  })
})

describe('buildTodayItems — 运行行装配', () => {
  test('run 标题读 agent 名；triage 说明 = 触发方式 + 触发时刻', () => {
    const [item] = buildTodayItems(
      {
        runs: [
          run({
            state: 'running',
            triggerKind: 'cron',
            triggerFiredAtIso: '2026-08-25T09:00:00+00:00'
          })
        ]
      },
      ctx
    )
    expect(item?.title).toBe('周报 Agent')
    expect(item?.triageLogic).toContain('today.triage.runTriggerAt')
    expect(item?.triageLogic).toContain('@2026-08-25T09:00:00+00:00')
  })

  test('触发方式缺席（老行）→ 不编一句话填上', () => {
    const [item] = buildTodayItems({ runs: [run({ state: 'failed' })] }, ctx)
    expect(item?.triageLogic).toBe('')
  })

  test('没做成的写原因，错误码和原文只进 triageDetail', () => {
    const [item] = buildTodayItems(
      {
        runs: [
          run({
            state: 'failed',
            triggerKind: 'manual',
            error: 'E_WORKER_CRASH',
            errorMessage: "KeyError: 'x'"
          })
        ]
      },
      ctx
    )
    expect(item?.triageLogic).toContain('runErrors.E_WORKER_CRASH')
    expect(item?.triageLogic).not.toContain('today.trigger')
    expect(item?.triageDetail).toBe("E_WORKER_CRASH\nKeyError: 'x'")
  })

  describe('没做成的运行什么时候不用再留意', () => {
    const idsFor = (
      runs: AgentRunHistoryItem[],
      over: Partial<Parameters<typeof buildTodayItems>[1]> = {}
    ): string[] => buildTodayItems({ runs }, { ...ctx, ...over }).map((item) => item.id)

    test('智能体已经删掉的不显示；智能体列表没读到时照常显示', () => {
      const runs = [run({ jobId: 1, state: 'failed', agentId: 'deleted-agent' })]
      expect(idsFor(runs)).toEqual([])
      expect(idsFor(runs, { agentTitles: null })).toEqual(['run:1'])
    })

    test('忽略过的不显示', () => {
      expect(idsFor([run({ state: 'failed', dismissedAt: 1 })])).toEqual([])
    })

    test('同一个智能体后来又跑过的只看最近一次，跳过的那次不算', () => {
      const failed = run({ jobId: 3, state: 'failed' })
      expect(idsFor([run({ jobId: 4, state: 'completed' }), failed])).toEqual(['run:4'])
      expect(idsFor([run({ jobId: 4, state: 'queued' }), failed])).toEqual(['run:4'])
      expect(idsFor([run({ jobId: 4, state: 'failed' }), failed])).toEqual(['run:4'])
      expect(idsFor([run({ jobId: 4, state: 'skipped' }), failed])).toEqual(['run:4', 'run:3'])
    })
  })

  test('认不出的 trigger kind 行上说「自动触发」，原名留给悬停', () => {
    const [item] = buildTodayItems(
      { runs: [run({ state: 'queued', triggerKind: 'brand_new_kind' })] },
      ctx
    )
    expect(item?.triageLogic).toContain('today.trigger.other')
    expect(item?.triageLogic).not.toContain('brand_new_kind')
    expect(item?.triageDetail).toBe('brand_new_kind')
  })
})

// ───────────── 行动项派发 ─────────────
//
// 钉两件事：
//   ① 7 值执行态 → 组的**完整映射**（等回答的在牌堆里，不进这一节）；
//   ② `dispatch` 行的装配（标题 = 行动项、triage = 失败原因、`at` 取对起点）。

describe('todayGroupOf — 派发执行态 → 组', () => {
  const cases: ReadonlyArray<[MatterItemDispatchState, TodayGroupId | null]> = [
    ['queued', 'inProgress'],
    ['running', 'inProgress'],
    ['failed', 'attention'],
    ['awaiting_input', null],
    ['proposed', null],
    ['done', null],
    ['canceled', null]
  ]

  test.each(cases)('%s → %s', (state, expected) => {
    const items = buildTodayItems({ runs: [], dispatches: [dispatchRow({ state })] }, ctx)
    expect(todayGroupOf(items[0]!, DAY_START_MS)).toBe(expected)
  })

  test('🔴 词表全覆盖：MATTER_ITEM_DISPATCH_STATES 每个值都在上面的表里', () => {
    // 后端加一个执行态时这条会红 —— 否则新态会走 switch 的哪一支全靠运气。
    expect([...MATTER_ITEM_DISPATCH_STATES].sort()).toEqual(cases.map(([s]) => s).sort())
  })
})

describe('buildTodayItems — 派发行装配', () => {
  test('收集箱里的行动项，事项名用本地化的名字', () => {
    const [item] = buildTodayItems(
      { runs: [], dispatches: [dispatchRow({ matter_title: 'Inbox', matter_builtin: 'inbox' })] },
      ctx
    )
    expect(item?.source === 'dispatch' && item.matterTitle).toBe(ctx.t('matters.builtin.inbox'))
  })

  test('标题 = 行动项、事项名另占一格', () => {
    const [item] = buildTodayItems({ runs: [], dispatches: [dispatchRow()] }, ctx)
    expect(item?.id).toBe('dispatch:31')
    expect(item?.title).toBe('把报价单发给财务')
    expect(item?.source === 'dispatch' && item.matterTitle).toBe('供应商比价')
  })

  test('失败：正文按错误码说人话，原始码和原文只进 triageDetail；两者都没有则留空', () => {
    const build = (error: Record<string, unknown> | null): TodayItem | undefined =>
      buildTodayItems({ runs: [], dispatches: [dispatchRow({ state: 'failed', error })] }, ctx)[0]
    const crashed = build({ code: 'E_WORKER_CRASH', message: "KeyError: 'x'" })
    expect(crashed?.triageLogic).toContain('today.triage.dispatchFailed')
    expect(crashed?.triageLogic).toContain('runErrors.E_WORKER_CRASH')
    expect(crashed?.triageLogic).not.toContain('KeyError')
    expect(crashed?.triageDetail).toBe("E_WORKER_CRASH: KeyError: 'x'")
    expect(build({ code: 'claim_expired' })?.triageLogic).toContain('runErrors.claim_expired')
    expect(build(null)?.triageLogic).toBe('')
    expect(build({ code: 'E_WORKER_CRASH', dismissed_at: 1 })).toBeUndefined()
  })

  test('at：失败取 ended_at，还没结束的取派出去的时刻（用时从这里算）', () => {
    const at = (row: Partial<MatterItemDispatch>): number => {
      const [item] = buildTodayItems({ runs: [], dispatches: [dispatchRow(row)] }, ctx)
      return item?.at ?? -1
    }
    expect(at({ state: 'failed', ended_at: NOW_MS - 30_000 })).toBe(NOW_MS - 30_000)
    expect(at({ state: 'running', updated_at: NOW_MS - 5_000 })).toBe(NOW_MS - 300_000)
  })

  test('主助手自己做的不带智能体编号，交给自定义智能体的带', () => {
    const agentOf = (executorId: string): string | null | undefined =>
      buildTodayItems({ runs: [], dispatches: [dispatchRow({ executor_id: executorId })] }, ctx)[0]
        ?.agentId
    expect(agentOf('matter_followup')).toBeNull()
    expect(agentOf('weekly-digest')).toBe('weekly-digest')
  })

  test('🔴 跨事项标识缺席 → 不渲染（点开去不了事项页）', () => {
    const items = buildTodayItems(
      { runs: [], dispatches: [dispatchRow({ matter_public_id: undefined })] },
      ctx
    )
    expect(items).toEqual([])
  })
})
