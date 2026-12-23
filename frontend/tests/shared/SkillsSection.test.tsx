// @vitest-environment happy-dom
//
// SkillsSection — task 07-22 per-skill clarification notes.
//
// Covers:
//   1. calendar skill row carries the calendarChatNote (对外 Skill 面 vs chat 日历工具 澄清).
//   2. notion_agent row shows notionAgentMasterOff note ONLY when the master flag
//      MAILAGENT_NOTION_AGENT_TOOL intent is off (skill toggle still operable).
//
// Pure UI test — better-sqlite3 / IPC free. useMailApi + env-flag intent are module-mocked.

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import type { SkillSummary } from '../../src/shared/api/types'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en-US' } })
}))

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }))

// Env-flag intent (notion master switch) — controlled per test via a mutable holder.
// Partial-mock the shared helpers module so useEnvFlagIntent is deterministic while
// resolveApiBaseUrl / the flag fetchers keep their real implementations.
const { notionMaster } = vi.hoisted(() => ({ notionMaster: { value: true } }))
vi.mock('@shared/components/settings/custom-ai/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/components/settings/custom-ai/shared')>()),
  useEnvFlagIntent: () => notionMaster.value,
  fetchSkillCreatorEnabled: async () => true,
  fetchAgentPluginsEnabled: async () => true
}))

// notion_agent's expandable config panel always mounts inside CollapsibleRegion — stub it so the
// test doesn't need the notionAgent IPC surface.
vi.mock('@shared/components/settings/custom-ai/NotionAgentSkillConfig', () => ({
  NotionAgentSkillConfig: () => createElement('div', { 'data-testid': 'notion-cfg' })
}))

// No leftover localStorage overrides → migrateLocalSkillOverrides is a no-op.
vi.mock('@shared/lib/skill_overrides', () => ({
  readSkillOverrides: () => ({}),
  writeSkillOverrides: vi.fn()
}))

const { listSkills, listSkillEntrypoints, listSkillTrust, grantSkillTrust, revokeSkillTrust } =
  vi.hoisted(() => ({
    listSkills: vi.fn<() => Promise<SkillSummary[]>>(),
    listSkillEntrypoints: vi.fn(),
    listSkillTrust: vi.fn(),
    grantSkillTrust: vi.fn(),
    revokeSkillTrust: vi.fn()
  }))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    chat: {
      listSkills,
      setSkillEnabled: vi.fn(),
      listSkillEntrypoints,
      listSkillTrust,
      grantSkillTrust,
      revokeSkillTrust
    }
  })
}))

import { SkillsSection } from '../../src/shared/components/settings/custom-ai/SkillsSection'
import { __resetPageDrafts } from '../../src/shared/components/settings/parts/pageDraft'
import { __resetDeferredCommits } from '../../src/shared/lib/deferredCommit'
import { __resetToastStore, useToastStore, type Toast } from '../../src/shared/state/toast'

const lastToast = (): Toast => useToastStore.getState().items.at(-1)!

function skill(partial: Partial<SkillSummary> & { name: string }): SkillSummary {
  return {
    name: partial.name,
    title: partial.title ?? partial.name,
    description: partial.description ?? `${partial.name} desc`,
    defaultEnabled: partial.defaultEnabled ?? true,
    enabled: partial.enabled ?? true,
    overridden: partial.overridden ?? false,
    sourceType: partial.sourceType ?? 'builtin',
    available: partial.available ?? true,
    unavailableReason: partial.unavailableReason ?? null,
    toolCount: partial.toolCount ?? 1,
    scopes: partial.scopes ?? [],
    installDir: partial.installDir ?? null,
    trustState: partial.trustState ?? null,
    lastError: partial.lastError ?? null
  } as SkillSummary
}

function renderUi() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return {
    ...render(createElement(QueryClientProvider, { client: qc }, createElement(SkillsSection))),
    queryClient: qc
  }
}

