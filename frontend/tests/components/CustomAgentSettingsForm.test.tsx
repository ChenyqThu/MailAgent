// @vitest-environment happy-dom
//
// 自定义 Agent 设置页（多条触发条件模式）：触发条件的停用 / 编辑、授权不被抹掉、草稿、
// 启用开关、校验和立即运行。
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { StrictMode, useState } from 'react'

const { api, createAgent, run, TOOL_OPTIONS, runtime } = vi.hoisted(() => ({
  api: { report: { setConfig: vi.fn() } },
  createAgent: vi.fn(),
  run: vi.fn(),
  TOOL_OPTIONS: { tools: [], defaults: ['email_get'] },
  runtime: {
    multi: true,
    toolsLoad: null as null | { error: unknown; refetch: () => void }
  }
}))

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))
vi.mock('../../src/shared/components/agents/hooks', async (importOriginal) => ({
  useSetConfig: (await importOriginal<typeof import('../../src/shared/components/agents/hooks')>())
    .useSetConfig,
  useCreateAgent: () => ({ create: createAgent, isCreating: false }),
  useRunNow: () => ({ run, isRunning: false }),
  useToolOptions: () =>
    runtime.toolsLoad
      ? { options: { tools: [], defaults: [] }, isLoading: false, ...runtime.toolsLoad }
      : { options: TOOL_OPTIONS, isLoading: false, error: null, refetch: () => {} },
  useOpennessFlags: () => ({}),
  useConnectorOptions: () => [],
  useTriggerV2Enabled: () => runtime.multi,
  useCalendarTriggerEnabled: () => true,
  useAgentPluginsEnabled: () => false
}))
vi.mock('@shared/hooks/useLlmModels', () => ({
  fetchChatConfigModelsProbe: async () => ({ enabledModels: [], providerRegistryEnabled: false }),
  resolveApiBaseUrl: () => 'http://127.0.0.1:0/api',
  useEnabledModels: () => ({ models: ['claude-sonnet-4-6'], rawEnabled: ['claude-sonnet-4-6'] }),
  useUpstreamModels: () => ({ models: [], isLoading: false, error: undefined, refresh: vi.fn() })
}))
vi.mock('../../src/shared/components/agents/custom-agent/AutomationPolicySection', () => ({
  AutomationPolicySection: () => null
}))

import i18n from '@shared/i18n'
import { qk } from '@shared/lib/queryKeys'
import { undoLatestToast, useToastStore } from '@shared/state/toast'
import type {
  CustomAgentTriggerV2Entry,
  ReportAgentConfig,
  ScheduleRuleWire
} from '@shared/api/types'
import { CustomAgentSettings } from '../../src/shared/components/agents/settings/CustomAgentSettings'
import {
  deriveTeamMembers,
  type TeamMember
} from '../../src/shared/components/agents/team/teamMembers'
import { TeamMemberBar } from '../../src/shared/components/agents/team/TeamMemberBar'
import { useMemberActions } from '../../src/shared/components/agents/team/useMemberActions'
import { threadFollowupPrefill } from '../../src/shared/components/agents/navigation'
import {
  clearSettingsDraft,
  CREATE_DRAFT_KEY,
  useHasUnsaved
} from '../../src/shared/components/agents/settings/settingsDraft'

await i18n.changeLanguage('zh-CN')

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

const RULE: ScheduleRuleWire = {
  freq: 'weekly',
  interval: 1,
  weekdays: [1],
  monthMode: 'date',
  monthDay: 1,
  ordinal: 1,
  weekday: 1,
  clamp: false,
  hour: 9,
  minute: 0
}

const schedule = (id: string, over: Record<string, unknown> = {}): CustomAgentTriggerV2Entry =>
  ({
    id,
    enabled: true,
    kind: 'schedule',
    rule: RULE,
    anchor: '2026-01-05',
    timezone: 'Asia/Shanghai',
    ...over
  }) as CustomAgentTriggerV2Entry

const email = (id: string, over: Record<string, unknown> = {}): CustomAgentTriggerV2Entry =>
  ({
    id,
    enabled: true,
    kind: 'email_filter',
    sender_pattern: `${id}@corp`,
    ...over
  }) as CustomAgentTriggerV2Entry

function makeCfg(over: Partial<ReportAgentConfig> = {}): ReportAgentConfig {
  return {
    id: 'helper',
    type: 'custom',
    enabled: true,
    title: '审批助手',
    schedule: { cadence: 'daily', hours: [9] },
    window_hours: 24,
    prompt: 'watch',
    prompt_is_default: false,
    model: 'claude-sonnet-4-6',
    kos_enrich: false,
    trigger_mode: 'rolling_24h',
    timezone: '',
    body_full_priorities: [],
    mark_read_after_processing: true,
    trigger: { v: 2, triggers: [schedule('a'), email('b')] },
    tool_policy: { v: 1, grant_sessions: 'own' },
    budget: { v: 1, max_runs_per_day: 24, max_run_seconds: 600 },
    updated_at: 1,
    ...over
  } as ReportAgentConfig
}

