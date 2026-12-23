// @vitest-environment happy-dom
//
// 自动化策略、技能开关、技能密钥：删除可撤销、开关立刻生效。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ExecPolicyRule, SkillSummary } from '@shared/api/types'

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@shared/components/settings/custom-ai/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/components/settings/custom-ai/shared')>()),
  fetchExecPolicyEnabled: async () => true,
  fetchSkillInstallEnabled: async () => true,
  fetchSkillCreatorEnabled: async () => false,
  fetchAgentPluginsEnabled: async () => false
}))

const chat = vi.hoisted(() => ({
  listPolicyRules: vi.fn(),
  setPolicyRuleEnabled: vi.fn(),
  deletePolicyRule: vi.fn(),
  listSkills: vi.fn(),
  setSkillEnabled: vi.fn(),
  listSkillSecretMeta: vi.fn(),
  putSkillSecret: vi.fn(),
  deleteSkillSecret: vi.fn(),
  getSkillConfig: vi.fn(),
  fetchSkillPack: vi.fn(),
  uninstallSkillPack: vi.fn()
}))
const api = vi.hoisted(() => ({ chat }))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))

import i18n from '@shared/i18n'
import { ExecPolicySection } from '@shared/components/settings/custom-ai/ExecPolicySection'
import { SkillPacksSection } from '@shared/components/settings/custom-ai/SkillPacksSection'
import { SkillsSection } from '@shared/components/settings/custom-ai/SkillsSection'
import { __resetPageDrafts } from '@shared/components/settings/parts/pageDraft'
import { __resetDeferredCommits } from '@shared/lib/deferredCommit'
import { useCommandContext } from '@shared/state/command-context'
import { useToastStore, type Toast } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const toasts = (): Toast[] => useToastStore.getState().items
const lastToast = (): Toast => toasts().at(-1)!
const undoLast = (): void => act(() => useToastStore.getState().runAction(lastToast().id))
const closeLast = (): void => act(() => useToastStore.getState().dismiss(lastToast().id))

function mount(ui: React.ReactElement): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

afterEach(() => {
  cleanup()
  __resetPageDrafts()
  __resetDeferredCommits()
  useToastStore.setState({ items: [] })
  vi.resetAllMocks()
})

