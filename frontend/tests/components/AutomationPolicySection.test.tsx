// @vitest-environment happy-dom
//
// 自动化策略的规则等于免审批：删除先停用再真正删，删除、撤销或开关失败都不能让它悄悄重新生效。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { chat } = vi.hoisted(() => ({
  chat: {
    listPolicyRules: vi.fn(),
    setPolicyRuleEnabled: vi.fn(),
    deletePolicyRule: vi.fn(),
    listSkills: vi.fn(async () => []),
    listSkillEntrypoints: vi.fn(async () => [])
  }
}))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => ({ chat }) }))

import type { ExecPolicyRule } from '@shared/api/types'
import i18n from '@shared/i18n'
import { __resetDeferredCommits } from '@shared/lib/deferredCommit'
import { useToastStore } from '@shared/state/toast'
import { AutomationPolicySection } from '../../src/shared/components/agents/custom-agent/AutomationPolicySection'

await i18n.changeLanguage('zh-CN')

/** 服务器上的规则。写接口默认改它。 */
let server: ExecPolicyRule[]

async function open(): Promise<void> {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AutomationPolicySection
        agentId="helper"
        agentTitle="审批助手"
        triggerKind="email_filter"
        writeToolChoices={[]}
        mountedSkills={[]}
        skillsMode="defaults"
        onSkillsChange={() => {}}
      />
    </QueryClientProvider>
  )
  await screen.findByText('email_flag')
}

const ruleSwitch = (): HTMLElement => screen.getByRole('switch', { name: '启用规则「email_flag」' })
const clickDelete = (): void => void fireEvent.click(screen.getByRole('button', { name: '删除' }))
const toasts = (): (string | undefined)[] =>
  useToastStore.getState().items.map((toast) => toast.title)
const deleteToast = async (): Promise<number> => {
  await waitFor(() => expect(toasts()).toContain('已删除这条规则，匹配的操作会重新请你批准'))
  return useToastStore.getState().items.find((toast) => toast.title?.startsWith('已删除'))!.id
}

beforeEach(() => {
  server = [
    {
      id: 1,
      capability: 'domain_write',
      matcher: { v: 1, tool: 'email_flag' },
      contextMode: 'untrusted_trigger',
      agentId: 'helper',
      enabled: true,
      note: null,
      createdAt: '2026-07-04T09:00:00Z',
      lastUsedAt: null,
      useCount: 3,
      dangerous: false
    }
  ]
  chat.listPolicyRules.mockReset().mockImplementation(async () => server)
  chat.setPolicyRuleEnabled.mockReset().mockImplementation(async (id: number, enabled: boolean) => {
    server = server.map((rule) => (rule.id === id ? { ...rule, enabled } : rule))
  })
  chat.deletePolicyRule.mockReset().mockImplementation(async (id: number) => {
    server = server.filter((rule) => rule.id !== id)
  })
})

afterEach(() => {
  cleanup()
  __resetDeferredCommits()
  useToastStore.getState().clear()
})

