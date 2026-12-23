// @vitest-environment happy-dom
//
// 设置 → 事项 →「助手主动」（阶段 2 契约 8、10.5）：各行的初始值来自接口、每种控件改一次发出正确的补丁、
// 乐观更新和失败回滚、400 只显示本地化的说明（不出现服务端原文）、时区写错前端先拦、工作时段和免打扰在前端先拦、时区恢复跟随系统写 null、
// 通知上限为 0 的说明、状态一行、「最近 7 天」小表。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import type {
  ProactiveMetricsData,
  ProactiveSettingsDto,
  ProactiveStatusData
} from '@shared/api/assistant'
import i18n from '@shared/i18n'
import { qk } from '@shared/lib/queryKeys'

const {
  getProactiveSettings,
  getProactiveStatus,
  getProactiveMetrics,
  updateProactiveSettings,
  toastFailure
} = vi.hoisted(() => ({
  getProactiveSettings: vi.fn(),
  getProactiveStatus: vi.fn(),
  getProactiveMetrics: vi.fn(),
  updateProactiveSettings: vi.fn(),
  toastFailure: vi.fn()
}))

vi.mock('@shared/api/assistant', () => ({
  getProactiveSettings,
  getProactiveStatus,
  getProactiveMetrics,
  updateProactiveSettings
}))
vi.mock('@shared/lib/toastFailure', () => ({ toastFailure }))
vi.mock('@shared/hooks/useLlmModels', () => ({
  FALLBACK_MODELS: ['claude-sonnet-5-5', 'claude-opus-5-5'],
  useEnabledModels: () => ({ models: ['claude-sonnet-5-5', 'claude-opus-5-5'], rawEnabled: [] })
}))
vi.mock('@shared/hooks/useLlmProviders', () => ({
  useProviderRegistryEnabled: () => false,
  useLlmProviders: () => ({ providers: [] })
}))

const { ProactiveSettingsSection } =
  await import('@shared/components/settings/proactive/ProactiveSettingsSection')

await i18n.changeLanguage('zh-CN')

const SETTINGS: ProactiveSettingsDto = {
  paused: false,
  autonomy: 'proactive',
  triage_model: 'claude-sonnet-5-5',
  daily_budget_usd: 20,
  daily_notification_limit: 6,
  timezone: null,
  work_days: [1, 2, 3, 4, 5],
  work_start: '09:00',
  work_end: '18:00',
  quiet_enabled: true,
  quiet_start: '22:00',
  quiet_end: '08:00',
  brief_time: '08:30',
  check_in_interval_min: 150,
  task_budget_usd: 3,
  task_daily_budget_usd: 30,
  rule_send_window_seconds: 60,
  presence_enabled: true,
  catch_up_after_min: 30,
  global_shortcuts_enabled: true,
  agent_autonomy: {}
}

function status(patch: Partial<ProactiveStatusData> = {}): ProactiveStatusData {
  return {
    paused: false,
    timezone: 'America/Los_Angeles',
    local_day: '2026-12-21',
    zone: 'work',
    budget: { limit_usd: 20, spent_usd: 1.5, blocked: false, fallback_charged_calls: 0 },
    notifications: { limit: 6, sent: 2 },
    triage: {
      queued: 3,
      failed_today: 0,
      last_run_at_ms: 1,
      last_status: 'ok',
      last_error_code: null
    },
    brief: { run_id: 5, generated_at_ms: 1 },
    next_check_in_at_ms: null,
    task_budget: { limit_usd: 30, spent_usd: 0 },
    ...patch
  }
}

function day(index: number, patch: Partial<ProactiveMetricsData['days'][number]> = {}) {
  return {
    local_day: `2026-12-${String(21 - index).padStart(2, '0')}`,
    notifications_sent: 3 + index,
    notification_limit: 6,
    proactive_cost_usd: 0.42,
    budget_usd: 20,
    quick_add_cost_usd: 0.03,
    fallback_charged_calls: 0,
    intakes_recorded: 10,
    intakes_ignored_by_rule: 8,
    intakes_triaged_by_model: 2,
    suggestions_created: 4,
    suggestions_started: 2,
    suggestions_declined: 1,
    suggestions_expired: 0,
    check_ins: 3,
    check_ins_skipped_no_change: 1,
    ...patch
  }
}