describe('自动化策略', () => {
  let rules: ExecPolicyRule[]
  const log: string[] = []

  beforeEach(() => {
    log.length = 0
    rules = [
      {
        id: 7,
        capability: 'file_read',
        matcher: { realpath_prefix: '/tmp/demo' },
        contextMode: 'manual_chat',
        enabled: true,
        note: null,
        createdAt: '',
        lastUsedAt: null,
        useCount: 0,
        dangerous: false
      }
    ]
    chat.listPolicyRules.mockImplementation(async () => rules)
    chat.setPolicyRuleEnabled.mockImplementation(async (id: number, enabled: boolean) => {
      log.push(`set ${id} ${enabled}`)
      rules = rules.map((r) => (r.id === id ? { ...r, enabled } : r))
    })
    chat.deletePolicyRule.mockImplementation(async (id: number) => {
      log.push(`delete ${id}`)
      rules = rules.filter((r) => r.id !== id)
    })
  })

  const clickDelete = async (): Promise<void> => {
    fireEvent.click(await screen.findByLabelText(/^删除策略：/))
    await waitFor(() => expect(toasts()).toHaveLength(1))
  }
  const toggleState = async (): Promise<string | null> =>
    (await screen.findByLabelText(/^启用或停用策略：/)).getAttribute('aria-checked')

  test('删除立刻停用规则，窗口结束才真正删掉', async () => {
    mount(<ExecPolicySection />)
    await clickDelete()
    expect(screen.queryByText('/tmp/demo')).toBeNull()
    expect(log).toEqual(['set 7 false'])
    closeLast()
    await waitFor(() => expect(log).toEqual(['set 7 false', 'delete 7']))
  })

  test('读取失败 → 说没加载出来，不说还没有策略；能重新加载', async () => {
    chat.listPolicyRules.mockRejectedValueOnce(new Error('offline'))
    mount(<ExecPolicySection />)
    await screen.findByText(/暂时无法确认有没有规则在生效/)
    fireEvent.click(screen.getByText('重新加载'))
    expect(await toggleState()).toBe('true')
  })

  test('撤销后规则重新启用', async () => {
    mount(<ExecPolicySection />)
    await clickDelete()
    undoLast()
    await waitFor(() => expect(lastToast()?.title).toBe('已撤销'))
    expect(log).toEqual(['set 7 false', 'set 7 true'])
    expect(await toggleState()).toBe('true')
  })

  test('删除前就停用着的规则，撤销后仍然停用', async () => {
    rules = [{ ...rules[0], enabled: false }]
    mount(<ExecPolicySection />)
    await clickDelete()
    undoLast()
    expect(await toggleState()).toBe('false')
    expect(log).not.toContain('set 7 true')
  })

  test('撤销时重新启用失败：开关显示停用，并如实说明', async () => {
    mount(<ExecPolicySection />)
    await clickDelete()
    chat.setPolicyRuleEnabled.mockRejectedValue(new Error('offline'))
    undoLast()
    await waitFor(() =>
      expect(lastToast()?.title).toBe('未能恢复这条策略，它仍在列表里，但已停用')
    )
    expect(await toggleState()).toBe('false')
  })

  test('停用失败：规则留在列表里，不进入删除', async () => {
    chat.setPolicyRuleEnabled.mockRejectedValue(new Error('offline'))
    mount(<ExecPolicySection />)
    await clickDelete()
    expect(lastToast().title).toBe('未能删除这条策略，已放回列表')
    expect(await screen.findByText('/tmp/demo')).toBeTruthy()
    expect(chat.deletePolicyRule).not.toHaveBeenCalled()
  })

  test('删除请求失败：规则回到列表，保持停用', async () => {
    chat.deletePolicyRule.mockRejectedValue(new Error('offline'))
    mount(<ExecPolicySection />)
    await clickDelete()
    closeLast()
    await waitFor(() =>
      expect(lastToast()?.title).toBe('未能删除这条策略，它仍在列表里，但已停用')
    )
    expect(await toggleState()).toBe('false')
  })
})

const skill = (over: Partial<SkillSummary>): SkillSummary =>
  ({
    name: 'demo',
    title: '演示技能',
    description: '',
    defaultEnabled: true,
    enabled: true,
    overridden: false,
    sourceType: 'builtin',
    available: true,
    unavailableReason: null,
    toolCount: 1,
    scopes: [],
    installDir: null,
    trustState: null,
    lastError: null,
    ...over
  }) as SkillSummary

test('技能开关立刻翻转，失败后恢复', async () => {
  let fail = (): void => {}
  chat.listSkills.mockResolvedValue([skill({})])
  chat.setSkillEnabled.mockReturnValue(
    new Promise((_, reject) => (fail = () => reject(new Error('offline'))))
  )
  mount(<SkillsSection />)
  const toggle = await screen.findByRole('switch')
  fireEvent.click(toggle)
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'))
  fail()
  await waitFor(() => expect(lastToast()?.title).toBe('未能切换「演示技能」，已恢复原状态'))
  expect(toggle.getAttribute('aria-checked')).toBe('true')
})

test('技能的不可用原因和最近错误说人话，不显示后端原文', async () => {
  chat.listSkills.mockResolvedValue([
    skill({
      available: false,
      unavailableReason: 'MCP connector not configured (invocation deferred to a later phase)',
      sourceType: 'skill_pack',
      lastError: 'tampered:scripts/run.py'
    })
  ])
  mount(<SkillsSection />)
  expect(await screen.findByText(/需要的 MCP 连接器还没配置/)).toBeTruthy()
  expect(screen.getByText(/「scripts\/run\.py」在安装后被改动过/)).toBeTruthy()
  expect(screen.queryByText(/MCP connector not configured/)).toBeNull()
  expect(screen.queryByText(/tampered:/)).toBeNull()
})

