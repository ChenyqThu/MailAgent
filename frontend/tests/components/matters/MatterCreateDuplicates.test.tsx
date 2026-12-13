// @vitest-environment happy-dom
//
// 新建事项时的「可能重复」提示：原因按类别出界面语言的文案，不直接显示后端的中文句子。

import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { duplicateCandidates } = vi.hoisted(() => ({ duplicateCandidates: vi.fn() }))
vi.mock('@shared/components/matters/hooks', () => ({
  useMattersApi: () => ({ duplicateCandidates })
}))

import i18n from '@shared/i18n'
import { MatterCreateDialog } from '@shared/components/matters/MatterCreateDialog'

afterEach(cleanup)

test.each([
  ['zh-CN', '关联资料重叠', '合同.pdf、报价单.xlsx', '后端说的话'],
  ['en-US', 'Shares linked resources', '合同.pdf, 报价单.xlsx', 'backend words']
])('%s：认得的类别用前端文案，认不得的用后端给的说法', async (lang, known, evidence, unknown) => {
  await i18n.changeLanguage(lang)
  duplicateCandidates.mockResolvedValue([
    {
      matter: { public_id: 'MAT-0009', title: '续签合同', status: 'active' },
      confidence: 0.8,
      reasons: [
        {
          kind: 'resource_overlap',
          label: '资料重叠',
          weight: 1,
          evidence: ['合同.pdf', '报价单.xlsx']
        },
        { kind: 'brand_new_kind', label: unknown, weight: 1, evidence: [] }
      ]
    }
  ])
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MatterCreateDialog
        open
        defaults={{ title: '续签合同' }}
        onClose={vi.fn()}
        onCreate={vi.fn()}
      />
    </QueryClientProvider>
  )
  expect(await screen.findByText(known)).toBeTruthy()
  expect(screen.getByText(`· ${evidence}`)).toBeTruthy()
  expect(screen.getByText(unknown)).toBeTruthy()
  expect(screen.queryByText('资料重叠')).toBeNull()
})
