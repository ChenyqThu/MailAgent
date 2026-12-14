// @vitest-environment happy-dom
//
// 手动同步的提示：接口返回成功时，某个日历仍可能没同步成功（原因在那一项的 error 里），
// 这时不能说「日历已同步」。

import { afterEach, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'

const { syncTrigger } = vi.hoisted(() => ({ syncTrigger: vi.fn() }))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ calendar: { syncTrigger } })
}))

import i18n from '../../src/shared/i18n'
import { useCalendarSyncTrigger } from '../../src/shared/components/calendar/hooks/useCalendarEvents'
import { __resetToastStore, useToastStore, type Toast } from '../../src/shared/state/toast'

async function sync(response: unknown): Promise<Toast> {
  await i18n.changeLanguage('zh-CN')
  syncTrigger.mockResolvedValue(response)
  const qc = new QueryClient()
  const { result } = renderHook(() => useCalendarSyncTrigger(), {
    wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  })
  act(() => result.current.trigger())
  await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
  return useToastStore.getState().items[0]
}

afterEach(() => {
  __resetToastStore()
  vi.restoreAllMocks()
})

test('全部同步成功 → 「日历已同步」', async () => {
  const toast = await sync({ results: [{ calendar_name: '日历', upserted: 2 }] })
  expect(toast.title).toBe('日历已同步')
})

test('有一个日历没成功 → 说没有成功和原因，不露原始报错', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const toast = await sync({
    results: [
      { calendar_name: '日历', upserted: 2 },
      { calendar_name: '团队', error: 'Connection refused 127.0.0.1:1080' }
    ]
  })
  expect(toast.variant).toBe('error')
  expect(toast.title).toBe('日历同步没有成功：连不上 Exchange 日历')
})

test('登录失效 → 不给「重试」，主动作是「去重新登录」', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const toast = await sync({
    results: [{ calendar_name: '日历', error: 'CalDAV 401 Unauthorized' }]
  })
  expect(toast.title).toBe(
    '日历同步没有成功：邮箱登录已失效，请到「设置 → 账户与同步」重新登录'
  )
  expect(toast.action?.label).toBe('去重新登录')
  expect(toast.secondaryAction?.label).not.toBe('重试')
})

test('请求本身因登录失效被拒 → 同样不给「重试」', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await i18n.changeLanguage('zh-CN')
  syncTrigger.mockRejectedValue(
    Object.assign(new Error('CalDAV PROPFIND 401 Unauthorized'), { code: 'E_CALDAV' })
  )
  const qc = new QueryClient()
  const { result } = renderHook(() => useCalendarSyncTrigger(), {
    wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  })
  act(() => result.current.trigger())
  await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
  expect(useToastStore.getState().items[0].action?.label).toBe('去重新登录')
})