function metrics(patch: Partial<ProactiveMetricsData> = {}): ProactiveMetricsData {
  return {
    timezone: 'America/Los_Angeles',
    days: Array.from({ length: 7 }, (_, i) => day(i)),
    window: { adoption_rate: 0.6, started: 3, declined: 2, skip_rate: 0.33 },
    ...patch
  }
}

let client: QueryClient

function mount() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ProactiveSettingsSection />
    </QueryClientProvider>
  )
}

/** 等设置读出来、各行渲染完 */
async function mounted() {
  mount()
  await screen.findByRole('switch', { name: '全部暂停' })
}

const timeInput = (name: string) => screen.getByLabelText(name) as HTMLInputElement
const numberInput = (name: string) => screen.getByLabelText(name) as HTMLInputElement

function commit(input: HTMLInputElement, value: string) {
  fireEvent.change(input, { target: { value } })
  fireEvent.blur(input)
}

/** 假服务端：保存会改动它，之后的重新读取读到的就是保存后的值 */
let server: ProactiveSettingsDto
function serve(patch: Partial<ProactiveSettingsDto>) {
  server = { ...SETTINGS, ...patch }
}

beforeEach(() => {
  vi.clearAllMocks()
  server = SETTINGS
  getProactiveSettings.mockImplementation(async () => server)
  getProactiveStatus.mockResolvedValue(status())
  getProactiveMetrics.mockResolvedValue(metrics())
  updateProactiveSettings.mockImplementation(async (patch: object) => {
    server = { ...server, ...patch }
    return server
  })
})
afterEach(cleanup)

describe('初始值', () => {
  test('各行显示接口返回的值', async () => {
    serve({
      paused: true,
      daily_budget_usd: 12.5,
      daily_notification_limit: 4,
      work_days: [1, 3],
      work_start: '08:00',
      work_end: '17:30',
      quiet_enabled: false,
      quiet_start: '23:00',
      quiet_end: '07:00',
      brief_time: '07:45',
      timezone: 'Asia/Tokyo'
    })
    await mounted()
    expect(screen.getByRole('switch', { name: '全部暂停' }).getAttribute('aria-checked')).toBe(
      'true'
    )
    expect(screen.getByRole('combobox', { name: '分诊模型' }).textContent).toContain(
      'claude-sonnet-5-5'
    )
    expect(numberInput('每日主动预算').value).toBe('12.5')
    expect(numberInput('每日通知上限').value).toBe('4')
    expect(timeInput('工作开始时间').value).toBe('08:00')
    expect(timeInput('工作结束时间').value).toBe('17:30')
    expect(screen.getByRole('switch', { name: '免打扰' }).getAttribute('aria-checked')).toBe(
      'false'
    )
    expect(timeInput('免打扰开始时间').value).toBe('23:00')
    expect(timeInput('免打扰开始时间').disabled).toBe(true)
    expect(timeInput('简报时间').value).toBe('07:45')
    expect(screen.getByRole('combobox', { name: '日间查看间隔' }).textContent).toContain('150 分钟')
    expect(timeInput('指定时区').value).toBe('Asia/Tokyo')
    const checked = screen
      .getAllByRole('switch')
      .filter(
        (el) =>
          el.getAttribute('aria-checked') === 'true' &&
          /星期/.test(el.getAttribute('aria-label') ?? '')
      )
    expect(checked).toHaveLength(2)
  })

  test('读取失败时说明并给出重新加载，不显示默认值', async () => {
    getProactiveSettings.mockRejectedValue(new Error('down'))
    mount()
    expect(await screen.findByText('助手主动的设置没有读出来')).toBeTruthy()
    expect(screen.queryByRole('switch', { name: '全部暂停' })).toBeNull()
    expect(screen.getAllByRole('button', { name: '重新加载' }).length).toBeGreaterThan(0)
  })
})

