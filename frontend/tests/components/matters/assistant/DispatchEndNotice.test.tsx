// @vitest-environment happy-dom
//
// 事项页派发非正常结束的说明和「继续」（阶段 3 契约 10.2、10.3、8.6、10.4）。
// 请求在 http_client 这一层拦下，看线上真正发出去的路径和请求体。

import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  navigate: vi.fn(),
  openSession: vi.fn(),
  listSessions: vi.fn(),
  status: { limit_usd: 20, spent_usd: 3 },
  settings: { task_budget_usd: 5 }
}))

vi.mock('@shared/api/http_client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/api/http_client')>()),
  request: mocks.request
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => mocks.navigate }))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ chat: { listAllSessions: mocks.listSessions } })
}))
vi.mock('@shared/state/ai-chat-panel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/state/ai-chat-panel')>()),
  requestOpenAgentSession: mocks.openSession
}))

import { SharedMotionContext, defaultMotionEnv } from '@shared/agent-activity/motion-env'
import { MatterAssistantWork } from '@shared/components/matters/assistant/MatterAssistantWork'
import {
  snapshotToEntry,
  type MatterRunStepsEntry
} from '@shared/components/matters/steps/runSteps'
import i18n from '@shared/i18n'
import { qk } from '@shared/lib/queryKeys'
import type { MatterRunStepsSnapshotDto } from '@shared/types/openapi.gen'

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

let resumeResult: () => Promise<unknown>

beforeEach(() => {
  mocks.request.mockReset()
  mocks.navigate.mockReset()
  mocks.openSession.mockReset()
  mocks.listSessions.mockReset()
  mocks.listSessions.mockResolvedValue([{ id: 88, agent_job_id: '31' }])
  mocks.status.spent_usd = 3
  resumeResult = () => Promise.resolve({ matter: {} })
  mocks.request.mockImplementation((_base: string, method: string, path: string) => {
    if (path === '/assistant/status') return Promise.resolve({ task_budget: { ...mocks.status } })
    if (path === '/assistant/settings') return Promise.resolve({ ...mocks.settings })
    if (method === 'POST' && path.endsWith('/resume')) return resumeResult()
    return Promise.resolve({ items: [] })
  })
})

afterEach(() => {
  cleanup()
})

const T0 = 1_000_000

function entryOf(patch: Partial<MatterRunStepsSnapshotDto>): MatterRunStepsEntry {
  return snapshotToEntry(
    {
      run_id: 'job:31',
      job_id: 31,
      dispatch_id: 5,
      item_id: 12,
      dispatch_state: 'failed',
      outcome: 'failed',
      started_at_ms: T0,
      seq: 3,
      steps: [],
      resumable: true,
      spent_usd: 0,
      ...patch
    },
    i18n.t.bind(i18n),
    'M-1'
  )
}

function renderWork(
  entry: MatterRunStepsEntry,
  opts: { reduced?: boolean; client?: QueryClient } = {}
): QueryClient {
  const client = opts.client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <SharedMotionContext.Provider value={defaultMotionEnv(opts.reduced ?? false)}>
        <MatterAssistantWork
          entries={[entry]}
          itemTitles={new Map([[12, '推进联调']])}
          onGoAnswer={() => {}}
        />
      </SharedMotionContext.Provider>
    </QueryClientProvider>
  )
  return client
}

const statusLoaded = async (): Promise<void> => {
  await waitFor(() =>
    expect(mocks.request.mock.calls.some((c) => c[2] === '/assistant/status')).toBe(true)
  )
  await new Promise((resolve) => setTimeout(resolve, 20))
}
const notice = (): HTMLElement =>
  screen.getByTestId('matter-assistant-work').querySelector('[data-end-notice]')!
const actions = (): string[] =>
  [...notice().querySelectorAll('[data-end-action]')].map((b) => b.textContent ?? '')
const button = (name: string): HTMLElement => screen.getByRole('button', { name })
const resumeCalls = (): unknown[][] =>
  mocks.request.mock.calls.filter((c) => c[1] === 'POST' && String(c[2]).endsWith('/resume'))
const resumeBody = (): Record<string, unknown> =>
  (resumeCalls()[0]![3] as { body: Record<string, unknown> }).body

