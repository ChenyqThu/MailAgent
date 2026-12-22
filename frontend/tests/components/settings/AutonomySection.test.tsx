// @vitest-environment happy-dom
//
// 设置 → 事项 →「放手程度」：选档只发被改的那一项、失败还原、两档的清单、自定义 Agent 单独设置。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import type { ProactiveSettingsDto } from '@shared/api/assistant'
import i18n from '@shared/i18n'

const { getProactiveSettings, updateProactiveSettings, toastFailure, agents } = vi.hoisted(() => ({
  getProactiveSettings: vi.fn(),
  updateProactiveSettings: vi.fn(),
  toastFailure: vi.fn(),
  agents: { current: [] as { id: string; title: string; enabled: boolean }[] }
}))

vi.mock('@shared/api/assistant', () => ({ getProactiveSettings, updateProactiveSettings }))
vi.mock('@shared/lib/toastFailure', () => ({ toastFailure }))
vi.mock('@shared/components/matters/hooks', () => ({
  useMatterAgentProfiles: () => ({
    data: agents.current,
    isError: false,
    isFetching: false,
    dataUpdatedAt: 1,
    refetch: vi.fn()
  })
}))
vi.mock('@shared/components/agents/AgentAvatar', () => ({ AgentAvatar: () => null }))

const { AutonomySection } = await import('@shared/components/settings/proactive/AutonomySection')

await i18n.changeLanguage('zh-CN')

const VENDOR = { id: 'vendor', title: '供应链 Agent', enabled: true }
const WEEKLY = { id: 'weekly', title: '周会 Agent', enabled: true }
const OFF = { id: 'off', title: '停用的 Agent', enabled: false }

/** 假服务端：保存会改动它，之后的重新读取读到的就是保存后的值 */
let server: ProactiveSettingsDto

function serve(patch: Partial<ProactiveSettingsDto> = {}) {
  server = { autonomy: 'proactive', agent_autonomy: {}, ...patch } as ProactiveSettingsDto
}

async function mounted() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <AutonomySection />
    </QueryClientProvider>
  )
  await screen.findByRole('radio', { name: /主动/ })
}

const checked = (name: RegExp) => screen.getByRole('radio', { name }).getAttribute('aria-checked')
const rule = (id: string) => screen.getByTestId(`autonomy-rule-${id}`).textContent
const agentSelect = (title: string) => screen.getByRole('combobox', { name: `${title} 的放手程度` })

async function pick(title: string, option: string) {
  fireEvent.keyDown(agentSelect(title), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('option', { name: option }))
}

beforeEach(() => {
  vi.clearAllMocks()
  agents.current = [VENDOR, WEEKLY, OFF]
  serve()
  getProactiveSettings.mockImplementation(async () => server)
  updateProactiveSettings.mockImplementation(async (patch: object) => {
    server = { ...server, ...patch }
    return server
  })
})
afterEach(cleanup)

/** 保存失败，且之后的重新读取一直不回来：界面上的值只能来自还原 */
function failSave() {
  updateProactiveSettings.mockImplementation(async () => {
    getProactiveSettings.mockImplementation(() => new Promise(() => {}))
    throw new Error('offline')
  })
}

describe('总设置', () => {
  test('选另一档只发这一项，清单跟着换', async () => {
    await mounted()
    expect(checked(/主动/)).toBe('true')
    expect(rule('addTask')).toContain('有把握的直接做，可撤销')
    expect(rule('agentWrites')).toContain('直接做')

    fireEvent.click(screen.getByRole('radio', { name: /谨慎/ }))

    await waitFor(() => expect(checked(/谨慎/)).toBe('true'))
    expect(updateProactiveSettings.mock.calls).toEqual([[{ autonomy: 'careful' }]])
    expect(rule('addTask')).toContain('先问你')
    expect(rule('agentWrites')).toContain('先问你')
    expect(rule('replyDraft')).toContain('不做')
  })

  test('没存上就还原并提示', async () => {
    await mounted()
    failSave()
    fireEvent.click(screen.getByRole('radio', { name: /谨慎/ }))
    await waitFor(() => expect(toastFailure).toHaveBeenCalled())
    expect(checked(/主动/)).toBe('true')
  })
})

describe('单独设置', () => {
  test('只列启用的 Agent；选一档、改回跟随都发整张表', async () => {
    serve({ agent_autonomy: { weekly: 'proactive' } })
    await mounted()
    expect(screen.queryByText('停用的 Agent')).toBeNull()
    expect(agentSelect('供应链 Agent').textContent).toContain('跟随总设置')

    await pick('供应链 Agent', '谨慎')
    await waitFor(() => expect(agentSelect('供应链 Agent').textContent).toContain('谨慎'))
    expect(updateProactiveSettings.mock.calls[0]).toEqual([
      { agent_autonomy: { weekly: 'proactive', vendor: 'careful' } }
    ])

    await pick('周会 Agent', '跟随总设置')
    await waitFor(() => expect(updateProactiveSettings).toHaveBeenCalledTimes(2))
    expect(updateProactiveSettings.mock.calls[1]).toEqual([
      { agent_autonomy: { vendor: 'careful' } }
    ])
  })

  test('没存上就还原并提示', async () => {
    await mounted()
    failSave()
    await pick('供应链 Agent', '谨慎')
    await waitFor(() => expect(toastFailure).toHaveBeenCalled())
    expect(within(agentSelect('供应链 Agent')).getByText('跟随总设置')).toBeTruthy()
  })

  test('没有启用的自定义 Agent 时整块不显示', async () => {
    agents.current = [OFF]
    await mounted()
    expect(screen.queryByTestId('autonomy-agents')).toBeNull()
  })
})