describe('技能密钥', () => {
  let secrets: string[]
  const log: string[] = []

  beforeEach(() => {
    log.length = 0
    secrets = ['DEMO_KEY']
    chat.listSkills.mockResolvedValue([skill({ sourceType: 'skill_pack' })])
    chat.getSkillConfig.mockResolvedValue({})
    chat.listSkillSecretMeta.mockImplementation(async () =>
      secrets.map((name) => ({ name, updatedAt: null }))
    )
    chat.deleteSkillSecret.mockImplementation(async (_skill: string, name: string) => {
      log.push(`delete ${name}`)
      secrets = secrets.filter((s) => s !== name)
    })
    chat.putSkillSecret.mockImplementation(async (_skill: string, name: string) => {
      log.push(`put ${name}`)
      secrets = [...secrets, name]
    })
  })

  const openAndDelete = async (): Promise<void> => {
    mount(<SkillPacksSection />)
    fireEvent.click(await screen.findByLabelText('配置「演示技能」'))
    fireEvent.click(await screen.findByLabelText('删除密钥 DEMO_KEY'))
    await waitFor(() => expect(screen.queryByText('DEMO_KEY')).toBeNull())
  }

  test('删除可撤销', async () => {
    await openAndDelete()
    expect(lastToast().title).toBe('已删除密钥「DEMO_KEY」')
    undoLast()
    expect(await screen.findByText('DEMO_KEY')).toBeTruthy()
    expect(log).toEqual([])
  })

  test('窗口内重新添加同名密钥：先删旧的再存新的', async () => {
    await openAndDelete()
    fireEvent.change(screen.getByPlaceholderText('密钥名（如 MY_API_KEY）'), {
      target: { value: 'DEMO_KEY' }
    })
    fireEvent.change(screen.getByPlaceholderText('值'), { target: { value: 'fake-value' } })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    await waitFor(() => expect(log).toEqual(['delete DEMO_KEY', 'put DEMO_KEY']))
    expect(await screen.findByText('DEMO_KEY')).toBeTruthy()
  })
})

// 读失败要说「没加载出来」并能重试，不能显示成「还没有安装 / 没有密钥」。
describe('技能包读取失败', () => {
  test('技能包列表读失败 → 不说还没有安装；能重新加载', async () => {
    chat.listSkills.mockRejectedValue(new Error('offline'))
    mount(<SkillPacksSection />)
    expect(await screen.findByText('技能列表没加载出来，可能是后台服务还在启动。')).toBeTruthy()
    expect(screen.queryByText(/还没有安装技能/)).toBeNull()
    chat.listSkills.mockResolvedValue([skill({ sourceType: 'skill_pack' })])
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByLabelText('配置「演示技能」')).toBeTruthy()
  })

  test('卸载确认里的密钥列表读失败 → 不说没有密钥；能重试', async () => {
    chat.listSkills.mockResolvedValue([skill({ sourceType: 'skill_pack' })])
    chat.listSkillSecretMeta.mockRejectedValue(new Error('offline'))
    mount(<SkillPacksSection />)
    fireEvent.click(await screen.findByLabelText('卸载「演示技能」'))
    expect(await screen.findByText('没能读取这个技能已存的密钥')).toBeTruthy()
    expect(screen.queryByText('（无已存密钥）')).toBeNull()
    chat.listSkillSecretMeta.mockResolvedValue([{ name: 'DEMO_KEY', updatedAt: null }])
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByText('DEMO_KEY')).toBeTruthy()
  })

  test('配置里的密钥列表读失败 → 不一直转圈，也不说尚无密钥', async () => {
    chat.listSkills.mockResolvedValue([skill({ sourceType: 'skill_pack' })])
    chat.getSkillConfig.mockResolvedValue({})
    chat.listSkillSecretMeta.mockRejectedValue(new Error('offline'))
    mount(<SkillPacksSection />)
    fireEvent.click(await screen.findByLabelText('配置「演示技能」'))
    expect(await screen.findByText('没能读取这个技能已存的密钥')).toBeTruthy()
    expect(screen.queryByText('尚无已存密钥。')).toBeNull()
    expect(screen.getByRole('button', { name: '重新加载' })).toBeTruthy()
  })
  test('技能包配置读失败 → 不一直转圈，能重新加载', async () => {
    chat.listSkills.mockResolvedValue([skill({ sourceType: 'skill_pack' })])
    chat.listSkillSecretMeta.mockResolvedValue([])
    chat.getSkillConfig.mockRejectedValue(new Error('offline'))
    mount(<SkillPacksSection />)
    fireEvent.click(await screen.findByLabelText('配置「演示技能」'))
    expect(await screen.findByText('技能包配置读取失败')).toBeTruthy()
    chat.getSkillConfig.mockResolvedValue({})
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByText(/还没有配置项/)).toBeTruthy()
    expect(screen.queryByText('技能包配置读取失败')).toBeNull()
  })

  test('配置已读到、后台刷新失败 → 编辑器和密钥留着，上方提示数据旧了并可重试', async () => {
    chat.listSkills.mockResolvedValue([skill({ sourceType: 'skill_pack' })])
    chat.listSkillSecretMeta.mockResolvedValue([{ name: 'DEMO_KEY', updatedAt: null }])
    chat.getSkillConfig.mockResolvedValue({ region: 'eu' })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <SkillPacksSection />
      </QueryClientProvider>
    )
    fireEvent.click(await screen.findByLabelText('配置「演示技能」'))
    const editor = (): HTMLTextAreaElement | null => document.querySelector('textarea')
    await waitFor(() => expect(editor()?.value).toContain('"region": "eu"'))
    chat.getSkillConfig.mockRejectedValue(new Error('offline'))
    chat.listSkillSecretMeta.mockRejectedValue(new Error('offline'))
    await act(async () => {
      await client.refetchQueries()
    })
    await waitFor(() => expect(screen.getAllByText(/刷新失败，显示的是/)).toHaveLength(2))
    expect(editor()?.value).toContain('"region": "eu"')
    expect(screen.getByText('DEMO_KEY')).toBeTruthy()
    expect(screen.queryByText('技能包配置读取失败')).toBeNull()
    expect(screen.queryByText('没能读取这个技能已存的密钥')).toBeNull()
    chat.getSkillConfig.mockResolvedValue({ region: 'eu' })
    chat.listSkillSecretMeta.mockResolvedValue([{ name: 'DEMO_KEY', updatedAt: null }])
    for (const btn of screen.getAllByRole('button', { name: '重新加载' })) fireEvent.click(btn)
    await waitFor(() => expect(screen.queryByText(/刷新失败，显示的是/)).toBeNull())
  })
})

