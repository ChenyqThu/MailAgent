// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, vars?: { path?: string; status?: string }) =>
      vars?.path ? `${vars.path}: ${vars.status}` : key
  })
}))
const pluginFlag = vi.hoisted(() => ({ enabled: false }))
vi.mock('@shared/components/settings/custom-ai/shared', () => ({
  fetchSkillCreatorEnabled: async () => true,
  fetchAgentPluginsEnabled: async () => pluginFlag.enabled
}))
const scrollToAnchorWhenReady = vi.hoisted(() => vi.fn())
vi.mock('@shared/components/settings/aiTabAnchors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/components/settings/aiTabAnchors')>()),
  scrollToAnchorWhenReady
}))

const {
  listSkillDrafts,
  getSkillDraft,
  readSkillDraftFile,
  publishSkillDraft,
  discardSkillDraft,
  importAgentPlugin
} = vi.hoisted(() => ({
  listSkillDrafts: vi.fn(),
  getSkillDraft: vi.fn(),
  readSkillDraftFile: vi.fn(),
  publishSkillDraft: vi.fn(),
  discardSkillDraft: vi.fn(),
  importAgentPlugin: vi.fn()
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    chat: {
      listSkillDrafts,
      getSkillDraft,
      readSkillDraftFile,
      publishSkillDraft,
      discardSkillDraft,
      importAgentPlugin
    }
  })
}))

import { __resetDeferredCommits } from '@shared/lib/deferredCommit'
import { useToastStore } from '@shared/state/toast'
import { SkillDraftsSection } from '../../src/shared/components/settings/custom-ai/SkillDraftsSection'

function renderUi() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(createElement(QueryClientProvider, { client }, createElement(SkillDraftsSection)))
}

const DRAFT_ID = 'weekly-helper-012345abcdef'
const draft = {
  id: DRAFT_ID,
  name: 'weekly-helper',
  status: 'valid',
  manifest: {},
  validation: { valid: true, package_hash: 'abc' },
  sourceSessionId: null,
  createdAt: 1,
  updatedAt: 2,
  files: [{ path: 'SKILL.md', bytes: 20 }]
}

beforeEach(() => {
  pluginFlag.enabled = false
  listSkillDrafts.mockResolvedValue([draft])
  getSkillDraft.mockResolvedValue(draft)
  readSkillDraftFile.mockResolvedValue('# Weekly helper')
  publishSkillDraft.mockResolvedValue({})
  discardSkillDraft.mockResolvedValue(draft)
  importAgentPlugin.mockResolvedValue({
    plugin: { name: 'demo', source: 'upload' },
    skills: [],
    mcpServers: []
  })
})

