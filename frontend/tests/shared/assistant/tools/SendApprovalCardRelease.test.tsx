// @vitest-environment happy-dom
//
// 阶段 4 P4-9 — 发送卡的放行入口：放行标记和按实际窗口的倒计时、系统撤回的原因、
// 「本任务内」勾选（只读查询、批准前登记意图、409 取消勾选）、授权的撤销。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'

const api = vi.hoisted(() => ({
  email: { cancelScheduledSend: vi.fn(), getScheduledSend: vi.fn(), draft: vi.fn() }
}))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))
const { revokeStandingTaskGrant, toastFailure } = vi.hoisted(() => ({
  revokeStandingTaskGrant: vi.fn(),
  toastFailure: vi.fn()
}))
vi.mock('@shared/api/standingRules', () => ({ revokeStandingTaskGrant }))
vi.mock('@shared/lib/toastFailure', () => ({ toastFailure }))

import i18n from '@shared/i18n'
import { SendApprovalCard } from '@shared/assistant/tools/mail/SendApprovalCard'
import { __resetPendingSends } from '@shared/components/email/compose/pendingSends'
import { useComposeNewStore } from '@shared/state/compose-new'
import { useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const ARGS = {
  to: ['colleague@example.test'],
  subject: '报价确认结论',
  body_markdown: '单价 1280、交期 4 周。',
  internal_id: 51240
}

function mockProps(over: Partial<ToolCallMessagePartProps>): ToolCallMessagePartProps {
  return {
    type: 'tool-call',
    toolName: 'email_prepare_send',
    toolCallId: 'tc1',
    args: ARGS,
    argsText: '{}',
    result: undefined,
    isError: undefined,
    status: { type: 'requires-action', reason: 'interrupt' },
    approval: { id: 'apr-1' },
    addResult: vi.fn(),
    resume: vi.fn(),
    respondToApproval: vi.fn(),
    ...over
  } as unknown as ToolCallMessagePartProps
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

interface GatewayStub {
  /** GET 只读查询的回答；'fail' = 请求失败 */
  grantable: boolean | 'fail' | 'malformed'
  /** POST grant-intent 的状态码 */
  intentStatus: number
  /** 按顺序记下 POST 的路径 */
  posts: Array<{ path: string; body: Record<string, unknown> }>
}
let gw: GatewayStub

function wrap(node: React.ReactNode): React.JSX.Element {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return <QueryClientProvider client={qc}>{node}</QueryClientProvider>
}

beforeEach(() => {
  window.history.replaceState({}, '', '/?aiGatewayPort=8765')
  gw = { grantable: false, intentStatus: 200, posts: [] }
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname
    if (init?.method === 'POST') {
      gw.posts.push({ path, body: JSON.parse(init.body as string) })
      if (path.endsWith('/grant-intent') && gw.intentStatus !== 200) {
        return json({ error: 'E_GRANT_NOT_ALLOWED', reason: 'external_content' }, gw.intentStatus)
      }
      return json({ status: 'ok' })
    }
    if (gw.grantable === 'fail') throw new Error('offline')
    // 回答里没有 grantable 这个字段：拿不准，按不能设。
    if (gw.grantable === 'malformed') return json({ status: 'ok' })
    return json({ grantable: gw.grantable })
  })
  __resetPendingSends()
  useToastStore.getState().clear()
  revokeStandingTaskGrant.mockReset()
  toastFailure.mockReset()
  api.email.cancelScheduledSend.mockReset()
  api.email.getScheduledSend.mockReset()
  api.email.getScheduledSend.mockResolvedValue({ schedule_id: 'sch-1', status: 'pending' })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const queuedResult = (
  over: Record<string, unknown> = {},
  windowSeconds = 60
): Record<string, unknown> => ({
  internal_id: 51240,
  sent: false,
  scheduled: true,
  schedule_id: 'sch-1',
  send_at: new Date(Date.now() + windowSeconds * 1000).toISOString(),
  undo_window_seconds: windowSeconds,
  to: ['colleague@example.test'],
  cc: [],
  bcc: [],
  subject: '报价确认结论',
  body_markdown: '正文',
  ...over
})

function renderQueued(result: Record<string, unknown>): void {
  render(
    wrap(
      <SendApprovalCard
        {...mockProps({
          status: { type: 'complete' },
          approval: { id: 'apr-1', approved: true },
          result
        })}
      />
    )
  )
}

describe('放行标记和倒计时', () => {
  test('按规则放行：显示标记，倒计时按 60 秒窗口起算', () => {
    renderQueued(queuedResult({ released_by: 'standing_rule', release_hit_id: 3 }))
    expect(screen.getByText('按规则放行')).toBeTruthy()
    expect(screen.getByText(/^60 秒后发出/)).toBeTruthy()
    expect(screen.queryByText(/^10 秒后发出/)).toBeNull()
  })

  test('本任务内放行：显示「本任务内」标记', () => {
    renderQueued(queuedResult({ released_by: 'task_grant', release_hit_id: 4 }))
    expect(screen.getByText('本任务内')).toBeTruthy()
  })

  test('人批准的发送没有标记，和以前一样 10 秒', () => {
    renderQueued(queuedResult({}, 10))
    expect(screen.queryByText('按规则放行')).toBeNull()
    expect(screen.queryByText('本任务内')).toBeNull()
    expect(screen.getByText(/10 秒后发出/)).toBeTruthy()
  })

  test.each([
    ['standing_rule', 60],
    ['task_grant', 300]
  ])('%s 放行：待发提示写发出前等待的 %i 秒，不是 10 秒', (releasedBy, seconds) => {
    // 秒数按剩余时间取整：把时钟定住，结果不受机器忙闲影响。
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      renderQueued(queuedResult({ released_by: releasedBy, release_hit_id: 3 }, seconds))
      const titles = useToastStore.getState().items.map((x) => x.title)
      expect(titles).toContain(`「报价确认结论」${seconds} 秒后发给 colleague@example.test`)
      expect(titles.some((title) => /10 秒后发给/.test(title))).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  test.each([[10], [25]])(
    '人批准的发送（这一行 %i 秒后到点）：待发提示仍按固定的 10 秒',
    (seconds) => {
      renderQueued(queuedResult({}, seconds))
      expect(useToastStore.getState().items.map((x) => x.title)).toContain(
        '「报价确认结论」10 秒后发给 colleague@example.test'
      )
    }
  )

  test('放行的信第 30 秒在卡上撤销：和点待发提示的「撤销」相同，取消接口只调一次，内容放回写邮件', async () => {
    api.email.cancelScheduledSend.mockResolvedValue({ schedule_id: 'sch-1', status: 'cancelled' })
    useComposeNewStore.setState({ open: false })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      renderQueued(queuedResult({ released_by: 'standing_rule', release_hit_id: 3 }))
      await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)))
      expect(useToastStore.getState().items.some((x) => x.action?.kind === 'undo')).toBe(true)
      fireEvent.click(screen.getByRole('button', { name: '撤销' }))
      await waitFor(() => expect(useComposeNewStore.getState().open).toBe(true))
      expect(api.email.cancelScheduledSend).toHaveBeenCalledTimes(1)
      expect(api.email.cancelScheduledSend).toHaveBeenCalledWith('sch-1')
      expect(screen.queryByRole('button', { name: '撤销' })).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  test('放行的信到点之后卡才挂载：不出待发提示，卡上没有撤销', async () => {
    api.email.getScheduledSend.mockResolvedValue({ schedule_id: 'sch-1', status: 'sent' })
    renderQueued(queuedResult({ released_by: 'standing_rule', release_hit_id: 3 }, -5))
    await screen.findByText(/邮件已发送/)
    expect(useToastStore.getState().items).toHaveLength(0)
    expect(screen.queryByRole('button', { name: '撤销' })).toBeNull()
    expect(api.email.cancelScheduledSend).not.toHaveBeenCalled()
  })

  test('放行的信不在本窗口的待发提示里时撤销：直接向后台撤回', async () => {
    api.email.cancelScheduledSend.mockResolvedValue({ schedule_id: 'sch-1', status: 'cancelled' })
    renderQueued(queuedResult({ released_by: 'standing_rule', release_hit_id: 3 }))
    __resetPendingSends() // 本窗口没有登记这封
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    await waitFor(() => expect(api.email.cancelScheduledSend).toHaveBeenCalledWith('sch-1'))
    await waitFor(() => expect(screen.queryByRole('button', { name: '撤销' })).toBeNull())
    expect(useToastStore.getState().items.some((x) => x.title === '来不及撤销了')).toBe(false)
  })

  test('没被放行的信，待发提示已过时点撤销仍然说来不及', async () => {
    renderQueued(queuedResult({}, 10))
    __resetPendingSends()
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    await waitFor(() =>
      expect(useToastStore.getState().items.some((x) => x.title === '来不及撤销了')).toBe(true)
    )
    expect(api.email.cancelScheduledSend).not.toHaveBeenCalled()
  })
})

describe('系统撤回的原因', () => {
  test.each([
    ['rule_revoked', '规则已撤销'],
    ['grant_revoked', '授权已撤销'],
    ['restart', '应用重启'],
    ['app_quit', '应用退出'],
    ['stale', '到点后没能及时发出']
  ])('%s：显示「%s」，不给撤销，不显示后端原文', async (code, text) => {
    api.email.getScheduledSend.mockResolvedValue({
      schedule_id: 'sch-1',
      status: 'cancelled',
      cancel_reason: code,
      error_message: 'raw backend english'
    })
    renderQueued(queuedResult({ released_by: 'standing_rule', release_hit_id: 3 }))
    await screen.findByText(`邮件没有发出：${text}`)
    expect(screen.queryByRole('button', { name: '撤销' })).toBeNull()
    expect(screen.queryByText(/raw backend english/)).toBeNull()
    expect(screen.queryByText('已撤销，邮件没有发出。')).toBeNull()
  })

  test('本人撤销：照旧显示「已撤销」', async () => {
    api.email.getScheduledSend.mockResolvedValue({
      schedule_id: 'sch-1',
      status: 'cancelled',
      cancel_reason: 'user'
    })
    renderQueued(queuedResult({ released_by: 'standing_rule', release_hit_id: 3 }))
    await screen.findByText('已撤销，邮件没有发出。')
  })
})

describe('「本任务内」勾选', () => {
  const renderPending = (respondToApproval = vi.fn()): ReturnType<typeof vi.fn> => {
    render(<SendApprovalCard {...mockProps({ respondToApproval })} />)
    return respondToApproval
  }

  test('只读查询回 true 才显示勾选框', async () => {
    gw.grantable = true
    renderPending()
    await screen.findByRole('checkbox', { name: /4 小时内不再询问/ })
  })

  test.each([[false], ['fail' as const], ['malformed' as const]])(
    '只读查询回 %s：不显示勾选框',
    async (value) => {
      gw.grantable = value
      renderPending()
      await new Promise((r) => setTimeout(r, 30))
      expect(screen.queryByRole('checkbox')).toBeNull()
    }
  )

  test('勾选后批准：先登记意图（请求体只有调用编号），再提交编辑，最后批准', async () => {
    gw.grantable = true
    const respond = renderPending()
    fireEvent.click(await screen.findByRole('checkbox'))
    fireEvent.click(screen.getByText('批准并发送'))
    await waitFor(() => expect(respond).toHaveBeenCalledWith({ approved: true }))
    expect(gw.posts.map((p) => p.path)).toEqual([
      '/api/ai/approval/grant-intent',
      '/api/ai/approval/resolve'
    ])
    expect(gw.posts[0]!.body).toEqual({ toolCallId: 'tc1' })
  })

  test('没勾选：不登记意图，审批请求和以前一样', async () => {
    gw.grantable = true
    const respond = renderPending()
    await screen.findByRole('checkbox')
    fireEvent.click(screen.getByText('批准并发送'))
    await waitFor(() => expect(respond).toHaveBeenCalledWith({ approved: true }))
    expect(gw.posts.map((p) => p.path)).toEqual(['/api/ai/approval/resolve'])
  })

  test('登记意图回 409：取消勾选、说明这次不能设为本任务内，批准照常进行', async () => {
    gw.grantable = true
    gw.intentStatus = 409
    const respond = renderPending()
    const box = (await screen.findByRole('checkbox')) as HTMLInputElement
    fireEvent.click(box)
    fireEvent.click(screen.getByText('批准并发送'))
    await waitFor(() => expect(respond).toHaveBeenCalledWith({ approved: true }))
    expect(box.checked).toBe(false)
    expect(screen.getByText('这次不能设为本任务内')).toBeTruthy()
    expect(gw.posts.map((p) => p.path)).toContain('/api/ai/approval/resolve')
  })
})

describe('授权的撤销', () => {
  const grantedResult = (over: Record<string, unknown> = {}): Record<string, unknown> =>
    queuedResult({
      task_grant: { status: 'granted', grant_id: 9, expires_at: 1 },
      ...over
    })

  test('已授权：显示「本任务内已授权」，点撤销调用撤销接口，之后显示已撤销', async () => {
    revokeStandingTaskGrant.mockResolvedValue({ grant: {}, cancelled_schedule_ids: [] })
    renderQueued(grantedResult())
    const line = screen.getByText('本任务内已授权').parentElement!
    const button = line.querySelector('button')!
    fireEvent.click(button)
    await waitFor(() => expect(revokeStandingTaskGrant).toHaveBeenCalledWith(9))
    await screen.findByText('本任务内授权已撤销')
  })

  test('撤销失败：提示失败，仍可再撤销', async () => {
    revokeStandingTaskGrant.mockRejectedValue(new Error('x'))
    renderQueued(grantedResult())
    fireEvent.click(screen.getByText('本任务内已授权').parentElement!.querySelector('button')!)
    await waitFor(() => expect(toastFailure).toHaveBeenCalled())
    expect(screen.getByText('本任务内已授权')).toBeTruthy()
  })

  test('后端没建成：显示「没有设为本任务内」，没有撤销按钮', () => {
    renderQueued(queuedResult({ task_grant: { status: 'not_granted', error_code: 'E_X' } }))
    expect(screen.getByText('没有设为本任务内')).toBeTruthy()
    expect(screen.queryByText('本任务内已授权')).toBeNull()
  })
})