beforeEach(() => {
  notionMaster.value = true
  listSkills.mockResolvedValue([
    skill({ name: 'email', title: 'Email' }),
    skill({ name: 'calendar', title: 'Calendar' }),
    skill({ name: 'skill_creator', title: 'Skill Creator', toolCount: 0 }),
    skill({ name: 'custom_agent', title: 'Custom Agent', toolCount: 0 }),
    skill({ name: 'notion_agent', title: 'Notion Agent', enabled: false, defaultEnabled: false })
  ])
  listSkillEntrypoints.mockResolvedValue([])
  listSkillTrust.mockResolvedValue({ skillName: '', currentPackageHash: null, trusts: [] })
  grantSkillTrust.mockResolvedValue({})
  revokeSkillTrust.mockResolvedValue({ id: 'trust-1', revoked: true })
})

afterEach(() => {
  cleanup()
  __resetPageDrafts()
  __resetDeferredCommits()
  __resetToastStore()
  vi.clearAllMocks()
})

describe('SkillsSection — clarification notes', () => {
  test('内置技能只有出错信息、没有可展开的内容 → 不给展开箭头', async () => {
    listSkills.mockResolvedValue([
      skill({ name: 'email', title: 'Email', lastError: 'boom' })
    ])
    renderUi()
    await waitFor(() => expect(screen.getByText('Email')).toBeTruthy())
    expect(document.querySelector('[aria-expanded]')).toBeNull()
  })

  test('权限范围显示成人话，不显示内部代码', async () => {
    listSkills.mockResolvedValue([skill({ name: 'email', title: 'Email', scopes: ['email:read'] })])
    renderUi()
    expect(await screen.findByText(/settings\.skills\.scopeNames\.email_read/)).toBeTruthy()
    expect(screen.queryByText(/email:read/)).toBeNull()
  })

  test('calendar row carries the calendarChatNote', async () => {
    renderUi()
    await waitFor(() => expect(screen.getByText('Calendar')).toBeTruthy())
    // Exactly one calendar note (only the calendar skill row carries it).
    expect(screen.getAllByText('settings.skills.calendarChatNote')).toHaveLength(1)
  })

  test('notion_agent master OFF → shows notionAgentMasterOff note', async () => {
    notionMaster.value = false
    renderUi()
    await waitFor(() => expect(screen.getByText('Notion Agent')).toBeTruthy())
    expect(screen.getByText('settings.skills.notionAgentMasterOff')).toBeTruthy()
  })

  test('notion_agent master ON → no notionAgentMasterOff note', async () => {
    notionMaster.value = true
    renderUi()
    await waitFor(() => expect(screen.getByText('Notion Agent')).toBeTruthy())
    expect(screen.queryByText('settings.skills.notionAgentMasterOff')).toBeNull()
  })

  test('skill_creator and custom_agent notes deep-link to their builtin connector groups', async () => {
    renderUi()
    await waitFor(() => expect(screen.getByText('Skill Creator')).toBeTruthy())

    fireEvent.click(screen.getByText('settings.skills.skillCreatorChatNote'))
    fireEvent.click(screen.getByText('settings.skills.customAgentChatNote'))

    expect(navigate).toHaveBeenNthCalledWith(1, {
      to: '/connectors',
      search: { item: 'builtin:supply' }
    })
    expect(navigate).toHaveBeenNthCalledWith(2, {
      to: '/connectors',
      search: { item: 'builtin:agents' }
    })
  })

  test('user-created row grants trust for the server-listed entrypoint', async () => {
    listSkills.mockResolvedValue([
      skill({
        name: 'user-skill',
        title: 'User Skill',
        sourceType: 'user_created',
        trustState: 'stale',
        lastError: 'tampered:main.py'
      })
    ])
    listSkillEntrypoints.mockResolvedValue([
      { name: 'user-skill', dir: '/skills/user-skill', files: ['main.py'] }
    ])
    listSkillTrust.mockResolvedValue({
      skillName: 'user-skill',
      currentPackageHash: 'abcdef0123456789',
      trusts: []
    })
    renderUi()
    await waitFor(() => expect(screen.getByText('User Skill')).toBeTruthy())
    expect(screen.getByText('settings.skills.trustState.stale')).toBeTruthy()
    expect(screen.getByText('settings.skills.problem.tampered')).toBeTruthy()
    expect(screen.queryByText('tampered:main.py')).toBeNull()
    fireEvent.click(screen.getByText('User Skill'))
    await waitFor(() => expect(screen.getByText('settings.skills.trustVersion')).toBeTruthy())
    const trustButton = screen.getByRole('button', { name: 'settings.skills.trustVersion' })
    await waitFor(() => expect(trustButton.hasAttribute('disabled')).toBe(false))
    await act(async () => {
      fireEvent.click(trustButton)
      await Promise.resolve()
    })
    await waitFor(() =>
      expect(grantSkillTrust).toHaveBeenCalledWith('user-skill', '/skills/user-skill/main.py', {
        argvPattern: [],
        cwdScope: ['/skills/user-skill'],
        readScopes: [],
        writeScopes: [],
        networkMode: 'off',
        secretNames: []
      })
    )
  })

  test('revoking active trust refreshes both trust detail and resolved skill badge', async () => {
    listSkills.mockResolvedValue([
      skill({
        name: 'user-skill',
        title: 'User Skill',
        sourceType: 'user_created',
        trustState: 'trusted'
      })
    ])
    listSkillEntrypoints.mockResolvedValue([
      { name: 'user-skill', dir: '/skills/user-skill', files: ['main.py'] }
    ])
    listSkillTrust.mockResolvedValue({
      currentPackageHash: 'abcdef0123456789',
      trusts: [
        {
          id: 'trust-1',
          skillName: 'user-skill',
          packageHash: 'abcdef0123456789',
          entrypoint: '/skills/user-skill/main.py',
          policy: {
            argvPattern: [],
            cwdScope: ['/skills/user-skill'],
            readScopes: [],
            writeScopes: [],
            networkMode: 'off',
            secretNames: []
          },
          trustedAt: 1,
          revokedAt: null,
          state: 'trusted'
        }
      ]
    })
    const { queryClient } = renderUi()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await waitFor(() => expect(screen.getByText('User Skill')).toBeTruthy())
    fireEvent.click(screen.getByText('User Skill'))
    await waitFor(() => expect(screen.getByText('settings.skills.revokeTrust')).toBeTruthy())
    fireEvent.click(screen.getByText('settings.skills.revokeTrust'))
    await waitFor(() => expect(revokeSkillTrust).toHaveBeenCalledWith('user-skill', 'trust-1'))
    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['skillTrust', 'user-skill'] })
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['skills'] })
    })
  })
})