/** 服务器上的那一行。setConfig 默认写回它。 */
let server: ReportAgentConfig
let client: QueryClient

/** 启用和立即运行在成员的顶部条上，和设置表单同屏。 */
function Bar({ member }: { member: TeamMember }): React.ReactElement {
  return (
    <TeamMemberBar
      member={member}
      title="审批助手"
      tab="settings"
      actions={useMemberActions(member)}
      onTab={() => {}}
      onRun={(start) => start()}
    />
  )
}

function Page(): React.ReactElement {
  const [open, setOpen] = useState(true)
  const unsaved = useHasUnsaved('helper')
  const { data } = useQuery({ queryKey: qk.report.config(), queryFn: async () => [server] })
  return (
    <>
      <button type="button" onClick={() => setOpen((v) => !v)}>
        切换成员
      </button>
      <output data-testid="row-mark">{unsaved ? '有改动' : ''}</output>
      {data?.[0] && <Bar member={deriveTeamMembers(data).find((m) => m.group === 'custom')!} />}
      {open && data?.[0] && <CustomAgentSettings cfg={data[0]} />}
    </>
  )
}

async function open(over: Partial<ReportAgentConfig> = {}): Promise<void> {
  server = makeCfg(over)
  render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <Page />
      </QueryClientProvider>
    </StrictMode>
  )
  await screen.findByRole('button', { name: '保存' })
}

const button = (name: string): HTMLElement => screen.getByRole('button', { name })
const rows = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-trigger-row]'))
const clickInRow = (index: number, name: string): void => {
  fireEvent.click(within(rows()[index]).getByRole('button', { name }))
}
const sender = (): HTMLInputElement => screen.getByLabelText<HTMLInputElement>('发件人')
/** 按钮名在失败 / 成功态会变成「保存 保存」「保存 已保存」「已保存」。 */
const clickSave = (): void => {
  fireEvent.click(screen.getByRole('button', { name: /^(已)?保存/ }))
}
const clickCreate = (): void => {
  fireEvent.click(screen.getByRole('button', { name: /^创建/ }))
}
const save = async (): Promise<Record<string, unknown>> => {
  const before = api.report.setConfig.mock.calls.length
  clickSave()
  await waitFor(() => expect(api.report.setConfig.mock.calls.length).toBe(before + 1))
  return api.report.setConfig.mock.calls[before][1]
}
const savedTriggers = (patch: Record<string, unknown>): CustomAgentTriggerV2Entry[] =>
  (patch.trigger as { triggers: CustomAgentTriggerV2Entry[] }).triggers
const toasts = (): (string | undefined)[] =>
  useToastStore.getState().items.map((toast) => toast.title)

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  runtime.multi = true
  runtime.toolsLoad = null
  api.report.setConfig.mockReset().mockImplementation(async (_id: string, patch: object) => {
    server = { ...server, ...patch }
    return server
  })
  createAgent.mockReset().mockResolvedValue({})
  run.mockReset()
})

afterEach(() => {
  cleanup()
  clearSettingsDraft('helper')
  clearSettingsDraft(CREATE_DRAFT_KEY)
  useToastStore.getState().clear()
})

describe('选「不定时」真的停掉触发条件', () => {
  test('保存时全部条目置为停用，配置和 id 保留', async () => {
    await open()
    fireEvent.click(button('不定时 · 你找它才动'))
    expect(screen.getByText('保存后会停用 2 个自动触发条件，条件本身保留。')).toBeTruthy()
    const triggers = savedTriggers(await save())
    expect(triggers).toEqual([schedule('a', { enabled: false }), email('b', { enabled: false })])
  })

  test('「撤销」恢复原来的启用状态，等于没改过', async () => {
    await open({ trigger: { v: 2, triggers: [schedule('a'), email('b', { enabled: false })] } })
    fireEvent.click(button('不定时 · 你找它才动'))
    fireEvent.click(button('撤销'))
    expect(button('按时间').getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('[data-settings-unsaved]')).toBeNull()
  })

  test('全部条目都停用的 Agent 打开时落在「不定时」，再选「按时间」启用已有的那条', async () => {
    await open({
      trigger: {
        v: 2,
        triggers: [email('b', { enabled: false }), schedule('a', { enabled: false })]
      }
    })
    expect(button('不定时 · 你找它才动').getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByTestId('schedule-sentence')).toBeNull()
    expect(rows()).toHaveLength(2)
    fireEvent.click(button('按时间'))
    expect(rows()).toHaveLength(2)
    expect(savedTriggers(await save())).toEqual([email('b', { enabled: false }), schedule('a')])
  })

  test('读不到多条触发开关时，已存的多条条件也不会被单条格式覆盖', async () => {
    runtime.multi = false
    await open()
    fireEvent.click(button('不定时 · 你找它才动'))
    expect(savedTriggers(await save())).toHaveLength(2)
  })

  test('只支持单条时，从「不定时」换成另一类条件仍按单条保存', async () => {
    runtime.multi = false
    await open({ trigger: { v: 1, kind: 'email_filter', sender_pattern: 'boss@corp' } })
    fireEvent.click(button('不定时 · 你找它才动'))
    fireEvent.click(button('按时间'))
    expect((await save()).trigger).toMatchObject({ v: 1, kind: 'schedule' })
  })
})