describe('每种控件改一次', () => {
  test('全部暂停', async () => {
    await mounted()
    fireEvent.click(screen.getByRole('switch', { name: '全部暂停' }))
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalledTimes(1))
    expect(updateProactiveSettings.mock.calls[0]![0]).toEqual({ paused: true })
  })

  test('每日主动预算', async () => {
    await mounted()
    commit(numberInput('每日主动预算'), '35.5')
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalled())
    expect(updateProactiveSettings.mock.calls[0]![0]).toEqual({ daily_budget_usd: 35.5 })
  })

  test('每日通知上限', async () => {
    await mounted()
    commit(numberInput('每日通知上限'), '3')
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalled())
    expect(updateProactiveSettings.mock.calls[0]![0]).toEqual({ daily_notification_limit: 3 })
  })

  test('工作日：开一天、关一天，发出完整的新列表（可以全关）', async () => {
    await mounted()
    fireEvent.click(screen.getByRole('switch', { name: '星期六' }))
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalledTimes(1))
    expect(updateProactiveSettings.mock.calls[0]![0]).toEqual({ work_days: [1, 2, 3, 4, 5, 6] })

    fireEvent.click(screen.getByRole('switch', { name: '星期一' }))
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalledTimes(2))
    expect(updateProactiveSettings.mock.calls[1]![0]).toEqual({ work_days: [2, 3, 4, 5, 6] })
  })

  test('工作日全关时发出空列表，并说明不会生成简报', async () => {
    serve({ work_days: [3] })
    await mounted()
    fireEvent.click(screen.getByRole('switch', { name: '星期三' }))
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalled())
    expect(updateProactiveSettings.mock.calls[0]![0]).toEqual({ work_days: [] })
    expect(await screen.findByText('一天都没选：不会生成简报和日间查看。')).toBeTruthy()
  })

  test('工作时段、简报时间', async () => {
    await mounted()
    commit(timeInput('工作结束时间'), '19:00')
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalledTimes(1))
    expect(updateProactiveSettings.mock.calls[0]![0]).toEqual({ work_end: '19:00' })

    commit(timeInput('简报时间'), '09:15')
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalledTimes(2))
    expect(updateProactiveSettings.mock.calls[1]![0]).toEqual({ brief_time: '09:15' })
  })

  test('免打扰：开关和起止时间', async () => {
    await mounted()
    fireEvent.click(screen.getByRole('switch', { name: '免打扰' }))
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalledTimes(1))
    expect(updateProactiveSettings.mock.calls[0]![0]).toEqual({ quiet_enabled: false })

    await screen.findByRole('switch', { name: '免打扰' })
    serve({ quiet_enabled: true })
    await act(async () => {
      await client.invalidateQueries({ queryKey: qk.assistant.settings() })
    })
    commit(timeInput('免打扰结束时间'), '07:30')
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalledTimes(2))
    expect(updateProactiveSettings.mock.calls[1]![0]).toEqual({ quiet_end: '07:30' })
  })

  test('日间查看间隔：选项是 60、90、120、150、180、240 分钟', async () => {
    await mounted()
    fireEvent.keyDown(screen.getByRole('combobox', { name: '日间查看间隔' }), { key: 'Enter' })
    const options = await screen.findAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual([
      '60 分钟',
      '90 分钟',
      '120 分钟',
      '150 分钟',
      '180 分钟',
      '240 分钟'
    ])
    fireEvent.click(options[2]!)
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalled())
    expect(updateProactiveSettings.mock.calls[0]![0]).toEqual({ check_in_interval_min: 120 })
  })

  test('分诊模型：原样发出选中的字符串', async () => {
    await mounted()
    fireEvent.keyDown(screen.getByRole('combobox', { name: '分诊模型' }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('option', { name: 'claude-opus-5-5' }))
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalled())
    expect(updateProactiveSettings.mock.calls[0]![0]).toEqual({ triage_model: 'claude-opus-5-5' })
  })

  test('当前模型不在可用列表里时仍作为选项保留', async () => {
    serve({ triage_model: 'vendor:custom-1' })
    await mounted()
    fireEvent.keyDown(screen.getByRole('combobox', { name: '分诊模型' }), { key: 'Enter' })
    expect(await screen.findByRole('option', { name: 'vendor:custom-1' })).toBeTruthy()
  })
})