describe('五类各自的主句和按钮', () => {
  test('失败：说明沿用错误说明，按钮「重试」「查看记录」', async () => {
    renderWork(entryOf({ end_class: 'failed', error_code: 'E_QUOTA' }))
    expect(notice().querySelector('[data-end-sentence]')!.textContent).toBe(
      `这一轮没有完成：${i18n.t('runErrors.E_QUOTA')}。`
    )
    expect(actions()).toEqual(['重试', '查看记录'])
  })

  test('被停止：「已停下。」和「继续」', () => {
    renderWork(entryOf({ end_class: 'stopped', outcome: 'stopped', dispatch_state: 'canceled' }))
    expect(notice().querySelector('[data-end-sentence]')!.textContent).toBe('已停下。')
    expect(actions()).toEqual(['继续'])
  })

  test('被截断、每任务：显示冻结的上限，按钮带当前设置的每任务上限', async () => {
    renderWork(entryOf({ end_class: 'truncated', error_code: 'E_BUDGET_TASK', budget_usd: 2 }))
    expect(notice().querySelector('[data-end-sentence]')!.textContent).toBe(
      '受阻：这个任务已经花到上限 $2.00。'
    )
    await waitFor(() => expect(actions()).toEqual(['再给 $5.00，继续']))
  })

  test('被截断、每日、当前确实用完：每日总额的原句，按钮「去设置」「继续」', async () => {
    mocks.status.spent_usd = 20
    renderWork(entryOf({ end_class: 'truncated', error_code: 'E_BUDGET_DAILY' }))
    await waitFor(() =>
      expect(notice().querySelector('[data-end-sentence]')!.textContent).toBe(
        '受阻：今天的任务预算 $20.00 已经用完。'
      )
    )
    expect(actions()).toEqual(['去设置', '继续'])
  })

  test('被截断、每日、已经恢复：不再说「今天…用完」，改说停下时的情况', async () => {
    renderWork(entryOf({ end_class: 'truncated', error_code: 'E_BUDGET_DAILY' }))
    await statusLoaded()
    expect(notice().querySelector('[data-end-sentence]')!.textContent).toBe(
      '受阻：这一轮停下时，当天的任务预算已经用完。现在可以继续。'
    )
    expect(notice().textContent).not.toContain('今天')
  })

  test('被截断、每日、读不到状态：同样用不说「今天」的句子', async () => {
    mocks.request.mockImplementation((_b: string, _m: string, path: string) =>
      path === '/assistant/status' ? Promise.reject(new Error('x')) : Promise.resolve({ items: [] })
    )
    renderWork(entryOf({ end_class: 'truncated', error_code: 'E_BUDGET_DAILY' }))
    expect(notice().querySelector('[data-end-sentence]')!.textContent).toContain('当天的任务预算')
    expect(notice().textContent).not.toContain('今天')
  })

  test('英文：每日恢复后的句子', async () => {
    await i18n.changeLanguage('en-US')
    try {
      renderWork(entryOf({ end_class: 'truncated', error_code: 'E_BUDGET_DAILY' }))
      expect(notice().querySelector('[data-end-sentence]')!.textContent).toBe(
        "Blocked: the day's task budget was used up when this round stopped. It can continue now."
      )
    } finally {
      await i18n.changeLanguage('zh-CN')
    }
  })

  test('被截断、超时：「这一轮超过 30 分钟，被截断了。」和「继续」', () => {
    renderWork(entryOf({ end_class: 'truncated', error_code: 'E_RUN_TIMEOUT' }))
    expect(notice().querySelector('[data-end-sentence]')!.textContent).toBe(
      '这一轮超过 30 分钟，被截断了。'
    )
    expect(actions()).toEqual(['继续'])
  })

  test('结果未知：提示先看记录；按钮「查看记录」「确认过了，继续」', () => {
    renderWork(entryOf({ end_class: 'unknown' }))
    expect(notice().querySelector('[data-end-sentence]')!.textContent).toBe(
      '这一轮在操作资料库、存回信草稿或操作别的应用时中断，可能已经改动了，请先打开记录确认。'
    )
    expect(actions()).toEqual(['查看记录', '确认过了，继续'])
  })

  test('从未开始：排队失败、任务状态变了各有自己的说明，没有重复标点', () => {
    renderWork(entryOf({ end_class: 'never_started', error_code: 'E_ENQUEUE_FAILED' }))
    expect(notice().querySelector('[data-end-sentence]')!.textContent).toBe(
      '这一轮没有开始：没能排进队列。'
    )
    expect(actions()).toEqual(['重新开始'])
    cleanup()
    for (const code of [
      'E_SPEC_AGENT_INVALID',
      'E_SPEC_NOT_FOUND',
      'E_DISPATCH_CLAIM_FAILED',
      'E_ITEM_DISPATCH_MISSING'
    ]) {
      renderWork(entryOf({ end_class: 'never_started', error_code: code }))
      expect(notice().querySelector('[data-end-sentence]')!.textContent).toBe(
        '这一轮没有开始：开始前任务的状态变了。'
      )
      cleanup()
    }
  })

  test('其余错误码沿用通用说明，句末标点只留一个', () => {
    renderWork(entryOf({ end_class: 'never_started', error_code: 'E_NOT_IMPLEMENTED' }))
    const text = notice().querySelector('[data-end-sentence]')!.textContent!
    expect(text.endsWith('。')).toBe(true)
    expect(text).not.toMatch(/[。.！!]{2}/)
    cleanup()
    renderWork(entryOf({ end_class: 'failed', error_code: 'E_SPEC_AGENT_INVALID' }))
    const failed = notice().querySelector('[data-end-sentence]')!.textContent!
    expect(failed).toContain(
      i18n.t('agents.custom.runs.specInvalidHint').replace(/[。.！!]+$/u, '')
    )
    expect(failed).not.toMatch(/[。.！!]{2}/)
  })

  test('英文：标点同样只留一个', async () => {
    await i18n.changeLanguage('en-US')
    try {
      renderWork(entryOf({ end_class: 'failed', error_code: 'E_SPEC_AGENT_INVALID' }))
      expect(notice().querySelector('[data-end-sentence]')!.textContent).not.toMatch(/[.!。]{2}/)
      cleanup()
      renderWork(entryOf({ end_class: 'never_started', error_code: 'E_ENQUEUE_FAILED' }))
      expect(notice().querySelector('[data-end-sentence]')!.textContent).toBe(
        'This round did not start: it could not be queued.'
      )
    } finally {
      await i18n.changeLanguage('zh-CN')
    }
  })

  test('英文界面有同样的文字', async () => {
    await i18n.changeLanguage('en-US')
    try {
      renderWork(entryOf({ end_class: 'unknown' }))
      expect(actions()).toEqual(['View record', 'Checked, continue'])
    } finally {
      await i18n.changeLanguage('zh-CN')
    }
  })
})

