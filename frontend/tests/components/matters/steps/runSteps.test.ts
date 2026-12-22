// 步骤的数据层（阶段 1B 契约 6.4、6.6）：快照和线上事件到共享步骤流的适配，SSE 写缓存的四步。

import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import {
  applyRunStepMessage,
  matterRunStepsKey,
  snapshotToEntry,
  wireEventToActivity,
  type MatterRunStepMessage,
  type MatterRunStepsEntry,
  type MatterRunStepWireEvent
} from '@shared/components/matters/steps/runSteps'
import i18n from '@shared/i18n'
import { qk } from '@shared/lib/queryKeys'
import type { MatterRunStepsSnapshotDto } from '@shared/types/openapi.gen'

await i18n.changeLanguage('zh-CN')
const t = i18n.t

const T0 = Date.UTC(2026, 11, 19, 9, 0)
const PID = 'MAT-0044'

function snapshot(patch: Partial<MatterRunStepsSnapshotDto> = {}): MatterRunStepsSnapshotDto {
  return {
    run_id: 'job:31',
    job_id: 31,
    dispatch_id: 5,
    item_id: 12,
    dispatch_state: 'running',
    outcome: 'running',
    error_code: null,
    started_at_ms: T0,
    ended_at_ms: null,
    seq: 3,
    steps: [
      {
        call_id: 'call_a',
        tool_name: 'email_search',
        caption: '合同续签',
        state: 'running',
        started_at_ms: T0,
        duration_ms: null
      }
    ],
    ...patch
  }
}

/** 一次 start 写入（三条）和一次 end 写入（两条），同后端 record_step */
function startEvents(seq: number, callId: string, tool = 'email_search'): MatterRunStepWireEvent[] {
  const at_ms = T0 + seq
  return [
    { seq, at_ms, type: 'step-add', call_id: callId, tool_name: tool },
    { seq: seq + 1, at_ms, type: 'step-start', call_id: callId, caption: null },
    { seq: seq + 2, at_ms, type: 'tool-start', call_id: callId, tool_name: tool }
  ]
}

function endEvents(seq: number, callId: string, ok = true): MatterRunStepWireEvent[] {
  const at_ms = T0 + seq
  return [
    { seq, at_ms, type: 'tool-end', call_id: callId, ok, duration_ms: 420 },
    { seq: seq + 1, at_ms, type: ok ? 'step-done' : 'step-failed', call_id: callId }
  ]
}

function message(events: MatterRunStepWireEvent[], runId = 'job:31'): MatterRunStepMessage {
  return { public_id: PID, item_id: 12, dispatch_id: 5, run_id: runId, events }
}

function cached(client: QueryClient): MatterRunStepsEntry[] | undefined {
  return client.getQueryData<MatterRunStepsEntry[]>(matterRunStepsKey(PID))
}

describe('查询键', () => {
  test('步骤快照不挂在 detail 前缀下', () => {
    expect(matterRunStepsKey(PID)).toEqual(['matters', 'run-steps', PID])
    expect(matterRunStepsKey(PID)).toEqual(qk.matters.runSteps(PID))
    expect(matterRunStepsKey(PID).slice(0, 3)).not.toEqual(qk.matters.detail(PID))
  })
})