describe('删除规则', () => {
  test('先停用再藏起来，撤销窗口结束才真正删除', async () => {
    await open()
    clickDelete()
    expect(chat.setPolicyRuleEnabled).toHaveBeenCalledWith(1, false)
    const id = await deleteToast()
    expect(screen.queryByText('email_flag')).toBeNull()
    expect(server[0].enabled).toBe(false)
    expect(chat.deletePolicyRule).not.toHaveBeenCalled()
    act(() => useToastStore.getState().dismiss(id))
    await waitFor(() => expect(server).toEqual([]))
    expect(screen.queryByText('email_flag')).toBeNull()
  })

  test('撤销：放回列表并重新启用', async () => {
    await open()
    clickDelete()
    const id = await deleteToast()
    act(() => useToastStore.getState().runAction(id))
    await waitFor(() => expect(toasts()).toContain('已撤销'))
    expect(server[0].enabled).toBe(true)
    await waitFor(() => expect(ruleSwitch().getAttribute('aria-checked')).toBe('true'))
    expect(chat.deletePolicyRule).not.toHaveBeenCalled()
  })

  test('原本就停用的规则，撤销后仍是停用', async () => {
    server = [{ ...server[0], enabled: false }]
    await open()
    clickDelete()
    const id = await deleteToast()
    act(() => useToastStore.getState().runAction(id))
    expect(toasts()).toContain('已撤销')
    expect(ruleSwitch().getAttribute('aria-checked')).toBe('false')
    expect(chat.setPolicyRuleEnabled.mock.calls).toEqual([[1, false]])
  })

  test('撤销失败：放回列表但保持停用，并说明', async () => {
    await open()
    clickDelete()
    const id = await deleteToast()
    chat.setPolicyRuleEnabled.mockRejectedValueOnce(new Error('boom'))
    act(() => useToastStore.getState().runAction(id))
    await waitFor(() => expect(toasts()).toContain('没能恢复这条规则，它仍在列表里，但已停用'))
    expect(ruleSwitch().getAttribute('aria-checked')).toBe('false')
  })

  test('真正删除失败：放回列表但保持停用，并说明', async () => {
    await open()
    clickDelete()
    const id = await deleteToast()
    chat.deletePolicyRule.mockRejectedValueOnce(new Error('boom'))
    act(() => useToastStore.getState().dismiss(id))
    await waitFor(() => expect(toasts()).toContain('没能删除这条规则，它仍在列表里，但已停用'))
    expect(ruleSwitch().getAttribute('aria-checked')).toBe('false')
  })

  test('停用这一步就失败：放回列表，不提示已删除', async () => {
    await open()
    chat.setPolicyRuleEnabled.mockRejectedValueOnce(new Error('boom'))
    clickDelete()
    await waitFor(() => expect(toasts()).toEqual(['没能删除这条规则，已放回列表']))
    expect(ruleSwitch().getAttribute('aria-checked')).toBe('true')
    expect(chat.deletePolicyRule).not.toHaveBeenCalled()
  })
})

describe('开关和读取', () => {
  test('拨动立刻生效；失败时拨回去并说明', async () => {
    await open()
    let fail = (_error: Error): void => {}
    chat.setPolicyRuleEnabled.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject
      })
    )
    fireEvent.click(ruleSwitch())
    await waitFor(() => expect(ruleSwitch().getAttribute('aria-checked')).toBe('false'))
    fail(new Error('boom'))
    await waitFor(() => expect(toasts()).toContain('未能切换「email_flag」，已恢复原状态'))
    expect(ruleSwitch().getAttribute('aria-checked')).toBe('true')
  })

  test('最近一次使用写成读得懂的时间', async () => {
    server = [{ ...server[0], lastUsedAt: new Date(Date.now() - 2 * 3600_000).toISOString() }]
    await open()
    expect(screen.getByText(/最近一次 2小时前/)).toBeTruthy()
  })

  test('规则读取失败不说成「还没有免审批规则」', async () => {
    chat.listPolicyRules.mockRejectedValue(new Error('boom'))
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AutomationPolicySection
          agentId="helper"
          agentTitle="审批助手"
          triggerKind={null}
          writeToolChoices={[]}
          mountedSkills={[]}
          skillsMode="defaults"
          onSkillsChange={() => {}}
        />
      </QueryClientProvider>
    )
    expect(
      await screen.findByText('没能读取免审批规则，暂时无法确认有没有规则在生效。')
    ).toBeTruthy()
    expect(screen.queryByText('还没有免审批规则。')).toBeNull()
    chat.listPolicyRules.mockImplementation(async () => server)
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByText('email_flag')).toBeTruthy()
  })

  test('建脚本规则时技能读取失败，不说成「还没有安装技能」；能重新加载', async () => {
    chat.listSkillEntrypoints.mockRejectedValueOnce(new Error('boom'))
    await open()
    fireEvent.click(screen.getByRole('button', { name: '新建规则' }))
    fireEvent.click(screen.getByRole('button', { name: '自动运行 Skill 脚本' }))
    expect(await screen.findByText('技能列表没加载出来，可能是后台服务还在启动。')).toBeTruthy()
    expect(screen.queryByText(/还没有安装技能/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByText(/还没有安装技能/)).toBeTruthy()
  })
})