describe('什么时候不显示、什么按钮不出现', () => {
  test('end_class 为空时不显示', () => {
    renderWork(entryOf({ dispatch_state: 'done', outcome: 'completed' }))
    expect(
      screen.getByTestId('matter-assistant-work').querySelector('[data-end-notice]')
    ).toBeNull()
  })

  test.each([
    ['unknown', undefined, ['查看记录']],
    ['failed', 'E_AGENT', ['查看记录']],
    ['stopped', undefined, []],
    ['truncated', 'E_BUDGET_TASK', []],
    ['never_started', 'E_ENQUEUE_FAILED', []]
  ] as const)('resumable 为假时 %s 没有会发继续请求的按钮', (endClass, code, expected) => {
    renderWork(entryOf({ end_class: endClass, error_code: code, resumable: false }))
    expect(actions()).toEqual(expected)
  })

  test('接口没返回 resumable 时按不能继续', () => {
    const e = entryOf({ end_class: 'failed', error_code: 'E_AGENT' })
    renderWork({ ...e, resumable: false })
    expect(actions()).toEqual(['查看记录'])
  })
})

describe('继续请求的参数', () => {
  test('普通继续：带 mutation，不带额外字段', async () => {
    renderWork(entryOf({ end_class: 'stopped' }))
    fireEvent.click(button('继续'))
    await waitFor(() => expect(resumeCalls()).toHaveLength(1))
    expect(resumeCalls()[0]![2]).toBe('/matters/M-1/item-dispatches/5/resume')
    const body = resumeBody()
    expect(Object.keys(body).sort()).toEqual(['mutation'])
    expect(body.mutation).toMatchObject({ source: 'desktop_ui' })
    expect((body.mutation as { idempotency_key: string }).idempotency_key).toBeTruthy()
  })

  test('每任务受阻：带 extra_budget_usd，值是当前设置的每任务上限', async () => {
    renderWork(entryOf({ end_class: 'truncated', error_code: 'E_BUDGET_TASK', budget_usd: 2 }))
    await waitFor(() => expect(button('再给 $5.00，继续').getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(button('再给 $5.00，继续'))
    await waitFor(() => expect(resumeCalls()).toHaveLength(1))
    expect(resumeBody().extra_budget_usd).toBe(5)
    expect('acknowledge_unknown' in resumeBody()).toBe(false)
  })

  test('每任务上限还没读到时按钮不可点，也不发请求', () => {
    mocks.request.mockImplementation((_b: string, _m: string, path: string) =>
      path === '/assistant/settings' ? new Promise(() => {}) : Promise.resolve({ items: [] })
    )
    renderWork(entryOf({ end_class: 'truncated', error_code: 'E_BUDGET_TASK' }))
    const b = notice().querySelector<HTMLElement>('[data-end-action="resume-with-budget"]')!
    expect(b.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(b)
    expect(resumeCalls()).toHaveLength(0)
  })

  test('结果未知：「确认过了，继续」带 acknowledge_unknown，没有别的按钮会发请求', async () => {
    renderWork(entryOf({ end_class: 'unknown' }))
    fireEvent.click(button('查看记录'))
    expect(resumeCalls()).toHaveLength(0)
    fireEvent.click(button('确认过了，继续'))
    await waitFor(() => expect(resumeCalls()).toHaveLength(1))
    expect(resumeBody().acknowledge_unknown).toBe(true)
    expect('extra_budget_usd' in resumeBody()).toBe(false)
  })

  test('其它类别不带 acknowledge_unknown', async () => {
    renderWork(entryOf({ end_class: 'never_started', error_code: 'E_ENQUEUE_FAILED' }))
    fireEvent.click(button('重新开始'))
    await waitFor(() => expect(resumeCalls()).toHaveLength(1))
    expect('acknowledge_unknown' in resumeBody()).toBe(false)
  })

  // 界面显示的类和服务端收到请求时判的类可能不一致：普通按钮一旦带了确认标记，
  // 就能绕过「结果未知」的确认
  test.each([
    ['重试', { end_class: 'failed', error_code: 'E_AGENT' }],
    ['继续', { end_class: 'stopped' }],
    ['继续', { end_class: 'truncated', error_code: 'E_RUN_TIMEOUT' }],
    ['继续', { end_class: 'truncated', error_code: 'E_BUDGET_DAILY' }],
    ['重新开始', { end_class: 'never_started', error_code: 'E_ENQUEUE_FAILED' }],
    ['再给 $5.00，继续', { end_class: 'truncated', error_code: 'E_BUDGET_TASK', budget_usd: 2 }]
  ] as const)('「%s」的请求体里没有 acknowledge_unknown 这个键', async (label, patch) => {
    renderWork(entryOf(patch))
    await waitFor(() => expect(button(label).getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(button(label))
    await waitFor(() => expect(resumeCalls()).toHaveLength(1))
    expect('acknowledge_unknown' in resumeBody()).toBe(false)
  })

  test('请求进行中再点不会重复发', async () => {
    let finish: (v: unknown) => void = () => {}
    resumeResult = () => new Promise((resolve) => (finish = resolve))
    renderWork(entryOf({ end_class: 'stopped' }))
    fireEvent.click(button('继续'))
    await waitFor(() => expect(resumeCalls()).toHaveLength(1))
    fireEvent.click(button('继续'))
    fireEvent.click(button('继续'))
    // mutate 要过几个微任务才调到请求函数，等一拍再数
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(resumeCalls()).toHaveLength(1)
    expect(button('继续').getAttribute('aria-busy')).toBe('true')
    finish({ matter: {} })
  })

  test('成功后刷新这件事项的步骤快照和派发状态', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const spy = vi.spyOn(client, 'invalidateQueries')
    renderWork(entryOf({ end_class: 'stopped' }), { client })
    fireEvent.click(button('继续'))
    await waitFor(() => {
      const keys = spy.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey))
      expect(keys).toContain(JSON.stringify(qk.matters.runSteps('M-1')))
      expect(keys).toContain(JSON.stringify(qk.matters.itemDispatches()))
    })
  })
})

describe('服务端 409 的本地化说明', () => {
  const rejectWith = (code: string, message: string): void => {
    resumeResult = () => Promise.reject(Object.assign(new Error(message), { code }))
  }
  const cases: [string, string][] = [
    ['E_BUDGET_TASK', 'matters.errors.budgetTask'],
    ['E_BUDGET_DAILY', 'matters.errors.budgetDaily'],
    ['E_DEP_BLOCKED', 'matters.errors.depBlocked'],
    ['E_DISPATCH_ACTIVE', 'matters.errors.dispatchActive'],
    ['E_INVALID_STATE', 'matters.errors.invalidState']
  ]
  test('失败后也刷新步骤快照和每日总额，按钮跟上最新状态', async () => {
    rejectWith('E_INVALID_STATE', 'raw')
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const spy = vi.spyOn(client, 'invalidateQueries')
    renderWork(entryOf({ end_class: 'stopped' }), { client })
    fireEvent.click(button('继续'))
    await waitFor(() => expect(notice().querySelector('[data-end-error]')).not.toBeNull())
    const keys = spy.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey))
    expect(keys).toContain(JSON.stringify(qk.matters.runSteps('M-1')))
    expect(keys).toContain(JSON.stringify(qk.assistant.status()))
  })

  test.each(cases)('%s 显示本地文案，不显示后端原文', async (code, key) => {
    rejectWith(code, 'raw backend english text')
    renderWork(entryOf({ end_class: 'stopped' }))
    fireEvent.click(button('继续'))
    await waitFor(() => expect(notice().querySelector('[data-end-error]')).not.toBeNull())
    expect(notice().querySelector('[data-end-error]')!.textContent).toBe(i18n.t(key))
    expect(notice().textContent).not.toContain('raw backend english text')
    // 出错后按钮恢复，可以再试
    expect(button('继续').getAttribute('aria-busy')).toBeNull()
  })
})