describe('快照到 ActivityRun', () => {
  test('运行中：步骤、调用和工作说明照搬；工具标题按界面语言', () => {
    const entry = snapshotToEntry(snapshot(), t)
    expect(entry).toMatchObject({ dispatchId: 5, itemId: 12, outcome: 'running', errorCode: null })
    expect(entry.run).toMatchObject({
      id: 'job:31',
      phase: 'running',
      activity: 'running',
      seq: 3,
      startedAt: T0,
      outputs: []
    })
    expect(entry.run.summary).toBeUndefined()
    expect(entry.run.steps).toEqual([
      {
        id: 'call_a',
        title: t('chat.toolTitle.email_search'),
        status: 'running',
        work: '合同续签',
        calls: [
          {
            id: 'call_a',
            name: 'email_search',
            label: t('chat.toolTitle.email_search'),
            status: 'running',
            startedAt: T0,
            durationMs: undefined
          }
        ],
        outputIds: [],
        lastActivityAt: T0
      }
    ])
  })

  test.each([
    ['queued', 'queued', 'idle'],
    ['running', 'running', 'running'],
    ['proposed', 'completed', 'done'],
    ['done', 'completed', 'done'],
    ['awaiting_input', 'awaiting_input', 'done'],
    ['failed', 'failed', 'failed'],
    ['canceled', 'stopped', 'stopped']
  ] as const)('派发 %s（outcome %s）→ phase %s', (state, outcome, phase) => {
    const entry = snapshotToEntry(snapshot({ dispatch_state: state, outcome }), t)
    expect(entry.run.phase).toBe(phase)
  })

  test('停下来等你回答：收成一行时画等待的圆点，不画完成勾', () => {
    const icon = (state: 'awaiting_input' | 'done', outcome: 'awaiting_input' | 'completed') =>
      snapshotToEntry(snapshot({ dispatch_state: state, outcome }), t).run.summaryIcon
    expect(icon('awaiting_input', 'awaiting_input')).toBe('waiting')
    expect(icon('done', 'completed')).toBeUndefined()
  })

  test('运行中有一步失败：整轮仍是 running，失败的那一步自己显示失败', () => {
    const steps: MatterRunStepsSnapshotDto['steps'] = [
      {
        call_id: 'c1',
        tool_name: 'email_search',
        caption: null,
        state: 'failed',
        started_at_ms: T0,
        duration_ms: 30
      },
      {
        call_id: 'c2',
        tool_name: 'kos_search',
        caption: null,
        state: 'running',
        started_at_ms: T0 + 40,
        duration_ms: null
      }
    ]
    const run = snapshotToEntry(snapshot({ steps }), t).run
    expect(run.phase).toBe('running')
    expect(run.steps.map((s) => s.status)).toEqual(['failed', 'running'])
  })

  test('派发失败（outcome failed）：整轮是 failed', () => {
    const run = snapshotToEntry(
      snapshot({ dispatch_state: 'failed', outcome: 'failed', ended_at_ms: T0 + 9 }),
      t
    ).run
    expect(run.phase).toBe('failed')
  })

  test('步骤状态照快照给的转，读成 stopped 的步骤不再显示「进行中」', () => {
    const steps: MatterRunStepsSnapshotDto['steps'] = (
      ['running', 'done', 'failed', 'stopped'] as const
    ).map((state, i) => ({
      call_id: `c${i}`,
      tool_name: 'kos_search',
      caption: null,
      state,
      started_at_ms: T0 + i,
      duration_ms: state === 'done' || state === 'failed' ? 10 : null
    }))
    const run = snapshotToEntry(snapshot({ steps }), t).run
    expect(run.steps.map((s) => s.status)).toEqual(['running', 'done', 'failed', 'stopped'])
    expect(run.steps.map((s) => s.calls[0]!.status)).toEqual([
      'running',
      'done',
      'failed',
      'failed'
    ])
    expect(run.steps[1]!.calls[0]!.durationMs).toBe(10)
  })

  test('摘要：结束的按派发状态取文案；失败带错误码时说原因', () => {
    const done = snapshotToEntry(
      snapshot({ dispatch_state: 'proposed', outcome: 'completed', ended_at_ms: T0 + 9 }),
      t
    )
    expect(done.run.summary).toBe(t('matters.dispatch.state.proposed'))
    expect(done.run.endedAt).toBe(T0 + 9)
    const timeout = snapshotToEntry(
      snapshot({ dispatch_state: 'failed', outcome: 'failed', error_code: 'E_BUDGET_TIME' }),
      t
    )
    expect(timeout.errorCode).toBe('E_BUDGET_TIME')
    expect(timeout.run.summary).toBeTruthy()
    expect(timeout.run.summary).not.toContain('E_BUDGET_TIME')
  })

  test('未知工具名的标题是原名；工作说明里的标记按文字原样保留', () => {
    const run = snapshotToEntry(
      snapshot({
        steps: [
          {
            call_id: 'c1',
            tool_name: 'mystery_tool',
            caption: '<a href="x">看这里</a> **粗**',
            state: 'running',
            started_at_ms: T0,
            duration_ms: null
          }
        ]
      }),
      t
    ).run
    expect(run.steps[0]!.title).toBe('mystery_tool')
    expect(run.steps[0]!.work).toBe('<a href="x">看这里</a> **粗**')
  })
})