describe('时区', () => {
  test('跟随系统时显示当前生效的时区，恢复按钮不可点', async () => {
    await mounted()
    expect((await screen.findByTestId('proactive-timezone-effective')).textContent).toBe(
      'America/Los_Angeles'
    )
    expect(screen.getByText('当前跟随系统时区。')).toBeTruthy()
    expect((screen.getByRole('button', { name: '跟随系统' }) as HTMLButtonElement).disabled).toBe(
      true
    )
  })

  test('指定时区发出字符串', async () => {
    await mounted()
    commit(timeInput('指定时区'), ' Asia/Tokyo ')
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalled())
    expect(updateProactiveSettings.mock.calls[0]![0]).toEqual({ timezone: 'Asia/Tokyo' })
  })

  test('时区写错：不发请求，输入框拨回，并说明', async () => {
    await mounted()
    commit(timeInput('指定时区'), 'Mars/Base')
    expect((await screen.findByTestId('proactive-problem')).textContent).toBe(
      '不认识这个时区，写成 America/Los_Angeles 这样的名字'
    )
    expect(updateProactiveSettings).not.toHaveBeenCalled()
    expect(timeInput('指定时区').value).toBe('')
  })

  test('合法的时区照常保存', async () => {
    await mounted()
    commit(timeInput('指定时区'), 'Europe/Paris')
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalled())
    expect(updateProactiveSettings.mock.calls[0]![0]).toEqual({ timezone: 'Europe/Paris' })
    expect(screen.queryByTestId('proactive-problem')).toBeNull()
  })

  test('「跟随系统」写 null', async () => {
    serve({ timezone: 'Asia/Tokyo' })
    await mounted()
    fireEvent.click(screen.getByRole('button', { name: '跟随系统' }))
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalled())
    expect(updateProactiveSettings.mock.calls[0]![0]).toEqual({ timezone: null })
  })
})

describe('前端先拦的约束', () => {
  test('工作时段结束不晚于开始：不发请求，输入框拨回，并说明', async () => {
    await mounted()
    const end = timeInput('工作结束时间')
    commit(end, '09:00')
    expect(await screen.findByText('工作时段的结束时间必须晚于开始时间')).toBeTruthy()
    expect(updateProactiveSettings).not.toHaveBeenCalled()
    expect(timeInput('工作结束时间').value).toBe('18:00')

    commit(timeInput('工作开始时间'), '18:30')
    expect(updateProactiveSettings).not.toHaveBeenCalled()
  })

  test('免打扰起止相同：不发请求，并说明', async () => {
    await mounted()
    commit(timeInput('免打扰开始时间'), '08:00')
    expect(await screen.findByText('免打扰的开始和结束时间不能相同')).toBeTruthy()
    expect(updateProactiveSettings).not.toHaveBeenCalled()
  })

  test('免打扰可以跨午夜（开始晚于结束）', async () => {
    await mounted()
    commit(timeInput('免打扰开始时间'), '23:30')
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalled())
    expect(updateProactiveSettings.mock.calls[0]![0]).toEqual({ quiet_start: '23:30' })
  })

  test('预算超出范围或不是 0.5 的整数倍、通知上限不是 0 到 20 的整数：不发请求', async () => {
    await mounted()
    for (const value of ['0.3', '501', '10.2', '']) {
      commit(numberInput('每日主动预算'), value)
      expect(numberInput('每日主动预算').value).toBe('20')
    }
    for (const value of ['21', '-1', '2.5']) {
      commit(numberInput('每日通知上限'), value)
      expect(numberInput('每日通知上限').value).toBe('6')
    }
    expect(updateProactiveSettings).not.toHaveBeenCalled()
  })
})

