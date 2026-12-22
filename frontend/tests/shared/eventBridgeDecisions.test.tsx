// @vitest-environment happy-dom
//
// 决策队列和步骤流的 SSE、IPC 接线（阶段 1B 契约 2.8、6.6）。

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const { bridge } = vi.hoisted(() => ({
  bridge: {
    onEvent: (_event: unknown): void => {},
    onTurnPersisted: (_payload: unknown): void => {},
    turnDisposed: 0
  }
}))
vi.mock('@shared/hooks/useMailApi', () => {
  const api = {
    events: {
      status: () => new Promise(() => {}),
      onStatus: () => () => {},
      onEvent: (handler: (event: unknown) => void) => {
        bridge.onEvent = handler
        return () => {}
      }
    },
    chat: {
      onTurnPersisted: (handler: (payload: unknown) => void) => {
        bridge.onTurnPersisted = handler
        return () => {
          bridge.turnDisposed += 1
        }
      }
    }
  }
  return { useMailApi: () => api }
})

import {
  matterRunStepsKey,
  snapshotToEntry,
  type MatterRunStepsEntry
} from '@shared/components/matters/steps/runSteps'
import { useEventBridge } from '@shared/hooks/useEventBridge'
import i18n from '@shared/i18n'
import { qk } from '@shared/lib/queryKeys'

const DECISIONS = qk.decisions.list({})
const PID = 'MAT-0044'

function mount(qc: QueryClient) {
  return renderHook(() => useEventBridge(), {
    wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  })
}

function emit(event_type: string, data: Record<string, unknown> = {}): void {
  act(() => bridge.onEvent({ event_type, internal_id: null, data }))
}

function invalidated(qc: QueryClient, key: readonly unknown[]): boolean | undefined {
  return qc.getQueryState(key)?.isInvalidated
}

function seedSteps(qc: QueryClient): void {
  const entry = snapshotToEntry(
    {
      run_id: 'job:31',
      job_id: 31,
      dispatch_id: 5,
      item_id: 12,
      dispatch_state: 'running',
      outcome: 'running',
      seq: 0,
      steps: []
    },
    i18n.t
  )
  qc.setQueryData(matterRunStepsKey(PID), [entry])
}