describe('线上事件到 ActivityEvent', () => {
  test('六种事件逐条对应；tool-end 没有 result，tool-start 没有 detail、live', () => {
    const events = [...startEvents(1, 'call_a'), ...endEvents(4, 'call_a')]
    expect(events.map((e) => wireEventToActivity('job:31', e, t))).toEqual([
      {
        runId: 'job:31',
        seq: 1,
        at: T0 + 1,
        type: 'step-add',
        step: { id: 'call_a', title: t('chat.toolTitle.email_search') }
      },
      {
        runId: 'job:31',
        seq: 2,
        at: T0 + 1,
        type: 'step-start',
        stepId: 'call_a',
        work: undefined,
        activity: 'running'
      },
      {
        runId: 'job:31',
        seq: 3,
        at: T0 + 1,
        type: 'tool-start',
        stepId: 'call_a',
        call: { id: 'call_a', name: 'email_search', label: t('chat.toolTitle.email_search') }
      },
      {
        runId: 'job:31',
        seq: 4,
        at: T0 + 4,
        type: 'tool-end',
        stepId: 'call_a',
        callId: 'call_a',
        ok: true,
        durationMs: 420
      },
      { runId: 'job:31', seq: 5, at: T0 + 4, type: 'step-done', stepId: 'call_a' }
    ])
    const failed = wireEventToActivity('job:31', endEvents(4, 'call_a', false)[1]!, t)
    expect(failed).toMatchObject({ type: 'step-failed', stepId: 'call_a' })
  })

  test('未知工具名的标题是原名；工作说明原样传', () => {
    const [add, start] = startEvents(1, 'c1', 'mystery_tool')
    expect(wireEventToActivity('r', add!, t)).toMatchObject({ step: { title: 'mystery_tool' } })
    const withCaption = { ...start!, caption: '<b>x</b>' } as MatterRunStepWireEvent
    expect(wireEventToActivity('r', withCaption, t)).toMatchObject({ work: '<b>x</b>' })
  })
})

describe('SSE 写缓存（契约 6.6 的四步）', () => {
  let client: QueryClient
  beforeEach(() => {
    client = new QueryClient()
  })

  function seedRun(seq: number, steps: MatterRunStepsSnapshotDto['steps'] = []): void {
    client.setQueryData(matterRunStepsKey(PID), [snapshotToEntry(snapshot({ seq, steps }), t)])
  }

  test('缓存不存在（事项页没开）：什么都不做', () => {
    applyRunStepMessage(client, message(startEvents(1, 'c1')), t)
    expect(cached(client)).toBeUndefined()
    expect(client.getQueryState(matterRunStepsKey(PID))).toBeUndefined()
  })

  test('applied：一条消息里的多条事件逐条归并后同步写回', () => {
    seedRun(0)
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    applyRunStepMessage(client, message(startEvents(1, 'c1')), t)
    const run = cached(client)![0]!.run
    expect(run.seq).toBe(3)
    expect(run.phase).toBe('running')
    expect(run.steps).toHaveLength(1)
    expect(run.steps[0]).toMatchObject({ id: 'c1', status: 'running' })
    expect(run.steps[0]!.calls).toMatchObject([{ id: 'c1', status: 'running' }])
    expect(invalidate).not.toHaveBeenCalled()
  })

  test('结束先到：一条消息五条事件，一次写回完成的步骤', () => {
    seedRun(0)
    applyRunStepMessage(client, message([...startEvents(1, 'c1'), ...endEvents(4, 'c1')]), t)
    const run = cached(client)![0]!.run
    expect(run.seq).toBe(5)
    expect(run.steps[0]).toMatchObject({ status: 'done' })
    expect(run.steps[0]!.calls[0]).toMatchObject({ status: 'done', durationMs: 420 })
    expect(run.steps[0]!.calls[0]!.result).toBeUndefined()
  })

  test('执行中的缓存上归并一条 step-failed：那一步失败，整轮仍是 running', () => {
    seedRun(0)
    applyRunStepMessage(client, message([...startEvents(1, 'c1'), ...endEvents(4, 'c1', false)]), t)
    const run = cached(client)![0]!.run
    expect(run.steps[0]).toMatchObject({ id: 'c1', status: 'failed' })
    expect(run.phase).toBe('running')
    // 接着做下一步，整轮照样是 running
    applyRunStepMessage(client, message(startEvents(6, 'c2')), t)
    expect(cached(client)![0]!.run).toMatchObject({ phase: 'running', seq: 8 })
  })

  test('duplicate：已归并的序号再来一次，缓存不变', () => {
    seedRun(0)
    applyRunStepMessage(client, message(startEvents(1, 'c1')), t)
    const before = cached(client)
    applyRunStepMessage(client, message(startEvents(1, 'c1')), t)
    expect(cached(client)).toBe(before)
  })

  test('gap：序号断档，让这个键失效，不写回', () => {
    seedRun(0)
    const before = cached(client)
    applyRunStepMessage(client, message(endEvents(4, 'c1')), t)
    expect(cached(client)).toBe(before)
    expect(client.getQueryState(matterRunStepsKey(PID))?.isInvalidated).toBe(true)
  })

  test('缓存里没有这一轮（新一轮开始）：让这个键失效', () => {
    seedRun(0)
    applyRunStepMessage(client, message(startEvents(1, 'c1'), 'job:32'), t)
    expect(client.getQueryState(matterRunStepsKey(PID))?.isInvalidated).toBe(true)
  })

  test('另一件事项的缓存不动', () => {
    seedRun(0)
    client.setQueryData(matterRunStepsKey('MAT-0099'), [])
    applyRunStepMessage(client, { ...message(startEvents(1, 'c1')), public_id: 'MAT-0099' }, t)
    expect(client.getQueryState(matterRunStepsKey('MAT-0099'))?.isInvalidated).toBe(true)
    expect(cached(client)![0]!.run.seq).toBe(0)
  })

  test('载荷形状不对：忽略', () => {
    seedRun(0)
    applyRunStepMessage(client, { public_id: PID }, t)
    applyRunStepMessage(client, null, t)
    expect(cached(client)![0]!.run.seq).toBe(0)
  })
})