describe('保存的乐观更新和回滚', () => {
  test('请求还没返回时界面已经是新值', async () => {
    let resolve!: (value: ProactiveSettingsDto) => void
    updateProactiveSettings.mockReturnValueOnce(
      new Promise<ProactiveSettingsDto>((r) => {
        resolve = r
      })
    )
    await mounted()
    fireEvent.click(screen.getByRole('switch', { name: '全部暂停' }))
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: '全部暂停' }).getAttribute('aria-checked')).toBe(
        'true'
      )
    )
    await act(async () => resolve({ ...SETTINGS, paused: true }))
  })

  test('一般失败：回滚并提示失败', async () => {
    updateProactiveSettings.mockRejectedValueOnce(new Error('boom'))
    await mounted()
    fireEvent.click(screen.getByRole('switch', { name: '全部暂停' }))
    await waitFor(() => expect(toastFailure).toHaveBeenCalledTimes(1))
    expect(toastFailure.mock.calls[0]![0].title).toBe('没能保存助手主动的设置')
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: '全部暂停' }).getAttribute('aria-checked')).toBe(
        'false'
      )
    )
  })

  test('失败后重新读取还没回来时，界面已经回到原来的值', async () => {
    await mounted()
    // 重新读取一直不回来：这时只有回滚能把值带回去
    getProactiveSettings.mockImplementation(() => new Promise(() => {}))
    updateProactiveSettings.mockRejectedValueOnce(new Error('boom'))
    fireEvent.click(screen.getByRole('switch', { name: '全部暂停' }))
    await waitFor(() => expect(toastFailure).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: '全部暂停' }).getAttribute('aria-checked')).toBe(
        'false'
      )
    )
  })

  test('连续改两项、第一项失败：只回滚第一项，第二项的新值留着', async () => {
    let rejectFirst!: (error: unknown) => void
    updateProactiveSettings
      .mockReturnValueOnce(
        new Promise<ProactiveSettingsDto>((_, reject) => {
          rejectFirst = reject
        })
      )
      .mockReturnValueOnce(new Promise<ProactiveSettingsDto>(() => {}))
    await mounted()
    // 重新读取一直不回来：界面上的值只由乐观更新和回滚决定
    getProactiveSettings.mockImplementation(() => new Promise(() => {}))
    fireEvent.click(screen.getByRole('switch', { name: '全部暂停' }))
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalledTimes(1))
    commit(numberInput('每日主动预算'), '35.5')
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(numberInput('每日主动预算').value).toBe('35.5'))

    await act(async () => rejectFirst(new Error('boom')))

    await waitFor(() => expect(toastFailure).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('switch', { name: '全部暂停' }).getAttribute('aria-checked')).toBe(
      'false'
    )
    expect(numberInput('每日主动预算').value).toBe('35.5')
  })

  test('同一项连续改两次、第一次失败：不把第二次的新值拨回去', async () => {
    let rejectFirst!: (error: unknown) => void
    updateProactiveSettings
      .mockReturnValueOnce(
        new Promise<ProactiveSettingsDto>((_, reject) => {
          rejectFirst = reject
        })
      )
      .mockReturnValueOnce(new Promise<ProactiveSettingsDto>(() => {}))
    await mounted()
    getProactiveSettings.mockImplementation(() => new Promise(() => {}))
    commit(numberInput('每日主动预算'), '35.5')
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(numberInput('每日主动预算').value).toBe('35.5'))
    commit(numberInput('每日主动预算'), '40')
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalledTimes(2))

    await act(async () => rejectFirst(new Error('boom')))

    await waitFor(() => expect(toastFailure).toHaveBeenCalledTimes(1))
    expect(numberInput('每日主动预算').value).toBe('40')
  })

  test('服务端 400：回滚，显示本地化的说明，不出现服务端原文，不弹失败提示', async () => {
    const error = Object.assign(new Error('work_end: must be later than work_start'), {
      code: 'E_INVALID_ARG'
    })
    updateProactiveSettings.mockRejectedValueOnce(error)
    await mounted()
    commit(timeInput('工作结束时间'), '19:00')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('这一项没能保存：取值不合要求，已恢复成原来的值')
    expect(alert.getAttribute('data-testid')).toBe('proactive-problem')
    expect(document.body.textContent).not.toContain('must be later than')
    expect(toastFailure).not.toHaveBeenCalled()
    await waitFor(() => expect(timeInput('工作结束时间').value).toBe('18:00'))
  })

  test('保存成功后失效状态查询', async () => {
    await mounted()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    fireEvent.click(screen.getByRole('switch', { name: '全部暂停' }))
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.assistant.status() })
    )
  })
})

