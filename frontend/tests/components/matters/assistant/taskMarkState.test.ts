// 行动项行助手标记的状态映射（阶段 1B 契约 7.2）。

import { expect, test } from 'vitest'

import type { MatterItemDispatch } from '@shared/api/types/matter'
import { taskMarkState } from '@shared/components/matters/assistant/taskMarkState'
import type { MatterRunStepsEntry } from '@shared/components/matters/steps/runSteps'

const dispatch = (state: MatterItemDispatch['state']): MatterItemDispatch =>
  ({ id: 5, state }) as MatterItemDispatch

const entry = (phase: MatterRunStepsEntry['run']['phase']): MatterRunStepsEntry => ({
  run: { id: 'job:1', phase, activity: 'running', steps: [], outputs: [], seq: 1 },
  dispatchId: 5,
  jobId: 1,
  itemId: 7,
  outcome: 'running',
  errorCode: null,
  planGoal: null,
  waitingOn: null,
  endClass: null,
  resumable: false,
  budgetUsd: null,
  spentUsd: 0,
  publicId: null
})

test('有快照时按快照取：跑着、完成、失败、停下', () => {
  expect(taskMarkState(dispatch('running'), entry('running'))).toBe('running')
  expect(taskMarkState(dispatch('done'), entry('done'))).toBe('done')
  expect(taskMarkState(dispatch('failed'), entry('failed'))).toBe('error')
  expect(taskMarkState(dispatch('canceled'), entry('stopped'))).toBe('stuck')
})

test('等回答：快照里是「跑完了」，标记仍以派发为准显示「在等我」', () => {
  expect(taskMarkState(dispatch('awaiting_input'), entry('done'))).toBe('waiting')
  expect(taskMarkState(dispatch('awaiting_input'), undefined)).toBe('waiting')
})

test('没有快照时按派发状态', () => {
  expect(taskMarkState(dispatch('queued'), undefined)).toBe('resting')
  expect(taskMarkState(dispatch('running'), undefined)).toBe('running')
  expect(taskMarkState(dispatch('failed'), undefined)).toBe('error')
  expect(taskMarkState(dispatch('canceled'), undefined)).toBe('stuck')
  expect(taskMarkState(dispatch('proposed'), undefined)).toBe('resting')
})

test('别的派发的快照不借来用', () => {
  expect(taskMarkState(dispatch('queued'), { ...entry('running'), dispatchId: 6 })).toBe('resting')
})
