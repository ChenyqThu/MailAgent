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
import { MattersTab } from '@shared/components/settings/tabs/MattersTab'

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
        <MattersTab />
      </QueryClientProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: '重新加载' }))
    await waitFor(() => expect(listTags).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('button', { name: '重新加载' })).toBeNull())
  })
})

describe('放手程度', () => {
  test('排在事项页的最上面', () => {
    listTags.mockResolvedValue({ items: [] })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <MattersTab />
      </QueryClientProvider>
    )
    const autonomy = screen.getByText('放手程度')
    const workspace = screen.getByText(i18n.t('settings.matters.section'))
    expect(
      autonomy.compareDocumentPosition(workspace) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })
})

describe('例行任务', () => {
  test('挂在「助手主动」一节之后', () => {
    listTags.mockResolvedValue({ items: [] })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <MattersTab />
      </QueryClientProvider>
    )
    const proactive = screen.getByText('助手主动')
    const routines = screen.getByTestId('routines-section')
    expect(
      proactive.compareDocumentPosition(routines) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })
})