describe('多条触发条件之间切换编辑', () => {
  const two = { trigger: { v: 2 as const, triggers: [email('a'), email('b')] } }

  test('点别的条目「编辑」，正在编辑的改动写回列表', async () => {
    await open(two)
    fireEvent.change(sender(), { target: { value: 'new@corp' } })
    clickInRow(1, '编辑')
    expect(sender().value).toBe('b@corp')
    expect(savedTriggers(await save())).toEqual([
      email('a', { sender_pattern: 'new@corp' }),
      email('b')
    ])
  })

  test('删除别的条目，编辑中的改动保留并能存下去', async () => {
    await open({ trigger: { v: 2, triggers: [email('a', { enabled: false }), email('b')] } })
    fireEvent.change(sender(), { target: { value: 'new@corp' } })
    clickInRow(0, '删除')
    expect(sender().value).toBe('new@corp')
    expect(savedTriggers(await save())).toEqual([email('b', { sender_pattern: 'new@corp' })])
  })

  test('删除编辑中的条目，编辑器收起', async () => {
    await open(two)
    clickInRow(0, '删除')
    expect(screen.queryByLabelText('发件人')).toBeNull()
    expect(savedTriggers(await save())).toEqual([email('b')])
  })

  test('编辑中的条目没填对就不切走，错误显示在编辑器里', async () => {
    await open(two)
    fireEvent.change(sender(), { target: { value: '' } })
    clickInRow(1, '编辑')
    expect(sender().value).toBe('')
    expect(screen.getByRole('alert').textContent).toContain('邮件触发至少填一项')
    expect(document.activeElement).toBe(sender())
  })

  test('删掉一条可以撤销：放回原来的位置，等于没改过', async () => {
    await open({ trigger: { v: 2, triggers: [email('a'), email('b'), email('c')] } })
    clickInRow(1, '删除')
    expect(rows()).toHaveLength(2)
    expect(document.querySelector('[data-settings-unsaved]')).toBeTruthy()
    expect(toasts()).toContain('已删除触发条件「邮件事件 · b@corp」')
    act(() => void undoLatestToast())
    expect(rows()).toHaveLength(3)
    expect(within(rows()[1]).getByText(/b@corp/)).toBeTruthy()
    expect(document.querySelector('[data-settings-unsaved]')).toBeNull()
  })

  test('正则写错：保存前就拦下，错误显示在那一栏下面并聚焦，不发请求', async () => {
    await open(two)
    fireEvent.change(sender(), { target: { value: 'dms@corp\\.com(' } })
    clickSave()
    expect(await screen.findByText(/这条正则写得不对/)).toBeTruthy()
    expect(document.activeElement).toBe(sender())
    expect(sender().getAttribute('aria-invalid')).toBe('true')
    expect(api.report.setConfig).not.toHaveBeenCalled()
  })

  test('Python 写法的正则（开头 (?i)、命名组 (?P<x>…)）不误拦', async () => {
    await open(two)
    fireEvent.change(sender(), { target: { value: '(?i)(?P<user>\\w+)@corp' } })
    expect(savedTriggers(await save())[0]).toEqual(
      email('a', { sender_pattern: '(?i)(?P<user>\\w+)@corp' })
    )
  })

  test('每一栏都有标签，填了内容也看得出是哪一栏', async () => {
    await open(two)
    for (const name of ['发件人', '主题', '文件夹', '线程']) {
      expect(screen.getByLabelText(name)).toBeTruthy()
    }
  })

  test('行内开关和编辑器里的开关是同一个', async () => {
    await open(two)
    const [rowSwitch, , cardSwitch] = screen.getAllByRole('switch', { name: '启用自动触发' })
    fireEvent.click(cardSwitch)
    expect(rowSwitch.getAttribute('aria-checked')).toBe('false')
  })

  test('保存后服务器给新条目补了 id，仍停在刚才编辑的那一条', async () => {
    await open(two)
    api.report.setConfig.mockImplementation(async () => {
      server = { ...server, trigger: { v: 2, triggers: [email('a'), email('b'), email('c')] } }
      await client.invalidateQueries({ queryKey: qk.report.config() })
      return server
    })
    fireEvent.click(button('添加触发条件'))
    expect(screen.getByText('新条件（保存后生效）')).toBeTruthy()
    fireEvent.change(sender(), { target: { value: 'c@corp' } })
    const triggers = savedTriggers(await save())
    expect(triggers[2]).toEqual({ enabled: true, kind: 'email_filter', sender_pattern: 'c@corp' })
    await waitFor(() => expect(screen.queryByText('新条件（保存后生效）')).toBeNull())
    expect(sender().value).toBe('c@corp')
    expect(within(rows()[2]).getByText('编辑中')).toBeTruthy()
    expect(document.querySelector('[data-settings-unsaved]')).toBeNull()
  })
})