beforeEach(() => {
  vi.useFakeTimers()
  bridge.turnDisposed = 0
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('决策队列的失效', () => {
  test.each([
    ['matter.changed', { public_id: PID }],
    ['matter.changed', {}],
    ['matter.attention', {}],
    ['matter.notify', { public_id: PID }],
    ['matter.item.dispatch.changed', { public_id: PID, dispatch_id: 5 }],
    ['matter.item.dispatch.changed', {}],
    ['agent.run.changed', {}]
  ])('%s %j → qk.decisions 经防抖失效', (eventType, data) => {
    const qc = new QueryClient()
    qc.setQueryData(DECISIONS, {})
    mount(qc)
    emit(eventType, data)
    // 防抖：同步时还没失效
    expect(invalidated(qc, DECISIONS)).toBe(false)
    act(() => void vi.advanceTimersByTime(1000))
    expect(invalidated(qc, DECISIONS)).toBe(true)
  })

  test.each([
    ['matter.changed', { public_id: PID }, true, true],
    ['matter.item.dispatch.changed', { public_id: PID, dispatch_id: 5 }, true, true],
    ['assistant.changed', { scope: 'suggestions' }, true, true],
    ['assistant.changed', { scope: 'status' }, false, true],
    ['assistant.changed', { scope: 'presence' }, false, false],
    ['agent.run.changed', {}, false, true]
  ])('%s %j → 任务页 %s、已替你做的 %s，连发几条只刷一次', (eventType, data, tasks, activity) => {
    const qc = new QueryClient()
    qc.setQueryData(qk.matters.tasks(), {})
    qc.setQueryData(qk.assistant.activity(), {})
    mount(qc)
    const spy = vi.spyOn(qc, 'invalidateQueries')
    for (let n = 0; n < 5; n += 1) emit(eventType, data)
    expect(invalidated(qc, qk.matters.tasks())).toBe(false)
    expect(invalidated(qc, qk.assistant.activity())).toBe(false)
    act(() => void vi.advanceTimersByTime(1000))
    const times = (key: readonly unknown[]): number =>
      spy.mock.calls.filter(([f]) => JSON.stringify(f?.queryKey) === JSON.stringify(key)).length
    expect(times(qk.matters.tasks())).toBe(tasks ? 1 : 0)
    expect(times(qk.assistant.activity())).toBe(activity ? 1 : 0)
    expect(invalidated(qc, qk.matters.tasks())).toBe(tasks)
    expect(invalidated(qc, qk.assistant.activity())).toBe(activity)
  })

  test('IPC chat:turn-persisted → qk.decisions 经防抖失效；卸载时取消订阅', () => {
    const qc = new QueryClient()
    qc.setQueryData(DECISIONS, {})
    const { unmount } = mount(qc)
    act(() => bridge.onTurnPersisted({ sessionId: 64, status: 'paused', runId: null }))
    expect(invalidated(qc, DECISIONS)).toBe(false)
    act(() => void vi.advanceTimersByTime(1000))
    expect(invalidated(qc, DECISIONS)).toBe(true)
    unmount()
    expect(bridge.turnDisposed).toBe(1)
  })

  test('matter.run.step 不让 qk.decisions 失效', () => {
    const qc = new QueryClient()
    qc.setQueryData(DECISIONS, {})
    seedSteps(qc)
    mount(qc)
    emit('matter.run.step', {
      public_id: PID,
      item_id: 12,
      dispatch_id: 5,
      run_id: 'job:31',
      events: [{ seq: 1, at_ms: 1, type: 'step-add', call_id: 'c1', tool_name: 'email_search' }]
    })
    act(() => void vi.advanceTimersByTime(1000))
    expect(invalidated(qc, DECISIONS)).toBe(false)
  })
})

describe('步骤缓存', () => {
  test('matter.run.step 同步写缓存，不经计时器', () => {
    const qc = new QueryClient()
    seedSteps(qc)
    mount(qc)
    emit('matter.run.step', {
      public_id: PID,
      item_id: 12,
      dispatch_id: 5,
      run_id: 'job:31',
      events: [
        { seq: 1, at_ms: 1, type: 'step-add', call_id: 'c1', tool_name: 'email_search' },
        { seq: 2, at_ms: 1, type: 'step-start', call_id: 'c1', caption: '合同' },
        { seq: 3, at_ms: 1, type: 'tool-start', call_id: 'c1', tool_name: 'email_search' }
      ]
    })
    const run = qc.getQueryData<MatterRunStepsEntry[]>(matterRunStepsKey(PID))![0]!.run
    expect(run.seq).toBe(3)
    expect(run.steps[0]).toMatchObject({ id: 'c1', status: 'running', work: '合同' })
  })

  test('matter.item.dispatch.changed → 这件事项的步骤键经防抖失效，别的事项不动', () => {
    const qc = new QueryClient()
    seedSteps(qc)
    qc.setQueryData(matterRunStepsKey('MAT-0099'), [])
    mount(qc)
    emit('matter.item.dispatch.changed', { public_id: PID, dispatch_id: 5 })
    expect(invalidated(qc, matterRunStepsKey(PID))).toBe(false)
    act(() => void vi.advanceTimersByTime(1000))
    expect(invalidated(qc, matterRunStepsKey(PID))).toBe(true)
    expect(invalidated(qc, matterRunStepsKey('MAT-0099'))).toBe(false)
  })

  test('matter.changed 经 refreshMatter 让这件事项的步骤键失效，别的事项不动', () => {
    const qc = new QueryClient()
    seedSteps(qc)
    qc.setQueryData(matterRunStepsKey('MAT-0099'), [])
    mount(qc)
    emit('matter.changed', { public_id: PID })
    act(() => void vi.advanceTimersByTime(1000))
    expect(invalidated(qc, matterRunStepsKey(PID))).toBe(true)
    expect(invalidated(qc, matterRunStepsKey('MAT-0099'))).toBe(false)
  })
})

describe('assistant.changed 按 scope 失效', () => {
  const KEYS = {
    decisions: qk.decisions.list({}),
    status: qk.assistant.status(),
    brief: qk.assistant.brief(),
    briefOtherDay: qk.assistant.brief('2026-12-19'),
    metrics: qk.assistant.metrics(),
    metricsOtherRange: qk.assistant.metrics(30),
    settings: qk.assistant.settings()
  }

  function setup() {
    const qc = new QueryClient()
    for (const key of Object.values(KEYS)) qc.setQueryData(key, {})
    mount(qc)
    return qc
  }

  function hit(qc: QueryClient): string[] {
    return Object.entries(KEYS)
      .filter(([, key]) => invalidated(qc, key) === true)
      .map(([name]) => name)
      .sort()
  }

  test.each([
    ['suggestions', ['decisions', 'status']],
    ['brief', ['brief', 'briefOtherDay']],
    ['status', ['metrics', 'metricsOtherRange', 'status']]
  ])('scope=%s', (scope, expected) => {
    const qc = setup()
    emit('assistant.changed', { scope })
    expect(hit(qc)).toEqual([])
    act(() => void vi.advanceTimersByTime(1000))
    expect(hit(qc)).toEqual([...expected].sort())
  })

  test.each([[{ scope: 'other' }], [{}], [{ scope: 3 }]])('未知载荷 %j 不失效任何东西', (data) => {
    const qc = setup()
    emit('assistant.changed', data)
    act(() => void vi.advanceTimersByTime(1000))
    expect(hit(qc)).toEqual([])
  })
})