describe('每日总额用完', () => {
  test('用完时「继续」不可点，说明「明天 0 点后可以继续」，点了也不发请求', async () => {
    mocks.status.spent_usd = 20
    renderWork(entryOf({ end_class: 'truncated', error_code: 'E_BUDGET_DAILY' }))
    await waitFor(() => expect(notice().querySelector('[data-end-hint]')).not.toBeNull())
    expect(notice().querySelector('[data-end-hint]')!.textContent).toBe('明天 0 点后可以继续')
    const b = button('继续')
    expect(b.getAttribute('aria-disabled')).toBe('true')
    expect(b.getAttribute('aria-describedby')).toBe(notice().querySelector('[data-end-hint]')!.id)
    fireEvent.click(b)
    expect(resumeCalls()).toHaveLength(0)
  })

  test('没用完时「继续」可点，没有说明', async () => {
    renderWork(entryOf({ end_class: 'truncated', error_code: 'E_BUDGET_DAILY' }))
    await statusLoaded()
    expect(notice().querySelector('[data-end-hint]')).toBeNull()
    fireEvent.click(button('继续'))
    await waitFor(() => expect(resumeCalls()).toHaveLength(1))
  })

  test('「去设置」去设置页的事项分节', async () => {
    mocks.status.spent_usd = 20
    renderWork(entryOf({ end_class: 'truncated', error_code: 'E_BUDGET_DAILY' }))
    fireEvent.click(button('去设置'))
    expect(mocks.navigate).toHaveBeenCalledWith({ to: '/settings', search: { tab: 'matters' } })
  })
})