describe('保存后会怎样', () => {
  test('列表和说明都写成人能看懂的排程', async () => {
    await open({ trigger: { v: 2, triggers: [schedule('a')] } })
    expect(within(rows()[0]).getByText(/周一/).textContent).toBe(
      '每周 周一 9:00 AM（中国标准时间）'
    )
    expect(screen.getByTestId('when-after-save').textContent).toBe(
      '会自动运行：每周 周一 9:00 AM（中国标准时间）'
    )
  })

  test('条件没启用、总开关没开时分别说明', async () => {
    await open({ enabled: false, trigger: { v: 2, triggers: [schedule('a')] } })
    expect(screen.getByTestId('when-after-save').textContent).toContain('页头的「启用此 Agent」')
    expect(screen.getByText(/^启用后接下来的 \d+ 次运行$/)).toBeTruthy()
    fireEvent.click(within(rows()[0]).getByRole('switch'))
    expect(button('不定时 · 你找它才动').getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByTestId('when-after-save').textContent).toContain('还没打开')
    fireEvent.click(button('启用自动触发'))
    expect(within(rows()[0]).getByRole('switch').getAttribute('aria-checked')).toBe('true')
  })
})

describe('保存授权', () => {
  const policy = {
    v: 1 as const,
    allowed_tools: ['email_get'],
    grant_sessions: 'own' as const,
    grant_connectors: { github: 'read' as const },
    grant_computer_use: {
      enabled: true,
      submit_mode: 'stop_before_submit' as const,
      allowed_domains: ['corp.com'],
      allowed_apps: []
    }
  }

  test('只改联网档位，其余授权原样带回', async () => {
    await open({ tool_policy: policy })
    fireEvent.click(screen.getAllByRole('button', { name: /^联网: / })[1])
    expect((await save()).tool_policy).toEqual({ ...policy, grant_web: 'gated' })
  })

  test('刚收回的授权，配置还没重新读到时接着改别的授权，也不会被写回去', async () => {
    await open({ tool_policy: { ...policy, grant_web: 'open' } })
    vi.spyOn(client, 'invalidateQueries').mockResolvedValue()
    fireEvent.click(screen.getAllByRole('button', { name: /^联网: / })[0])
    expect((await save()).tool_policy).toMatchObject({ grant_web: 'off' })
    await waitFor(() => expect(document.querySelector('[data-settings-unsaved]')).toBeNull())
    fireEvent.change(screen.getByDisplayValue('corp.com'), { target: { value: 'mail.com' } })
    expect((await save()).tool_policy).toMatchObject({
      grant_web: 'off',
      grant_computer_use: { allowed_domains: ['mail.com'] }
    })
  })

  test('没碰过授权就不发 tool_policy，什么都没改就不发请求', async () => {
    await open({ tool_policy: policy })
    clickSave()
    expect(api.report.setConfig).not.toHaveBeenCalled()
    fireEvent.change(screen.getByDisplayValue('watch'), { target: { value: 'new' } })
    expect(await save()).toEqual({ prompt: 'new' })
  })

  test('电脑 / 浏览器自动化可以在这里改；范围写成通配时拦下并定位到输入框', async () => {
    await open({ tool_policy: policy })
    const domains = screen.getByDisplayValue('corp.com')
    fireEvent.change(domains, { target: { value: '*' } })
    clickSave()
    expect(api.report.setConfig).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('至少一个具体域名')
    expect(document.activeElement).toBe(domains)
    fireEvent.change(domains, { target: { value: 'corp.com, mail.com' } })
    expect((await save()).tool_policy).toMatchObject({
      grant_computer_use: { allowed_domains: ['corp.com', 'mail.com'] },
      grant_connectors: { github: 'read' }
    })
  })
})