describe('通知上限为 0', () => {
  test('平时只写范围和「0 表示不发」，为 0 时再写明现在不会发', async () => {
    await mounted()
    expect(screen.getByText('0 到 20 的整数；0 表示不发任何主动通知。')).toBeTruthy()
    expect(screen.queryByTestId('proactive-limit-zero')).toBeNull()

    commit(numberInput('每日通知上限'), '0')
    expect((await screen.findByTestId('proactive-limit-zero')).textContent).toBe(
      '现在是 0：助手不会发出任何主动通知。'
    )
    expect(updateProactiveSettings.mock.calls[0]![0]).toEqual({ daily_notification_limit: 0 })
  })
})

describe('状态一行', () => {
  test('今天已花、排队、模型、最近一次分诊、已发通知', async () => {
    await mounted()
    const line = await screen.findByTestId('proactive-status')
    await waitFor(() => expect(line.textContent).toContain('今天已花 $1.50，预算 $20.00'))
    expect(line.textContent).toContain('排队中的消息 3 条')
    expect(line.textContent).toContain('分诊模型 claude-sonnet-5-5')
    expect(line.textContent).toContain('最近一次分诊：成功')
    expect(line.textContent).toContain('今天已发主动通知 2 条，上限 6 条')
    expect(line.textContent).not.toContain('含估算')
    expect(line.textContent).not.toContain('预算已用完')
  })

  test('有兜底计价标「含估算」；被拦下和失败码都显示', async () => {
    getProactiveStatus.mockResolvedValue(
      status({
        budget: { limit_usd: 20, spent_usd: 20, blocked: true, fallback_charged_calls: 2 },
        triage: {
          queued: 9,
          failed_today: 1,
          last_run_at_ms: 1,
          last_status: 'failed',
          last_error_code: 'E_NO_LLM_KEY'
        }
      })
    )
    await mounted()
    const line = await screen.findByTestId('proactive-status')
    await waitFor(() =>
      expect(line.textContent).toContain('今天已花 $20.00（含估算），预算 $20.00')
    )
    expect(line.textContent).toContain('预算已用完，今天不再分诊')
    expect(line.textContent).toContain('最近一次分诊：失败')
    expect(within(line).getByText('E_NO_LLM_KEY').tagName).toBe('CODE')
  })

  test('还没有分诊记录', async () => {
    getProactiveStatus.mockResolvedValue(
      status({
        triage: {
          queued: 0,
          failed_today: 0,
          last_run_at_ms: null,
          last_status: null,
          last_error_code: null
        }
      })
    )
    await mounted()
    expect(await screen.findByText('还没有分诊记录')).toBeTruthy()
  })
})