describe('查看记录', () => {
  test('打开这一轮的执行会话（按任务编号配对）', async () => {
    mocks.listSessions.mockResolvedValue([
      { id: 70, agent_job_id: '30' },
      { id: 88, agent_job_id: '31' }
    ])
    renderWork(entryOf({ end_class: 'unknown' }))
    await waitFor(() =>
      expect(
        notice().querySelector('[data-end-action="view-record"]')!.getAttribute('aria-disabled')
      ).toBeNull()
    )
    fireEvent.click(button('查看记录'))
    expect(mocks.openSession).toHaveBeenCalledWith(88)
    expect(mocks.navigate).toHaveBeenCalledWith({ to: '/sessions' })
  })

  test('找不到会话时不可点，也不跳转', async () => {
    mocks.listSessions.mockResolvedValue([{ id: 70, agent_job_id: '30' }])
    renderWork(entryOf({ end_class: 'failed', error_code: 'E_AGENT' }))
    await waitFor(() => expect(mocks.listSessions).toHaveBeenCalled())
    fireEvent.click(button('查看记录'))
    expect(mocks.openSession).not.toHaveBeenCalled()
    expect(mocks.navigate).not.toHaveBeenCalled()
  })
})

describe('动效与可访问性', () => {
  test('减少动效时说明照常出现，按钮可用键盘触发', async () => {
    renderWork(entryOf({ end_class: 'stopped' }), { reduced: true })
    const b = button('继续')
    b.focus()
    expect(document.activeElement).toBe(b)
    fireEvent.click(b)
    await waitFor(() => expect(resumeCalls()).toHaveLength(1))
  })

  test('出现时不抢焦点', () => {
    const before = document.activeElement
    renderWork(entryOf({ end_class: 'stopped' }))
    expect(document.activeElement).toBe(before)
  })
})
