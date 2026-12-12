// 从邮件线程建跟进 Agent：预填的触发条件只命中这一条线程，并且默认开着。
import { describe, expect, test } from 'vitest'

import {
  threadFollowupPrefill,
  useAgentsNavigation
} from '../../../src/shared/components/agents/navigation'

describe('threadFollowupPrefill', () => {
  test('只盯这一条线程，条件默认开着', () => {
    expect(threadFollowupPrefill('T-1', '跟进 Agent: 报价')).toEqual({
      key: 'thread:T-1',
      title: '跟进 Agent: 报价',
      trigger: { kind: 'email_filter', enabled: true, thread_ids: ['T-1'] }
    })
  })

  test('新建请求带着预填，clear 后一起清掉', () => {
    const prefill = threadFollowupPrefill('T-2', 'x')
    useAgentsNavigation.getState().openCreate(prefill)
    expect(useAgentsNavigation.getState()).toMatchObject({
      createRequested: true,
      createPrefill: prefill
    })
    useAgentsNavigation.getState().clear()
    expect(useAgentsNavigation.getState().createPrefill).toBeNull()
  })
})