test('放弃修改时，自动化范围的输入框也回到已保存的内容', async () => {
  await open({
    tool_policy: {
      v: 1,
      grant_sessions: 'own',
      grant_computer_use: {
        enabled: true,
        submit_mode: 'stop_before_submit',
        allowed_domains: ['corp.com'],
        allowed_apps: []
      }
    }
  })
  fireEvent.change(screen.getByDisplayValue('corp.com'), { target: { value: 'other.com' } })
  fireEvent.click(button('切换成员'))
  fireEvent.click(button('切换成员'))
  fireEvent.change(screen.getByDisplayValue('other.com'), { target: { value: 'third.com' } })
  fireEvent.click(button('放弃修改'))
  expect(screen.getByDisplayValue('corp.com')).toBeTruthy()
})

describe('每日运行上限', () => {
  const runs = (): HTMLInputElement => screen.getByLabelText<HTMLInputElement>('每日运行上限')

  test('清空后离开回到原值，不会存成 0', async () => {
    await open()
    fireEvent.focus(runs())
    fireEvent.change(runs(), { target: { value: '2' } })
    fireEvent.change(runs(), { target: { value: '' } })
    expect(runs().value).toBe('')
    fireEvent.blur(runs())
    expect(runs().value).toBe('24')
    expect(document.querySelector('[data-settings-unsaved]')).toBeNull()
  })

  test('填 0 存不下去；已经存成 0 的直接说明怎么改', async () => {
    await open({ budget: { v: 1, max_runs_per_day: 0 } })
    expect(screen.getByRole('alert').textContent).toContain('每日运行上限至少为 1')
    fireEvent.change(screen.getByDisplayValue('watch'), { target: { value: 'new' } })
    clickSave()
    expect(api.report.setConfig).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(runs())
  })
})

describe('单次最长运行时间按分钟填', () => {
  const minutes = (): HTMLInputElement =>
    screen.getByLabelText<HTMLInputElement>('单次最长运行时间（分钟，最多 30）')

  test('存的秒数按分钟显示，改了按秒存', async () => {
    await open()
    expect(minutes().value).toBe('10')
    fireEvent.change(minutes(), { target: { value: '15' } })
    expect((await save()).budget).toMatchObject({ max_run_seconds: 900 })
  })

  test('超过 30 分钟存不下去，说明上限', async () => {
    await open()
    fireEvent.change(minutes(), { target: { value: '45' } })
    clickSave()
    expect(screen.getByRole('alert').textContent).toBe('单次最长运行时间需在 1–30 分钟之间。')
    expect(api.report.setConfig).not.toHaveBeenCalled()
  })
})