describe('最近 7 天', () => {
  test('七行数据的各列', async () => {
    getProactiveMetrics.mockResolvedValue(
      metrics({
        days: Array.from({ length: 7 }, (_, i) =>
          day(i, i === 0 ? { proactive_cost_usd: 1.234, quick_add_cost_usd: 0.5 } : {})
        )
      })
    )
    await mounted()
    const rows = await screen.findAllByTestId('proactive-metrics-row')
    expect(rows).toHaveLength(7)
    const first = within(rows[0]!).getAllByRole('cell')
    expect(first.map((c) => c.textContent)).toEqual([
      '2026-12-21',
      '3/6',
      '$1.23/$20.00',
      '$0.50',
      '4',
      '2',
      '1',
      '1/3'
    ])
    expect(within(rows[6]!).getAllByRole('cell')[0]!.textContent).toBe('2026-12-15')
    expect(
      within(screen.getByRole('table'))
        .getAllByRole('columnheader')
        .map((h) => h.textContent)
    ).toEqual([
      '日期',
      '主动通知',
      '主动费用',
      '快速添加费用',
      '新建建议',
      '开始',
      '不需要',
      '日间查看跳过'
    ])
  })

  test('采纳率显示成百分数，附开始和不需要的条数', async () => {
    await mounted()
    expect((await screen.findByTestId('proactive-adoption')).textContent).toBe(
      '建议采纳率 60%（开始 3 · 不需要 2）'
    )
  })

  test('采纳率为 null 时显示「还没有数据」', async () => {
    getProactiveMetrics.mockResolvedValue(
      metrics({ window: { adoption_rate: null, started: 0, declined: 0, skip_rate: null } })
    )
    await mounted()
    expect((await screen.findByTestId('proactive-adoption')).textContent).toBe(
      '建议采纳率：还没有数据'
    )
  })

  test('当天有兜底计价时标「含估算」，没有就不标', async () => {
    getProactiveMetrics.mockResolvedValue(
      metrics({
        days: [day(0, { fallback_charged_calls: 2 }), day(1)]
      })
    )
    await mounted()
    const rows = await screen.findAllByTestId('proactive-metrics-row')
    expect(rows[0]!.textContent).toContain('含估算')
    expect(rows[1]!.textContent).not.toContain('含估算')
  })

  test('某天主动通知超过上限：那一格用警示色，等于上限不算', async () => {
    getProactiveMetrics.mockResolvedValue(
      metrics({
        days: [
          day(0, { notifications_sent: 7 }),
          day(1, { notifications_sent: 6 }),
          day(2, { notifications_sent: 2 })
        ]
      })
    )
    await mounted()
    const rows = await screen.findAllByTestId('proactive-metrics-row')
    const cell = (i: number) => within(rows[i]!).getAllByRole('cell')[1]!
    expect(cell(0).hasAttribute('data-over-limit')).toBe(true)
    expect(cell(0).className).toContain('text-warn')
    expect(cell(1).hasAttribute('data-over-limit')).toBe(false)
    expect(cell(2).className).not.toContain('text-warn')
  })

  test('读取失败时说明并给出重新加载', async () => {
    getProactiveMetrics.mockRejectedValue(new Error('down'))
    await mounted()
    expect(await screen.findByText('最近 7 天的数据没有读出来')).toBeTruthy()
  })
})

