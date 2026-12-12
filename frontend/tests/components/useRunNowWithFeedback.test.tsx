// @vitest-environment happy-dom
//
// 「立即运行」的回执：开始、今天次数用完、没能开始，以及报告类同步生成的几种结果。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { api, navigate } = vi.hoisted(() => ({
  api: { report: { runNow: vi.fn(), list: vi.fn() } },
  navigate: vi.fn()
}))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigate
}))

import i18n from '@shared/i18n'
import { useToastStore } from '@shared/state/toast'
import { qk } from '@shared/lib/queryKeys'
import {
  useAgentSettingsFieldIntent,
  useAgentsNavigation
} from '../../src/shared/components/agents/navigation'
import { useRunNowWithFeedback } from '../../src/shared/components/agents/useRunNowWithFeedback'

await i18n.changeLanguage('zh-CN')

const CUSTOM = { id: 'helper', title: '审批助手', type: 'custom' } as const
const REPORT = { id: 'daily', title: '邮件日报', type: 'report' } as const

function start(agent: typeof CUSTOM | typeof REPORT, client = new QueryClient()): void {
  const { result } = renderHook(() => useRunNowWithFeedback(agent), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
  })
  act(() => result.current.start())
}

async function toast(): Promise<ReturnType<typeof useToastStore.getState>['items'][number]> {
  await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
  return useToastStore.getState().items[0]
}

beforeEach(() => {
  vi.clearAllMocks()
  api.report.list.mockResolvedValue({ items: [], total: 0 })
  useToastStore.getState().clear()
  useAgentsNavigation.getState().clear()
})
afterEach(() => cleanup())

describe('自定义 Agent', () => {
  test('已开始 → 「查看执行记录」直达这一次运行', async () => {
    api.report.runNow.mockResolvedValue({ jobId: 12, skipped: false })
    start(CUSTOM)
    const item = await toast()
    expect(item).toMatchObject({ variant: 'success', title: '已开始运行「审批助手」' })
    item.action!.onClick()
    expect(useAgentsNavigation.getState()).toMatchObject({
      targetAgentId: 'helper',
      targetRecordKey: 'run:12'
    })
    expect(navigate).toHaveBeenCalledWith({ to: '/agents' })
  })

  test('今天次数用完 → 说上限是几次，「调整上限」打开设置并定位到这一项', async () => {
    api.report.runNow.mockResolvedValue({ skipped: true })
    const client = new QueryClient()
    client.setQueryData(qk.report.config(), [
      { ...CUSTOM, enabled: true, budget: { v: 1, max_runs_per_day: 5 } }
    ])
    start(CUSTOM, client)
    const item = await toast()
    expect(item.title).toBe('今天已经运行 5 次，到了每日上限，这次没有执行。')
    expect(item.action?.label).toBe('调整上限')
    item.action!.onClick()
    expect(useAgentsNavigation.getState().targetAgentId).toBe('helper')
    expect(useAgentSettingsFieldIntent.getState().intent).toEqual({
      agentId: 'helper',
      field: 'maxRunsPerDay'
    })
    expect(navigate).toHaveBeenCalledWith({ to: '/agents' })
  })

  test('没存过上限时按默认的 24 次说', async () => {
    api.report.runNow.mockResolvedValue({ skipped: true })
    start(CUSTOM)
    expect((await toast()).title).toBe('今天已经运行 24 次，到了每日上限，这次没有执行。')
  })

  test('没能开始 → 失败提示说出是哪个 Agent', async () => {
    api.report.runNow.mockRejectedValue(new Error('down'))
    start(CUSTOM)
    expect(await toast()).toMatchObject({
      variant: 'error',
      title: '「审批助手」没能开始运行'
    })
  })
})

describe('报告', () => {
  test.each([
    ['ready', 'success', '新一期报告已生成'],
    ['empty', 'info', '这段时间没有可汇总的内容，没有生成报告'],
    ['failed', 'error', '报告没生成成功']
  ] as const)('%s → 直接说结果', async (status, variant, title) => {
    api.report.runNow.mockResolvedValue({ report_id: 'r1', status, headline: '', error: null })
    start(REPORT)
    const item = await toast()
    expect(item).toMatchObject({ variant, title })
    expect(item.action?.label).toBe(status === 'ready' ? '查看报告' : undefined)
  })
})

describe('同一份报告不重复生成', () => {
  const latest = (created_at: number): void =>
    void api.report.list.mockResolvedValue({
      items: [
        { id: 'daily:daily:2026-12-10', agent_id: 'daily', status: 'generating', created_at }
      ],
      total: 1
    })

  test('后端已经在生成（定时任务或别的窗口）→ 只说明，不再发请求', async () => {
    latest(Date.now() / 1000 - 10)
    start(REPORT)
    expect(await toast()).toMatchObject({
      variant: 'info',
      title: '「邮件日报」正在生成报告，不用重复运行'
    })
    expect(api.report.runNow).not.toHaveBeenCalled()
  })

  test('停在「生成中」超过 15 分钟是中断了，可以重新生成', async () => {
    latest(Date.now() / 1000 - 16 * 60)
    api.report.runNow.mockResolvedValue({ report_id: 'r1', status: 'ready', headline: '' })
    start(REPORT)
    expect((await toast()).title).toBe('新一期报告已生成')
  })

  test('另一处入口发出的还没回来 → 不再发第二次', async () => {
    api.report.runNow.mockReturnValue(new Promise(() => {}))
    const client = new QueryClient()
    start(REPORT, client)
    await waitFor(() => expect(api.report.runNow).toHaveBeenCalledTimes(1))
    start(REPORT, client)
    expect((await toast()).title).toBe('「邮件日报」正在生成报告，不用重复运行')
    expect(api.report.runNow).toHaveBeenCalledTimes(1)
  })
})
