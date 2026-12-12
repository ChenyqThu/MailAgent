// @vitest-environment happy-dom
//
// 画像卡建议值：忽略先从卡上消失，成功后 8 秒内可撤销，撤销调 reopen 把它放回来；失败回滚。

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const api = vi.hoisted(() => ({
  get: vi.fn(),
  ignoreProfileSuggestion: vi.fn(),
  reopenProfileSuggestion: vi.fn()
}))

vi.mock('@shared/api/contacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/api/contacts')>()),
  createContactsApi: () => api
}))

import i18n from '@shared/i18n'
import type { ContactDetailDto } from '@shared/api/types/contact'
import { useIgnoreProfileSuggestion } from '@shared/components/contacts/hooks'
import { qk } from '@shared/lib/queryKeys'
import { useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

function detail(fields: string[]): ContactDetailDto {
  return {
    id: 7,
    profile: { suggestions: fields.map((field) => ({ field, value: `${field}-value` })) }
  } as unknown as ContactDetailDto
}

function setup(): { client: QueryClient; ignore: (field: 'department') => void } {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } }
  })
  client.setQueryData(qk.contacts.detail(7), detail(['department', 'phone']))
  const { result } = renderHook(
    () =>
      useIgnoreProfileSuggestion(7, {
        errorTitle: '保存失败',
        ignoredTitle: (field) => `已忽略 ${field}`
      }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      )
    }
  )
  return { client, ignore: (field) => result.current.mutate(field) }
}

const fieldsIn = (client: QueryClient): string[] =>
  client
    .getQueryData<ContactDetailDto>(qk.contacts.detail(7))!
    .profile.suggestions.map((item) => item.field)

beforeEach(() => {
  vi.clearAllMocks()
  useToastStore.setState({ items: [] })
})
afterEach(cleanup)

test('忽略：先从卡上去掉，成功后撤销调 reopen 并放回', async () => {
  api.ignoreProfileSuggestion.mockResolvedValue(detail(['phone']))
  api.reopenProfileSuggestion.mockResolvedValue(detail(['department', 'phone']))
  api.get.mockResolvedValue(detail(['department', 'phone']))
  const { client, ignore } = setup()

  act(() => ignore('department'))
  await waitFor(() => expect(fieldsIn(client)).toEqual(['phone']))
  const toast = await waitFor(() => {
    const found = useToastStore.getState().items.find((item) => item.title === '已忽略 department')
    expect(found?.action?.kind).toBe('undo')
    return found!
  })

  act(() => useToastStore.getState().runAction(toast.id))
  await waitFor(() => expect(api.reopenProfileSuggestion).toHaveBeenCalledWith(7, 'department'))
  await waitFor(() => expect(fieldsIn(client)).toEqual(['department', 'phone']))
})

test('忽略失败：这一行回到卡上，并提示失败', async () => {
  api.ignoreProfileSuggestion.mockRejectedValue(new Error('down'))
  api.get.mockResolvedValue(detail(['department', 'phone']))
  const { client, ignore } = setup()

  act(() => ignore('department'))
  await waitFor(() =>
    expect(useToastStore.getState().items.some((item) => item.title === '保存失败')).toBe(true)
  )
  expect(fieldsIn(client)).toEqual(['department', 'phone'])
  expect(api.reopenProfileSuggestion).not.toHaveBeenCalled()
})