describe('任务预算', () => {
  test('两项显示接口返回的值，说明里讲清和主动预算分开算', async () => {
    serve({ task_budget_usd: 4.5, task_daily_budget_usd: 60 })
    await mounted()
    expect(numberInput('每任务上限').value).toBe('4.5')
    expect(numberInput('任务每日总额').value).toBe('60')
    expect(screen.getByText(/一个任务累计花到这个数就停下.*和「每日主动预算」分开算/)).toBeTruthy()
    expect(screen.getByText(/当天所有交给助手的任务合计/)).toBeTruthy()
    expect(screen.getByRole('spinbutton', { name: '每任务上限', description: '美元' })).toBeTruthy()
  })

  test('每项只发被改的那一个键', async () => {
    await mounted()
    commit(numberInput('每任务上限'), '5')
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalledTimes(1))
    expect(updateProactiveSettings.mock.calls[0]![0]).toEqual({ task_budget_usd: 5 })

    commit(numberInput('任务每日总额'), '45.5')
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalledTimes(2))
    expect(updateProactiveSettings.mock.calls[1]![0]).toEqual({ task_daily_budget_usd: 45.5 })
  })

  test('超出范围或不是 0.5 的整数倍：不发请求，输入框拨回，并说明', async () => {
    await mounted()
    for (const value of ['0', '0.3', '100.5', '1.2', '']) {
      commit(numberInput('每任务上限'), value)
      expect(numberInput('每任务上限').value).toBe('3')
    }
    expect((await screen.findByTestId('proactive-problem')).textContent).toBe(
      '每任务上限需在 0.5 到 100 美元之间，且是 0.5 的整数倍'
    )
    for (const value of ['0.5', '501', '10.2', '']) {
      commit(numberInput('任务每日总额'), value)
      expect(numberInput('任务每日总额').value).toBe('30')
    }
    expect((await screen.findByTestId('proactive-problem')).textContent).toBe(
      '任务每日总额需在 1 到 500 美元之间，且是 0.5 的整数倍'
    )
    expect(updateProactiveSettings).not.toHaveBeenCalled()
  })

  test('边界值照常保存', async () => {
    await mounted()
    commit(numberInput('每任务上限'), '100')
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalledTimes(1))
    commit(numberInput('任务每日总额'), '1')
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalledTimes(2))
    expect(updateProactiveSettings.mock.calls[1]![0]).toEqual({ task_daily_budget_usd: 1 })
  })

  test('请求还没返回时界面已经是新值', async () => {
    updateProactiveSettings.mockReturnValueOnce(new Promise(() => {}))
    await mounted()
    commit(numberInput('每任务上限'), '8')
    await waitFor(() => expect(numberInput('每任务上限').value).toBe('8'))
  })

  test.each([
    ['每任务上限', '8', '3'],
    ['任务每日总额', '80', '30']
  ])('「%s」失败后重新读取还没回来时，输入框已回到原值', async (name, next, original) => {
    await mounted()
    getProactiveSettings.mockImplementation(() => new Promise(() => {}))
    updateProactiveSettings.mockRejectedValueOnce(new Error('boom'))
    commit(numberInput(name), next)
    await waitFor(() => expect(toastFailure).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(numberInput(name).value).toBe(original))
  })

  test.each([
    ['每任务上限', '8', '3'],
    ['任务每日总额', '80', '30']
  ])(
    '「%s」被服务端拒绝：本地化的说明，不出现服务端原文，输入框回到原值',
    async (name, next, original) => {
      getProactiveSettings.mockImplementation(async () => server)
      updateProactiveSettings.mockRejectedValueOnce(
        Object.assign(new Error('task_budget_usd: must be <= 100'), { code: 'E_INVALID_ARG' })
      )
      await mounted()
      getProactiveSettings.mockImplementation(() => new Promise(() => {}))
      commit(numberInput(name), next)
      expect((await screen.findByRole('alert')).textContent).toBe(
        '这一项没能保存：取值不合要求，已恢复成原来的值'
      )
      expect(document.body.textContent).not.toContain('must be <=')
      expect(toastFailure).not.toHaveBeenCalled()
      await waitFor(() => expect(numberInput(name).value).toBe(original))
    }
  )

  test('任务每日总额旁显示今天已花，金额来自状态接口', async () => {
    getProactiveStatus.mockResolvedValue(
      status({ task_budget: { limit_usd: 30, spent_usd: 4.25 } })
    )
    await mounted()
    await waitFor(() =>
      expect(screen.getByTestId('proactive-task-spent').textContent).toBe(
        '今天任务已花 $4.25 / $30.00'
      )
    )
  })

  test('状态还没读到时不显示这句，也不显示 0', async () => {
    getProactiveStatus.mockImplementation(() => new Promise(() => {}))
    await mounted()
    expect(screen.queryByTestId('proactive-task-spent')).toBeNull()
    expect(document.body.textContent).not.toContain('今天任务已花')
  })

  test('改了任务每日总额保存成功后，这句里的上限跟着变', async () => {
    getProactiveStatus.mockResolvedValue(
      status({ task_budget: { limit_usd: 30, spent_usd: 4.25 } })
    )
    await mounted()
    commit(numberInput('任务每日总额'), '50')
    await waitFor(() =>
      expect(screen.getByTestId('proactive-task-spent').textContent).toBe(
        '今天任务已花 $4.25 / $50.00'
      )
    )
  })
})