describe('未保存的改动', () => {
  const prompt = (): HTMLTextAreaElement =>
    screen.getByPlaceholderText<HTMLTextAreaElement>(/^描述这个 Agent 每次触发/)

  test('切走再回来还在，可以放弃', async () => {
    await open()
    fireEvent.change(prompt(), { target: { value: '写了一半' } })
    expect(document.querySelector('[data-settings-unsaved]')?.textContent).toBe('未保存')
    expect(screen.getByTestId('row-mark').textContent).toBe('有改动')
    fireEvent.click(button('切换成员'))
    expect(screen.getByTestId('row-mark').textContent).toBe('有改动')
    fireEvent.click(button('切换成员'))
    expect(prompt().value).toBe('写了一半')
    expect(screen.getByText('已恢复上次没保存的修改。')).toBeTruthy()
    fireEvent.click(button('放弃修改'))
    expect(prompt().value).toBe('watch')
    expect(screen.getByTestId('row-mark').textContent).toBe('')
  })

  test('期间在别处被改过就不自动恢复；「仍然恢复」只套用户改过的字段', async () => {
    await open()
    fireEvent.change(prompt(), { target: { value: '写了一半' } })
    fireEvent.click(button('切换成员'))
    server = { ...server, description: '别处写的说明' }
    await act(() => client.invalidateQueries({ queryKey: qk.report.config() }))
    fireEvent.click(button('切换成员'))
    expect(prompt().value).toBe('watch')
    expect(screen.getByText(/^这个 Agent 在别处被修改过/)).toBeTruthy()
    fireEvent.click(button('仍然恢复'))
    expect(prompt().value).toBe('写了一半')
    expect(screen.getByDisplayValue('别处写的说明')).toBeTruthy()
    expect(await save()).toEqual({ prompt: '写了一半' })
  })

  test('保存成功后标记消失，保存失败时原因固定显示在页头下', async () => {
    await open()
    api.report.setConfig.mockRejectedValueOnce(new Error('磁盘满了'))
    fireEvent.change(prompt(), { target: { value: 'new' } })
    await save()
    // 说人话，后端原文不进页面。
    const alert = (await screen.findByRole('alert')).textContent
    expect(alert).toContain('没保存上，你的修改还在')
    expect(alert).not.toContain('磁盘满了')
    expect(document.querySelector('[data-settings-unsaved]')).toBeTruthy()
    await save()
    await waitFor(() => expect(document.querySelector('[data-settings-unsaved]')).toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('启用开关拨动即生效', () => {
  const toggle = (): HTMLElement => screen.getByRole('switch', { name: '启用此 Agent' })

  test('只写 enabled，提示可撤销，表单改动不受影响', async () => {
    await open()
    fireEvent.change(screen.getByDisplayValue('watch'), { target: { value: 'new' } })
    fireEvent.click(toggle())
    await waitFor(() => expect(toasts()).toContain('已停用「审批助手」'))
    expect(api.report.setConfig.mock.calls).toEqual([['helper', { enabled: false }]])
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    const toast = useToastStore.getState().items[0]
    await act(async () => useToastStore.getState().runAction(toast.id))
    await waitFor(() =>
      expect(api.report.setConfig.mock.calls[1]).toEqual(['helper', { enabled: true }])
    )
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'))
    expect(screen.getByDisplayValue('new')).toBeTruthy()
  })

  test('拨动之后收回了一项授权，再点「撤销」只恢复开关，不把旧授权带回来', async () => {
    await open({
      tool_policy: { v: 1, grant_sessions: 'own', grant_web: 'open', allowed_tools: ['email_get'] }
    })
    const web = (index: number): void => {
      fireEvent.click(screen.getAllByRole('button', { name: /^联网: / })[index])
    }
    fireEvent.click(toggle())
    await waitFor(() => expect(toasts()).toContain('已停用「审批助手」'))
    web(0)
    await save()
    await waitFor(() => expect(document.querySelector('[data-settings-unsaved]')).toBeNull())
    let finish = (): void => {}
    api.report.setConfig.mockReturnValue(
      new Promise((resolve) => {
        finish = () => resolve(server)
      })
    )
    act(() => useToastStore.getState().runAction(useToastStore.getState().items[0].id))
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'))
    const cached = client.getQueryData<ReportAgentConfig[]>(qk.report.config())
    expect(cached?.[0].tool_policy?.grant_web).toBe('off')
    // 同一个 Agent 的写入排队，不结束会挡住后面的测试。
    await act(async () => finish())
  })

  test('拨动还在途时收回了一项授权，拨动失败只拨回开关，不把旧授权带回来', async () => {
    await open({
      tool_policy: { v: 1, grant_sessions: 'own', grant_web: 'open', allowed_tools: ['email_get'] }
    })
    vi.spyOn(client, 'invalidateQueries').mockResolvedValue()
    let fail = (_error: Error): void => {}
    api.report.setConfig.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject
      })
    )
    fireEvent.click(toggle())
    await waitFor(() => expect(api.report.setConfig).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getAllByRole('button', { name: /^联网: / })[0])
    await save()
    await waitFor(() => expect(document.querySelector('[data-settings-unsaved]')).toBeNull())
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    await act(async () => fail(new Error('boom')))
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'))
    const cached = client.getQueryData<ReportAgentConfig[]>(qk.report.config())
    expect(cached?.[0].tool_policy?.grant_web).toBe('off')
  })

  test('点「撤销」还没写完就再拨一次：按点的顺序一个一个写，最后停在最后一次的选择', async () => {
    await open()
    fireEvent.click(toggle())
    await waitFor(() => expect(toasts()).toContain('已停用「审批助手」'))
    let finishUndo = (): void => {}
    api.report.setConfig.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishUndo = () => {
            server = { ...server, enabled: true }
            resolve(server)
          }
        })
    )
    act(() => useToastStore.getState().runAction(useToastStore.getState().items[0].id))
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'))
    fireEvent.click(toggle())
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('false'))
    expect(api.report.setConfig).toHaveBeenCalledTimes(2)
    await act(async () => finishUndo())
    await waitFor(() => expect(api.report.setConfig).toHaveBeenCalledTimes(3))
    expect(api.report.setConfig.mock.calls.map((call) => call[1].enabled)).toEqual([
      false,
      true,
      false
    ])
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('false'))
    expect(server.enabled).toBe(false)
  })

  test('连着拨两次：前一次失败不改动界面；都失败时回到后台的状态', async () => {
    await open()
    vi.spyOn(client, 'invalidateQueries').mockResolvedValue()
    const fails: ((error: Error) => void)[] = []
    api.report.setConfig.mockImplementation(
      () => new Promise((_resolve, reject) => void fails.push(reject))
    )
    fireEvent.click(toggle())
    await waitFor(() => expect(fails).toHaveLength(1))
    fireEvent.click(toggle())
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'))
    fireEvent.click(toggle())
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('false'))
    await act(async () => fails[0](new Error('boom')))
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    await waitFor(() => expect(fails).toHaveLength(2))
    await act(async () => fails[1](new Error('boom')))
    await waitFor(() => expect(fails).toHaveLength(3))
    expect(toasts()).toEqual([])
    await act(async () => fails[2](new Error('boom')))
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'))
    expect(toasts()).toEqual(['没能更新「审批助手」的启用状态'])
  })

  test('失败时拨回去并说明', async () => {
    await open()
    api.report.setConfig.mockRejectedValueOnce(new Error('boom'))
    fireEvent.click(toggle())
    await waitFor(() => expect(toasts()).toContain('没能更新「审批助手」的启用状态'))
    expect(toggle().getAttribute('aria-checked')).toBe('true')
  })
})