describe('SSE 写缓存和快照重取交错', () => {
  const key = matterRunStepsKey(PID)

  function doneStep(i: number): MatterRunStepsSnapshotDto['steps'][number] {
    return {
      call_id: `c${i}`,
      tool_name: 'email_search',
      caption: null,
      state: 'done',
      started_at_ms: T0 + i,
      duration_ms: 10
    }
  }

  /**
   * 假服务端：先把步骤提交进库、再发事件；每个请求拿到的是它发起那一刻的库，
   * 响应停在途中，由测试手动放行
   */
  function fakeServer() {
    // 前五步都做完了，每步五条事件
    let db = snapshot({ seq: 25, steps: [1, 2, 3, 4, 5].map(doneStep) })
    const pending: Array<() => void> = []
    let requests = 0
    const queryFn = (): Promise<MatterRunStepsEntry[]> => {
      requests += 1
      const snap = db
      return new Promise((resolve) => pending.push(() => resolve([snapshotToEntry(snap, t)])))
    }
    return {
      queryFn,
      get requests() {
        return requests
      },
      /** 第六步开始：先入库，再把事件交给前端 */
      startStep6(client: QueryClient): void {
        const running = { ...doneStep(6), state: 'running' as const, duration_ms: null }
        db = { ...db, seq: 28, steps: [...db.steps, running] }
        applyRunStepMessage(client, message(startEvents(26, 'c6')), t)
      },
      /** 只放行最早发出的那个请求 */
      async releaseOldest(): Promise<void> {
        pending.shift()?.()
        await new Promise((resolve) => setTimeout(resolve, 0))
      },
      /** 放行所有途中的请求，直到没有新请求、这个键也不在取数 */
      async drain(client: QueryClient): Promise<void> {
        for (let round = 0; round < 10; round += 1) {
          pending.splice(0).forEach((release) => release())
          await new Promise((resolve) => setTimeout(resolve, 0))
          if (pending.length === 0 && client.getQueryState(key)?.fetchStatus === 'idle') return
        }
        throw new Error('请求一直没放行完')
      }
    }
  }

  async function mount(server: ReturnType<typeof fakeServer>) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    // 同 useMatterRunSteps：有一个活跃的观察者，失效时才会重取
    const observer = new QueryObserver(client, {
      queryKey: key,
      queryFn: server.queryFn,
      staleTime: 30_000
    })
    const unsubscribe = observer.subscribe(() => {})
    await server.drain(client)
    expect(cached(client)![0]!.run.seq).toBe(25)
    return { client, unsubscribe }
  }

  test('重取途中到了下一步的事件：旧快照返回后，这一步仍在缓存里', async () => {
    const server = fakeServer()
    const { client, unsubscribe } = await mount(server)
    try {
      // 别处（如 refreshMatter）让快照重取，请求发出时库里只有五步
      void client.invalidateQueries({ queryKey: key })
      expect(client.getQueryState(key)?.fetchStatus).toBe('fetching')
      server.startStep6(client)
      // 发在事件之前的那个请求带着旧快照返回，第六步不能从界面上消失
      await server.releaseOldest()
      expect(cached(client)![0]!.run.steps.map((s) => s.id)).toContain('c6')
      await server.drain(client)
      const run = cached(client)![0]!.run
      expect(run.steps.map((s) => s.id)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6'])
      expect(run.seq).toBe(28)
    } finally {
      unsubscribe()
    }
  })

  test('不在重取时：事件直接写缓存，不发请求', async () => {
    const server = fakeServer()
    const { client, unsubscribe } = await mount(server)
    try {
      const requestsBefore = server.requests
      server.startStep6(client)
      await server.drain(client)
      expect(server.requests).toBe(requestsBefore)
      expect(client.getQueryState(key)?.isInvalidated).toBe(false)
      expect(cached(client)![0]!.run.steps.map((s) => s.id)).toContain('c6')
    } finally {
      unsubscribe()
    }
  })
})
