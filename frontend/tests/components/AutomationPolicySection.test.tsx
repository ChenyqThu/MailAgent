// @vitest-environment happy-dom
//
// 自动化策略的规则等于免审批：删除先停用再真正删，删除、撤销或开关失败都不能让它悄悄重新生效。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { chat } = vi.hoisted(() => ({
  chat: {
    listPolicyRules: vi.fn(),
    setPolicyRuleEnabled: vi.fn(),
    deletePolicyRule: vi.fn(),
    createPolicyRule: vi.fn(),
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
  await screen.findByText('更新邮件标记')
}

const ruleSwitch = (): HTMLElement => screen.getByRole('switch', { name: '启用规则「更新邮件标记」' })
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
    expect(screen.queryByText('更新邮件标记')).toBeNull()
    expect(server[0].enabled).toBe(false)
    expect(chat.deletePolicyRule).not.toHaveBeenCalled()
    act(() => useToastStore.getState().dismiss(id))
    await waitFor(() => expect(server).toEqual([]))
    expect(screen.queryByText('更新邮件标记')).toBeNull()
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
    await waitFor(() => expect(toasts()).toContain('未能切换「更新邮件标记」，已恢复原状态'))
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
    expect(await screen.findByText('更新邮件标记')).toBeTruthy()
  })

  test('建脚本规则时技能读取失败，不说成「还没有安装技能」；能重新加载', async () => {
    chat.listSkillEntrypoints.mockRejectedValueOnce(new Error('boom'))
    // 挂载区在技能清单为空时也会给安装指引，这里只看建规则的表单。
    chat.listSkills.mockResolvedValueOnce([{ name: 'email' }] as never)
    await open()
    fireEvent.click(screen.getByRole('button', { name: '新建规则' }))
    fireEvent.click(screen.getByRole('tab', { name: '自动运行技能脚本' }))
    expect(await screen.findByText('技能列表没加载出来，可能是后台服务还在启动。')).toBeTruthy()
    expect(screen.queryByText(/还没有安装技能/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByText(/还没有安装技能/)).toBeTruthy()
  })
})

describe('规则写成人话', () => {
  test('写工具用人话名，原名在悬停提示里；脚本参数拆成小块，任意值写「任意参数」；认不出的规则给复制详情', async () => {
    server = [
      server[0],
      {
        ...server[0],
        id: 2,
        capability: 'exec',
        matcher: {
          v: 1,
          argv0_realpath: '/usr/bin/python3',
          argv_template: [{ pin: '/skills/a/run.py' }, { any: true }, { arg: { kind: 'path_within' } }]
        }
      },
      { ...server[0], id: 3, capability: 'future_kind' as never, matcher: { v: 9, x: 1 } }
    ]
    await open()
    expect(screen.queryByText('email_flag')).toBeNull()
    fireEvent.focus(screen.getByText('更新邮件标记'))
    expect(await screen.findByText('email_flag')).toBeTruthy()
    expect(screen.getByText('/usr/bin/python3')).toBeTruthy()
    expect(screen.getByText('/skills/a/run.py')).toBeTruthy()
    expect(screen.getByText('任意参数')).toBeTruthy()
    expect(screen.getByText('目录范围')).toBeTruthy()
    expect(screen.queryByText(/<any>/)).toBeNull()
    expect(screen.getByText('其他规则')).toBeTruthy()
    expect(screen.queryByText(/"x":1/)).toBeNull()
    expect(screen.getByRole('button', { name: '复制详情' })).toBeTruthy()
  })
})

function renderSection(mountedSkills: string[], skillsMode: 'defaults' | 'explicit'): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AutomationPolicySection
        agentId="helper"
        agentTitle="审批助手"
        triggerKind="email_filter"
        writeToolChoices={[]}
        mountedSkills={mountedSkills}
        skillsMode={skillsMode}
        onSkillsChange={() => {}}
      />
    </QueryClientProvider>
  )
}

describe('技能挂载', () => {
  test('技能清单没读到：说没读到并能重试，不说成特意关掉了全部技能', async () => {
    chat.listSkills.mockRejectedValueOnce(new Error('boom'))
    renderSection([], 'explicit')
    expect(await screen.findByText('没能读取技能清单。')).toBeTruthy()
    expect(screen.queryByText(/还没有给它挂技能/)).toBeNull()
    chat.listSkills.mockResolvedValueOnce([{ name: 'email' }] as never)
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByText('还没有给它挂技能。')).toBeTruthy()
  })

  test('一个都没挂：收成一行入口，点「挂载技能」才展开可选技能', async () => {
    chat.listSkills.mockResolvedValueOnce([{ name: 'email' }, { name: 'search' }] as never)
    renderSection([], 'explicit')
    expect(await screen.findByText('还没有给它挂技能。')).toBeTruthy()
    expect(screen.queryByRole('checkbox', { name: 'email' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '挂载技能' }))
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'email' }).checked).toBe(false)
  })

  test('没有可用技能时给安装指引', async () => {
    renderSection([], 'explicit')
    expect(await screen.findByText(/还没有安装技能/)).toBeTruthy()
  })

  test('标题叫「技能」', async () => {
    renderSection(['email'], 'explicit')
    expect(await screen.findByText('技能')).toBeTruthy()
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'email' }).checked).toBe(true)
  })
})

describe('新建规则', () => {
  test('一条都没有时说明这一区管什么；点「新建规则」在弹窗里填，「取消」关上', async () => {
    server = []
    renderSection(['email'], 'explicit')
    expect(await screen.findByText('还没有免审批规则。')).toBeTruthy()
    expect(screen.getByText(/它自动运行时，哪些操作可以不经你批准/)).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '新建规则' }))
    expect(screen.getByRole('dialog', { name: '添加免审批规则' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  test('没填先说缺什么；填好点「创建」还要再确认一次才发请求，成功后关上弹窗', async () => {
    server = []
    chat.createPolicyRule.mockReset().mockResolvedValue({})
    renderSection(['email'], 'explicit')
    fireEvent.click(await screen.findByRole('button', { name: '新建规则' }))
    fireEvent.click(screen.getByRole('tab', { name: '访问联网域名免审批' }))
    fireEvent.click(screen.getByRole('button', { name: '创建' }))
    expect(screen.getByRole('alert')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: '网站' }), {
      target: { value: 'docs.example.com' }
    })
    fireEvent.click(screen.getByRole('button', { name: '创建' }))
    expect(chat.createPolicyRule).not.toHaveBeenCalled()
    const confirm = screen.getByRole('alertdialog', { name: '高危：免审批自动执行' })
    expect(within(confirm).getByText(/将在无人确认时访问 docs\.example\.com/)).toBeTruthy()
    expect(document.activeElement).toBe(within(confirm).getByRole('button', { name: '取消' }))
    fireEvent.click(within(confirm).getByRole('button', { name: '我已了解，创建规则' }))
    expect(chat.createPolicyRule).toHaveBeenCalledWith({
      capability: 'web',
      matcher: { v: 1, origin: 'docs.example.com' },
      agentId: 'helper'
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