describe('立即运行', () => {
  test('没启用或有没保存的改动时只说明原因', async () => {
    await open({ enabled: false })
    fireEvent.click(button('立即运行'))
    expect(run).not.toHaveBeenCalled()
    expect(toasts()).toContain('先打开页头的「启用此 Agent」，才能运行。')
  })

  test('改动没保存时不拿旧配置去跑；保存过就能跑', async () => {
    await open()
    fireEvent.change(screen.getByDisplayValue('watch'), { target: { value: 'new' } })
    fireEvent.click(button('立即运行'))
    expect(run).not.toHaveBeenCalled()
    expect(toasts()).toContain('改动还没保存，保存后才能运行。')
    await save()
    await waitFor(() => expect(document.querySelector('[data-settings-unsaved]')).toBeNull())
    fireEvent.click(button('立即运行'))
    expect(run).toHaveBeenCalledWith('helper', { type: 'custom' })
  })
})

describe('新建', () => {
  const openCreate = (onCreated = vi.fn()): typeof onCreated => {
    render(
      <QueryClientProvider client={client}>
        <CustomAgentSettings cfg={null} onCreated={onCreated} />
      </QueryClientProvider>
    )
    return onCreated
  }

  test('名称没填：错误显示在名称下面并聚焦，不发请求', () => {
    openCreate()
    expect(screen.getByText('保存后生效')).toBeTruthy()
    clickCreate()
    expect(screen.getByRole('alert').textContent).toBe('请填写名称。')
    expect(document.activeElement).toBe(screen.getByPlaceholderText('如 DMS 审批助手'))
    expect(createAgent).not.toHaveBeenCalled()
  })

  test('第二段失败后重试不再建行；成功后草稿清空', async () => {
    const onCreated = openCreate()
    fireEvent.change(screen.getByPlaceholderText('如 DMS 审批助手'), {
      target: { value: 'Helper' }
    })
    fireEvent.click(button('按时间'))
    api.report.setConfig.mockRejectedValueOnce(new Error('boom'))
    clickCreate()
    expect((await screen.findByRole('alert')).textContent).toContain('没保存上，你的修改还在')
    clickCreate()
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('helper'))
    expect(createAgent).toHaveBeenCalledTimes(1)
    expect(createAgent.mock.calls[0][0]).toMatchObject({ id: 'helper', enabled: false })
    const patch = api.report.setConfig.mock.calls[1][1]
    expect(patch).toMatchObject({
      enabled: false,
      trigger: { v: 2, triggers: [{ enabled: true, kind: 'schedule' }] },
      tool_policy: { v: 1, allowed_tools: ['email_get'], grant_sessions: 'own' }
    })
    cleanup()
    openCreate()
    expect(screen.getByPlaceholderText<HTMLInputElement>('如 DMS 审批助手').value).toBe('')
  })

  test('工具清单没读到：能力区说明并可重新加载；新建不写空工具清单，让后端用默认工具', async () => {
    const refetch = vi.fn()
    runtime.toolsLoad = { error: new Error('down'), refetch }
    const onCreated = openCreate()
    expect(screen.getByText('工具清单没能读取')).toBeTruthy()
    expect(screen.getAllByText(/新 Agent 会先用默认工具/).length).toBeGreaterThan(0)
    fireEvent.click(button('重新加载'))
    expect(refetch).toHaveBeenCalledTimes(1)
    fireEvent.change(screen.getByPlaceholderText('如 DMS 审批助手'), {
      target: { value: 'Helper' }
    })
    clickCreate()
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('helper'))
    const patch = api.report.setConfig.mock.calls[0][1]
    expect(patch.tool_policy).not.toHaveProperty('allowed_tools')
  })

  test('同名的已经有了：id 自动加后缀再建，不让用户处理', async () => {
    const conflict = Object.assign(new Error("report_agent 'helper' already exists"), {
      code: 'E_CONFLICT'
    })
    createAgent.mockRejectedValueOnce(conflict).mockRejectedValueOnce(conflict)
    const onCreated = openCreate()
    fireEvent.change(screen.getByPlaceholderText('如 DMS 审批助手'), {
      target: { value: 'Helper' }
    })
    clickCreate()
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('helper_3'))
    expect(createAgent.mock.calls.map((call) => call[0].id)).toEqual([
      'helper',
      'helper_2',
      'helper_3'
    ])
    expect(api.report.setConfig.mock.calls[0][0]).toBe('helper_3')
    expect(screen.queryByText(/already exists/)).toBeNull()
  })

  test('别的失败不改名重试', async () => {
    createAgent.mockRejectedValueOnce(Object.assign(new Error('down'), { code: 'E_INTERNAL' }))
    openCreate()
    fireEvent.change(screen.getByPlaceholderText('如 DMS 审批助手'), {
      target: { value: 'Helper' }
    })
    clickCreate()
    expect((await screen.findByRole('alert')).textContent).toContain('没保存上')
    expect(createAgent).toHaveBeenCalledTimes(1)
  })
})

