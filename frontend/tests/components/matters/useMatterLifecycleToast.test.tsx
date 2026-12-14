// @vitest-environment happy-dom
//
// 归档 / 移入废纸篓成功后，带撤销的提示立刻推出，不等整份清单重拉完（matters_list-n02）。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { api, refresh } = vi.hoisted(() => ({
  api: { archive: vi.fn(), trash: vi.fn(), reopen: vi.fn(), restore: vi.fn(), patch: vi.fn() },
  refresh: vi.fn()
}))

vi.mock('@shared/components/matters/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/components/matters/hooks')>()),
  useMattersApi: () => api
}))
vi.mock('@shared/components/matters/matterMutation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/components/matters/matterMutation')>()),
  queueMatterWrite: (_qc: unknown, _id: string, version: number, write: (v: number) => unknown) =>
    write(version),
  refreshMatter: refresh
}))

import i18n from '@shared/i18n'
import {
  useMatterLifecycle,
  useMatterStatusWrite
} from '@shared/components/matters/useMatterLifecycle'
import type { Matter } from '@shared/api/types/matter'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  __resetToastStore()
})

describe('useMatterLifecycle', () => {
  test.each(['archive', 'trash'] as const)(
    '%s 成功：清单还在重拉时撤销提示已经推出',
    async (op) => {
      // 清单重拉一直没完成。
      refresh.mockImplementation(() => new Promise(() => {}))
      api[op].mockResolvedValue({ matter: { public_id: 'MAT-0001' }, undo: { kind: 'x' } })
      const pushUndoToast = vi.fn()
      const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
      const { result } = renderHook(() => useMatterLifecycle({ pushUndoToast }), {
        wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      })
      act(() => result.current.run({ public_id: 'MAT-0001', version: 3, title: '事项1' }, op))
      await waitFor(() => expect(pushUndoToast).toHaveBeenCalledTimes(1))
      expect(pushUndoToast.mock.calls[0]![2]).toBe('MAT-0001')
      expect(refresh).toHaveBeenCalledWith(qc, 'MAT-0001')
    }
  )
})

describe('useMatterStatusWrite', () => {
  test('改状态失败：提示写明是哪件事项、要改成什么', async () => {
    api.patch.mockRejectedValue(new Error('boom'))
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    const { result } = renderHook(() => useMatterStatusWrite(), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    })
    act(() =>
      result.current({ public_id: 'MAT-0001', version: 3, title: '官网改版' } as Matter, 'waiting')
    )
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(useToastStore.getState().items[0]!.title).toBe('没能把「官网改版」改为「等待中」')
  })
})
