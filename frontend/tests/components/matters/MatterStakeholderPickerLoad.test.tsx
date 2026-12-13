// @vitest-environment happy-dom
//
// 干系人选择器读联系人失败时，不能显示成「没有联系人」：用户会以为通讯录是空的。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import i18n from '@shared/i18n'
import type { Matter } from '@shared/api/types/matter'

const { contactsApi } = vi.hoisted(() => ({ contactsApi: { list: vi.fn() } }))

vi.mock('@shared/api/contacts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createContactsApi: () => contactsApi
}))
vi.mock('@shared/components/matters/hooks', () => ({ useMattersApi: () => ({}) }))

const { MatterStakeholderPicker } =
  await import('@shared/components/matters/MatterStakeholderPicker')

await i18n.changeLanguage('zh-CN')

const matter = { public_id: 'MAT-0001', version: 3, title: 'Ours' } as unknown as Matter

function renderPicker(): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MatterStakeholderPicker
        matter={matter}
        stakeholders={[]}
        editing={null}
        open
        onOpenChange={vi.fn()}
        onChanged={vi.fn()}
      />
    </QueryClientProvider>
  )
}

beforeEach(() => vi.clearAllMocks())
afterEach(cleanup)

describe('MatterStakeholderPicker 读取态', () => {
  test('联系人读失败：说没加载出来并给重新加载，不说「没有联系人」', async () => {
    contactsApi.list.mockRejectedValue(new Error('boom'))
    renderPicker()
    await screen.findByText(i18n.t('contacts.empty.loadFailed'))
    expect(screen.queryByText(i18n.t('contacts.picker.empty'))).toBeNull()

    contactsApi.list.mockResolvedValue({ items: [], next_cursor: null, total: 0 })
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.reload') }))
    await waitFor(() => expect(contactsApi.list).toHaveBeenCalledTimes(2))
    await screen.findByText(i18n.t('contacts.picker.empty'))
  })
})