test('卸载技能包成功的提示用标题，与失败提示同一个叫法', async () => {
  chat.listSkills.mockResolvedValue([skill({ sourceType: 'skill_pack' })])
  chat.listSkillSecretMeta.mockResolvedValue([])
  chat.uninstallSkillPack.mockResolvedValue(undefined)
  mount(<SkillPacksSection />)
  fireEvent.click(await screen.findByLabelText('卸载「演示技能」'))
  fireEvent.click(await screen.findByRole('button', { name: '确认卸载' }))
  await waitFor(() => expect(lastToast()?.title).toBe('已卸载「演示技能」'))
})

describe('安装技能包', () => {
  test('⌘K 里有「安装技能」，运行后打开安装弹窗', async () => {
    chat.listSkills.mockResolvedValue([])
    mount(<SkillPacksSection />)
    await waitFor(() =>
      expect(useCommandContext.getState().registrations.map((r) => r.title)).toContain('技能')
    )
    const cmd = useCommandContext
      .getState()
      .registrations.flatMap((r) => r.commands)
      .find((c) => c.label === '安装技能')!
    act(() => void cmd.run())
    expect(await screen.findByRole('dialog')).toBeTruthy()
  })

  test('地址框按回车就获取；包里没有清单时说清楚', async () => {
    chat.listSkills.mockResolvedValue([skill({ sourceType: 'skill_pack' })])
    chat.fetchSkillPack.mockRejectedValue(
      Object.assign(new Error('no SKILL.md found'), { code: 'E_PACK_NO_MANIFEST' })
    )
    mount(<SkillPacksSection />)
    fireEvent.click(await screen.findByRole('button', { name: /安装/ }))
    const dialog = await screen.findByRole('dialog')
    const input = within(dialog).getByRole('textbox')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(chat.fetchSkillPack).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: 'owner/repo' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(chat.fetchSkillPack).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(lastToast()?.title).toBe('获取技能包预览失败'))
    expect(chat.fetchSkillPack).toHaveBeenCalledWith({ sourceUrl: 'owner/repo' })
    expect(lastToast().detail).toMatch(/没有 SKILL\.md/)
  })
})