afterEach(() => {
  cleanup()
  __resetDeferredCommits()
  useToastStore.setState({ items: [] })
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('SkillDraftsSection', () => {
  async function openDraft(): Promise<void> {
    renderUi()
    fireEvent.click(await screen.findByText('weekly-helper'))
    await screen.findByText('# Weekly helper')
  }

  test('publish and enable → 提示里可以跳到技能列表', async () => {
    await openDraft()
    expect(screen.getByText('SKILL.md')).toBeTruthy()
    fireEvent.click(screen.getByText('settings.skillDrafts.publishAndEnable'))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(publishSkillDraft).toHaveBeenCalledWith(DRAFT_ID, true)

    const toast = useToastStore.getState().items[0]
    expect(toast.title).toBe('settings.skillDrafts.published')
    expect(toast.detail).toBeUndefined()
    expect(toast.action?.kind).toBeUndefined()
    useToastStore.getState().runAction(toast.id)
    expect(scrollToAnchorWhenReady).toHaveBeenCalledWith('settings-ai-skills')
  })

  test('只发布不启用 → 提示说明还没启用', async () => {
    await openDraft()
    fireEvent.click(screen.getByText('settings.skillDrafts.publishOnly'))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(publishSkillDraft).toHaveBeenCalledWith(DRAFT_ID, false)
    expect(useToastStore.getState().items[0].detail).toBe('settings.skillDrafts.publishedDisabled')
  })

  test('发布失败 → 说明失败，按钮恢复可点', async () => {
    publishSkillDraft.mockRejectedValue(new Error('boom'))
    await openDraft()
    const button = screen.getByText('settings.skillDrafts.publishAndEnable') as HTMLButtonElement
    fireEvent.click(button)
    await waitFor(() =>
      expect(useToastStore.getState().items[0]?.title).toBe('settings.skillDrafts.publishFailed')
    )
    await waitFor(() => expect(button.disabled).toBe(false))
  })

  test('丢弃可以撤销：撤销后草稿回到列表，后端没有被调用', async () => {
    await openDraft()
    fireEvent.click(screen.getByText('settings.skillDrafts.discard'))
    await waitFor(() => expect(screen.queryByText('weekly-helper')).toBeNull())
    useToastStore.getState().runAction(useToastStore.getState().items[0].id)
    expect(await screen.findByText('weekly-helper')).toBeTruthy()
    expect(discardSkillDraft).not.toHaveBeenCalled()
  })

  test('丢弃提交后，后端返回的已丢弃记录不再出现在列表里', async () => {
    await openDraft()
    listSkillDrafts.mockResolvedValue([{ ...draft, status: 'discarded' }])
    fireEvent.click(screen.getByText('settings.skillDrafts.discard'))
    useToastStore.getState().dismiss(useToastStore.getState().items[0].id)
    await waitFor(() => expect(discardSkillDraft).toHaveBeenCalledWith(DRAFT_ID))
    await waitFor(() => expect(listSkillDrafts).toHaveBeenCalledTimes(2))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.queryByText('weekly-helper')).toBeNull()
  })

  test('plugin import entry follows the agent plugins flag', async () => {
    pluginFlag.enabled = true
    const { container } = renderUi()
    expect(await screen.findByText('settings.skillDrafts.pluginImport')).toBeTruthy()
    expect(container.querySelector('input[type="file"][accept*=".zip"]')).toBeTruthy()
  })

  test('plugin import entry is hidden when the flag is off', async () => {
    renderUi()
    await waitFor(() => expect(screen.getByText('weekly-helper')).toBeTruthy())
    expect(screen.queryByText('settings.skillDrafts.pluginImport')).toBeNull()
  })

  test('plugin import renders component outcomes and detected MCP servers', async () => {
    pluginFlag.enabled = true
    importAgentPlugin.mockResolvedValue({
      plugin: { name: 'mixed-plugin', version: '1.0.0', source: 'upload' },
      skills: [
        { path: 'skills/good', status: 'ready', draftId: 'good-012345abcdef' },
        { path: 'skills/bad', status: 'invalid', errors: ['SKILL.md is required'] },
        { path: 'skills/中文', status: 'unsupported', errors: ['name is unsupported'] }
      ],
      mcpServers: [{ name: 'calendar-mcp', status: 'detected_not_imported' }]
    })
    const { container } = renderUi()
    await screen.findByText('settings.skillDrafts.pluginImport')
    const input = container.querySelector('input[type="file"]')
    if (!(input instanceof HTMLInputElement)) throw new Error('plugin file input missing')
    const file = new File([new Uint8Array([1, 2, 3])], 'plugin.zip', { type: 'application/zip' })
    fireEvent.change(input, { target: { files: [file] } })

    await waitFor(() => expect(importAgentPlugin).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('skills/good: settings.skillDrafts.status.valid')).toBeTruthy()
    expect(screen.getByText('skills/bad: settings.skillDrafts.status.invalid')).toBeTruthy()
    // 后端的英文原文不直接显示：失败项按条说人话，不支持的项单独一句，原文进「复制详情」。
    expect(screen.getByText('settings.skillDrafts.validation.issue.skillMdEmpty')).toBeTruthy()
    expect(screen.queryByText(/SKILL\.md is required/)).toBeNull()
    expect(screen.getByText('skills/中文: settings.skillDrafts.status.unsupported')).toBeTruthy()
    expect(screen.getByText('settings.skillDrafts.pluginUnsupported')).toBeTruthy()
    expect(screen.queryByText(/name is unsupported/)).toBeNull()
    expect(screen.getAllByText('common.copyDetails')).toHaveLength(2)
    expect(screen.getByText('settings.skillDrafts.mcpDetected')).toBeTruthy()
  })

  test('校验结果按条说人话：总结 + 每条问题和位置，原始 JSON 收进技术详情', async () => {
    const invalid = {
      ...draft,
      status: 'invalid',
      validation: {
        valid: false,
        errors: [
          'SKILL.md is required and must be non-empty',
          'tests are missing negative case',
          'script scripts/run.py is missing script_notes.reads',
          'something brand new'
        ]
      }
    }
    listSkillDrafts.mockResolvedValue([invalid])
    getSkillDraft.mockResolvedValue(invalid)
    await openDraft()
    expect(screen.getByText('settings.skillDrafts.validation.needsFix')).toBeTruthy()
    expect(screen.getByText('settings.skillDrafts.validation.issue.skillMdEmpty')).toBeTruthy()
    expect(screen.getByText('settings.skillDrafts.validation.issue.testsNegative')).toBeTruthy()
    expect(screen.getByText('settings.skillDrafts.validation.issue.scriptNoteField')).toBeTruthy()
    expect(screen.getByText('scripts/run.py')).toBeTruthy()
    expect(screen.getByText('settings.skillDrafts.validation.issue.other')).toBeTruthy()
    const technical = screen.getByRole('button', {
      name: 'settings.skillDrafts.validation.technical'
    })
    expect(technical.getAttribute('aria-expanded')).toBe('false')
    expect(technical.parentElement!.textContent).toContain('something brand new')
    expect(screen.getByText('common.copyDetails')).toBeTruthy()
  })

  test('校验通过时总结说可以发布', async () => {
    await openDraft()
    expect(screen.getByText('settings.skillDrafts.validation.ready')).toBeTruthy()
  })

  test('草稿列表读取失败 → 不说暂无草稿；能重新加载', async () => {
    listSkillDrafts.mockRejectedValueOnce(new Error('offline'))
    renderUi()
    expect(await screen.findByText('settings.skillDrafts.loadError')).toBeTruthy()
    expect(screen.queryByText('settings.skillDrafts.empty')).toBeNull()
    fireEvent.click(screen.getByText('common.reload'))
    expect(await screen.findByText('weekly-helper')).toBeTruthy()
  })

  test('SKILL.md 读取出错 → 说没读出来并能重试；文件确实不存在才说缺失', async () => {
    readSkillDraftFile.mockRejectedValueOnce(new Error('offline'))
    getSkillDraft.mockRejectedValueOnce(new Error('offline'))
    renderUi()
    fireEvent.click(await screen.findByText('weekly-helper'))
    expect(await screen.findByText('settings.skillDrafts.skillMdLoadError')).toBeTruthy()
    expect(screen.getByText('settings.skillDrafts.detailLoadError')).toBeTruthy()
    expect(screen.queryByText('settings.skillDrafts.noSkillMd')).toBeNull()
    fireEvent.click(screen.getAllByText('common.reload')[0])
    expect(await screen.findByText('# Weekly helper')).toBeTruthy()
    expect(screen.queryByText('settings.skillDrafts.detailLoadError')).toBeNull()

    cleanup()
    readSkillDraftFile.mockRejectedValueOnce(
      Object.assign(new Error('nope'), { code: 'E_NOT_FOUND' })
    )
    renderUi()
    fireEvent.click(await screen.findByText('weekly-helper'))
    expect(await screen.findByText('settings.skillDrafts.noSkillMd')).toBeTruthy()
  })

  test('导入插件：可用项不标红；导入期间按钮忙碌、不能重复点', async () => {
    pluginFlag.enabled = true
    let finish: (value: unknown) => void = () => {}
    importAgentPlugin.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    const { container } = renderUi()
    const button = (await screen.findByText('settings.skillDrafts.pluginImport')).closest('button')!
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File([new Uint8Array([1])], 'plugin.zip', { type: 'application/zip' })
    fireEvent.change(input, { target: { files: [file] } })
    await waitFor(() => expect(button.disabled).toBe(true))
    finish({
      plugin: { name: 'p', source: 'upload' },
      skills: [{ path: 'skills/good', status: 'ready' }],
      mcpServers: []
    })
    const ok = await screen.findByText('skills/good: settings.skillDrafts.status.valid')
    expect(ok.className).not.toContain('text-fail')
    expect(button.disabled).toBe(false)
  })
})
