// @vitest-environment happy-dom
// 设置 → 事项：标签读取失败时能重新加载。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const listTags = vi.hoisted(() => vi.fn())
vi.mock('@shared/components/matters/hooks', () => ({
  useMattersApi: () => ({ listTags }),
  useMatterFlags: () => ({ mattersEnabled: true, matterAgentEnabled: true }),
  // 「放手程度」一节的设置读取在下面永远挂起，用不到 Agent 列表
  useMatterAgentProfiles: () => ({})
}))
vi.mock('@shared/components/matters/MatterTagManagerModal', () => ({
  MatterTagManagerModal: () => null
}))
vi.mock('@shared/components/matters/MatterGlobalAgentModal', () => ({
  MatterGlobalAgentModal: () => null
}))
// 「例行任务」一节的行为在 RoutinesSection.test.tsx 里测，这里只看它挂上了
vi.mock('@shared/components/settings/routines/RoutinesSection', () => ({
  RoutinesSection: () => <span data-testid="routines-section" />
}))
// 「放手程度」「助手主动」两节不是本文件要测的：读取永远挂起，免得它的失败态也出现「重新加载」按钮
vi.mock('@shared/api/assistant', () => ({
  getProactiveSettings: () => new Promise(() => {}),
  getProactiveStatus: () => new Promise(() => {}),
  getProactiveMetrics: () => new Promise(() => {}),
  updateProactiveSettings: () => new Promise(() => {})
}))

import i18n from '@shared/i18n'
import { SettingsPageContent } from '@shared/components/settings/SettingsPageContent'
import { SETTINGS_PAGES } from '@shared/lib/settingsPages'
import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'

await i18n.changeLanguage('zh-CN')

afterEach(() => {
  cleanup()
  listTags.mockReset()
})

describe('事项标签', () => {
  test('读取失败时说明原因并能重新加载', async () => {
    listTags.mockRejectedValueOnce(new Error('boom')).mockResolvedValue({
      items: [{ id: 1, name: 'A', usage_count: 2 }]
    })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <SettingsPageContent page="matters/shared" />
      </QueryClientProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: '重新加载' }))
    await waitFor(() => expect(listTags).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('button', { name: '重新加载' })).toBeNull())
  })
})

describe('事项的子页', () => {
  test('放手程度在最前，点「事项」先看到它', () => {
    expect(SETTINGS_PAGES.matters[0]).toBe('autonomy')
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SettingsPageContent page="matters/autonomy" />
      </QueryClientProvider>
    )
    expect(document.getElementById(SETTINGS_ANCHORS.mattersAutonomy)).toBeTruthy()
  })

  test('例行任务紧跟在「助手主动」之后', () => {
    expect(SETTINGS_PAGES.matters.slice(1, 3)).toEqual(['proactive', 'routines'])
    render(<SettingsPageContent page="matters/routines" />)
    expect(screen.getByTestId('routines-section')).toBeTruthy()
  })
})
