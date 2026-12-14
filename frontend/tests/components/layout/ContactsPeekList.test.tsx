// @vitest-environment happy-dom
//
// 侧栏速览：联系人没读出来和真的没有联系人是两句话。

import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const list = vi.hoisted(() => vi.fn())
vi.mock('@shared/api/contacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/api/contacts')>()),
  createContactsApi: () => ({ list })
}))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn()
}))

import i18n from '@shared/i18n'
import ContactsPeekList from '@shared/components/layout/peek/ContactsPeekList'

await i18n.changeLanguage('zh-CN')
afterEach(cleanup)

test('读取失败给重新加载；重新加载后没有人才说「还没有联系人」', async () => {
  list.mockRejectedValueOnce(new Error('x'))
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ContactsPeekList onNavigate={vi.fn()} />
    </QueryClientProvider>
  )
  await screen.findByText('联系人没加载出来')
  expect(screen.queryByText('还没有联系人')).toBeNull()

  list.mockResolvedValue({ items: [], total: 0, next_cursor: null })
  fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
  await screen.findByText('还没有联系人')
})