describe('从邮件线程建跟进 Agent', () => {
  const PREFILL = threadFollowupPrefill('T-1', '跟进 Agent: 报价确认')
  const openPrefilled = (onCreated = vi.fn()): typeof onCreated => {
    render(
      <QueryClientProvider client={client}>
        <CustomAgentSettings cfg={null} prefill={PREFILL} onCreated={onCreated} />
      </QueryClientProvider>
    )
    return onCreated
  }
  afterEach(() => clearSettingsDraft(`${CREATE_DRAFT_KEY}thread:T-1`))

  test('预填名称和只盯这条线程的条件，Agent 和条件都开着，并说清保存后会怎样', () => {
    openPrefilled()
    expect(screen.getByPlaceholderText<HTMLInputElement>('如 DMS 审批助手').value).toBe(
      '跟进 Agent: 报价确认'
    )
    expect(screen.getByRole('switch', { name: '启用此 Agent' }).getAttribute('aria-checked')).toBe(
      'true'
    )
    const after = screen.getByTestId('when-after-save').textContent ?? ''
    expect(after).toMatch(/^保存后会自动运行：/)
    expect(after).toContain('指定的 1 条线程')
    expect(after).not.toContain('T-1')
  })

  test('建好后提示已开始跟进，8 秒内可以一键停用', async () => {
    const onCreated = openPrefilled()
    clickCreate()
    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    const id = onCreated.mock.calls[0][0] as string
    expect(createAgent.mock.calls[0][0]).toMatchObject({ enabled: true })
    expect(api.report.setConfig.mock.calls[0][1]).toMatchObject({
      enabled: true,
      trigger: { v: 2, triggers: [{ enabled: true, kind: 'email_filter', thread_ids: ['T-1'] }] }
    })
    const toast = useToastStore.getState().items.find((item) => item.title?.includes('已开始跟进'))!
    expect(toast.title).toBe('「跟进 Agent: 报价确认」已开始跟进')
    expect(toast.ttlMs).toBe(8000)
    expect(toast.action).toMatchObject({ kind: 'undo', label: '停用' })
    // 建好后团队页会换到新成员的设置，新建表单已经卸下；停用仍要生效。
    cleanup()
    act(() => toast.action!.onClick())
    await waitFor(() =>
      expect(api.report.setConfig).toHaveBeenLastCalledWith(id, { enabled: false })
    )
    await waitFor(() => expect(toasts()).toContain('已停用「跟进 Agent: 报价确认」'))
  })

  test('建之前关掉了 Agent，就不说「已开始跟进」', async () => {
    const onCreated = openPrefilled()
    fireEvent.click(screen.getByRole('switch', { name: '启用此 Agent' }))
    clickCreate()
    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    expect(api.report.setConfig.mock.calls[0][1]).toMatchObject({ enabled: false })
    expect(toasts().some((title) => title?.includes('已开始跟进'))).toBe(false)
  })

  test('没保存就离开，再从同一条线程进来接着写；空白新建不受影响', () => {
    openPrefilled()
    fireEvent.change(screen.getByPlaceholderText('如 DMS 审批助手'), {
      target: { value: '盯报价' }
    })
    cleanup()
    openPrefilled()
    expect(screen.getByPlaceholderText<HTMLInputElement>('如 DMS 审批助手').value).toBe('盯报价')
    cleanup()
    render(
      <QueryClientProvider client={client}>
        <CustomAgentSettings cfg={null} />
      </QueryClientProvider>
    )
    expect(screen.getByPlaceholderText<HTMLInputElement>('如 DMS 审批助手').value).toBe('')
  })
})