describe('SkillsSection — 信任与导出的反馈', () => {
  const policy = {
    argvPattern: ['{any}'],
    cwdScope: ['/skills/user-skill'],
    readScopes: [],
    writeScopes: [],
    networkMode: 'gated',
    secretNames: []
  }
  const trustWith = (currentPackageHash: string, packageHash = 'hash-1'): object => ({
    currentPackageHash,
    trusts: [
      {
        id: 'trust-1',
        skillName: 'user-skill',
        packageHash,
        entrypoint: '/skills/user-skill/main.py',
        policy,
        trustedAt: 1,
        revokedAt: null,
        state: packageHash === currentPackageHash ? 'trusted' : 'stale'
      }
    ]
  })

  async function openPanel(): Promise<void> {
    renderUi()
    fireEvent.click(await screen.findByText('User Skill'))
    await screen.findByText('settings.skills.revokeTrust')
  }
  const undo = (): void => act(() => useToastStore.getState().runAction(lastToast().id))

  beforeEach(() => {
    listSkills.mockResolvedValue([
      skill({
        name: 'user-skill',
        title: 'User Skill',
        sourceType: 'user_created',
        installDir: '/skills/user-skill'
      })
    ])
    listSkillEntrypoints.mockResolvedValue([
      { name: 'user-skill', dir: '/skills/user-skill', files: ['main.py'] }
    ])
    listSkillTrust.mockResolvedValue(trustWith('hash-1'))
  })

  test('授权成功和失败都有提示；失败后按钮能再点', async () => {
    await openPanel()
    const button = screen.getByRole('button', { name: 'settings.skills.trustVersion' })
    grantSkillTrust.mockRejectedValueOnce(
      Object.assign(new Error('package hash mismatch'), { code: 'E_INTERNAL' })
    )
    fireEvent.click(button)
    expect(button.hasAttribute('disabled')).toBe(true)
    await waitFor(() => expect(lastToast()?.title).toBe('settings.skills.trustFailed'))
    expect(lastToast().detail).toBe('errors.server')
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false))
    fireEvent.click(button)
    await waitFor(() => expect(lastToast().title).toBe('settings.skills.trustGranted'))
  })

  test('切到别的子页再回来，填到一半的授权范围还在，那一行仍展开', async () => {
    await openPanel()
    fireEvent.change(screen.getByLabelText('settings.skills.readScopes'), {
      target: { value: '/data' }
    })
    cleanup()
    renderUi()
    const field = (await screen.findByLabelText('settings.skills.readScopes')) as HTMLInputElement
    expect(field.value).toBe('/data')
    expect(screen.getByRole('button', { name: /User Skill/ }).getAttribute('aria-expanded')).toBe(
      'true'
    )
  })

  test('有问题的技能：「复制详情」不在展开按钮里面', async () => {
    listSkills.mockResolvedValue([
      skill({
        name: 'user-skill',
        title: 'User Skill',
        sourceType: 'user_created',
        lastError: 'tampered:scripts/run.py'
      })
    ])
    renderUi()
    const copy = await screen.findByRole('button', { name: 'common.copyDetails' })
    await waitFor(() => expect(document.querySelector('[aria-expanded]')).not.toBeNull())
    expect(copy.closest('[aria-expanded]')).toBeNull()
  })

  test('取消信任立即生效；撤销按原来的授权范围重新信任', async () => {
    await openPanel()
    fireEvent.click(screen.getByText('settings.skills.revokeTrust'))
    await waitFor(() => expect(lastToast()?.title).toBe('settings.skills.trustRevoked'))
    expect(revokeSkillTrust).toHaveBeenCalledWith('user-skill', 'trust-1')
    expect(grantSkillTrust).not.toHaveBeenCalled()
    listSkillTrust.mockResolvedValue({ currentPackageHash: 'hash-1', trusts: [] })
    grantSkillTrust.mockResolvedValue({ id: 'trust-2', packageHash: 'hash-1' })
    undo()
    await waitFor(() =>
      expect(grantSkillTrust).toHaveBeenCalledWith(
        'user-skill',
        '/skills/user-skill/main.py',
        policy
      )
    )
  })

  test('撤销前技能包变了 → 不恢复旧信任', async () => {
    await openPanel()
    fireEvent.click(screen.getByText('settings.skills.revokeTrust'))
    await waitFor(() => expect(lastToast()?.title).toBe('settings.skills.trustRevoked'))
    listSkillTrust.mockResolvedValue(trustWith('hash-2'))
    undo()
    await waitFor(() => expect(lastToast().title).toBe('settings.skills.trustRestoreFailed'))
    expect(lastToast().detail).toBe('settings.skills.trustRestoreStale')
    expect(grantSkillTrust).not.toHaveBeenCalled()
  })

  test('恢复的瞬间技能包变了 → 新版本不能沿用旧信任，立刻收回', async () => {
    await openPanel()
    fireEvent.click(screen.getByText('settings.skills.revokeTrust'))
    await waitFor(() => expect(lastToast()?.title).toBe('settings.skills.trustRevoked'))
    listSkillTrust.mockResolvedValue({ currentPackageHash: 'hash-1', trusts: [] })
    grantSkillTrust.mockResolvedValue({ id: 'trust-2', packageHash: 'hash-2' })
    undo()
    await waitFor(() => expect(revokeSkillTrust).toHaveBeenCalledWith('user-skill', 'trust-2'))
    await waitFor(() => expect(lastToast().title).toBe('settings.skills.trustRestoreFailed'))
    expect(lastToast().detail).toBe('settings.skills.trustRestoreStale')
  })

  test('取消后又重新授权过 → 撤销不会用旧的授权范围盖掉新的', async () => {
    await openPanel()
    fireEvent.click(screen.getByText('settings.skills.revokeTrust'))
    await waitFor(() => expect(lastToast()?.title).toBe('settings.skills.trustRevoked'))
    listSkillTrust.mockClear()
    listSkillTrust.mockResolvedValue(trustWith('hash-1'))
    undo()
    await waitFor(() => expect(listSkillTrust).toHaveBeenCalled())
    await waitFor(() => expect(lastToast().title).not.toBe('settings.skills.trustRevoked'))
    expect(grantSkillTrust).not.toHaveBeenCalled()
  })

  test('已经失效的信任，取消后不提供撤销', async () => {
    listSkillTrust.mockResolvedValue(trustWith('hash-2', 'hash-1'))
    await openPanel()
    fireEvent.click(screen.getByText('settings.skills.revokeTrust'))
    await waitFor(() => expect(lastToast()?.title).toBe('settings.skills.trustRevoked'))
    expect(lastToast().action).toBeUndefined()
  })

  test('取消信任失败 → 有提示', async () => {
    revokeSkillTrust.mockRejectedValue(new Error('boom'))
    await openPanel()
    fireEvent.click(screen.getByText('settings.skills.revokeTrust'))
    await waitFor(() => expect(lastToast()?.title).toBe('settings.skills.revokeFailed'))
  })

  test('导出失败 → 有提示', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ status: 'error', error: { code: 'E_NOT_FOUND', message: 'gone' } }),
            { status: 404 }
          )
      )
    )
    await openPanel()
    fireEvent.click(screen.getByText('settings.skills.exportSkill'))
    await waitFor(() => expect(lastToast()?.title).toBe('settings.skills.exportFailed'))
    expect(lastToast().detail).toBe('errors.notFound')
    vi.unstubAllGlobals()
  })

  test('技能列表读失败 → 说没加载出来，能重新加载', async () => {
    listSkills.mockRejectedValueOnce(new Error('E_NETWORK'))
    renderUi()
    await screen.findByText('settings.skills.loadError')
    fireEvent.click(screen.getByText('common.reload'))
    await screen.findByText('User Skill')
  })

  test('已经显示着列表，后台重读失败 → 列表留着，不整块换成失败态', async () => {
    const { queryClient } = renderUi()
    await screen.findByText('User Skill')
    listSkills.mockRejectedValueOnce(new Error('E_NETWORK'))
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['skills'] })
    })
    await waitFor(() => expect(queryClient.getQueryState(['skills'])?.status).toBe('error'))
    expect(screen.getByText('User Skill')).toBeTruthy()
    expect(screen.queryByText('settings.skills.loadError')).toBeNull()
  })

  test('读到的列表是空的 → 不说「没加载出来」', async () => {
    listSkills.mockResolvedValueOnce([])
    renderUi()
    await waitFor(() => expect(listSkills).toHaveBeenCalled())
    await act(async () => {})
    expect(screen.queryByText('settings.skills.loadError')).toBeNull()
  })
})
