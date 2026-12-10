// @vitest-environment happy-dom
//
// G-15 —— 关联事项的渲染面。此前后端能写、前端零展示（能力落空点），所以这里盯的是
// 「写进去的东西真的看得见」：关系类型 / 对端标题 / PubId / 备注 / 点进对端。
//
// 🔴 关系是**有向**的，本事项可能在任一端 —— 卡上永远显示对端，且入向要用被动措辞
//（`depends_on` 出向是「依赖」，入向是「被依赖」），否则方向读反。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import i18n from '@shared/i18n'
import type { Matter, MatterRelation } from '@shared/api/types/matter'
import { qk } from '@shared/lib/queryKeys'
import { __resetToastStore, undoLatestToast, useToastStore } from '@shared/state/toast'
import { useMatterNavigation } from '@shared/components/matters/navigation'

const { listRelations, deleteRelation, list, applyUndo } = vi.hoisted(() => ({
  applyUndo: vi.fn(),
  listRelations: vi.fn(),
  deleteRelation: vi.fn(),
  list: vi.fn()
}))

vi.mock('@shared/components/matters/hooks', () => ({
  // `useMatterUndoToast` 经这条通道执行撤销。
  useMatterChatApi: () => ({ contextSnapshot: vi.fn(), applyUndo }),
  useMattersApi: () => ({ listRelations, deleteRelation, list })
}))

const { MatterRelationsSection } = await import('@shared/components/matters/MatterRelationsSection')

await i18n.changeLanguage('zh-CN')

const matter = { public_id: 'MAT-0001', version: 3, title: 'Ours' } as unknown as Matter

function relation(overrides: Partial<MatterRelation> = {}): MatterRelation {
  return {
    id: 7,
    source_matter_id: 1,
    target_matter_id: 2,
    relation_type: 'depends_on',
    confidence: null,
    provenance: { note: '等对方合规先过' },
    provenance_json: '{"note":"等对方合规先过"}',
    confirmed_at: null,
    deleted_at: null,
    created_at: 0,
    updated_at: 0,
    source_public_id: 'MAT-0001',
    source_title: 'Ours',
    target_public_id: 'MAT-0042',
    target_title: 'Vendor compliance',
    ...overrides
  }
}

function renderSection(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MatterRelationsSection matter={matter} onChanged={() => {}} />
    </QueryClientProvider>
  )
  return client
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetToastStore()
  list.mockResolvedValue({ items: [] })
  useMatterNavigation.setState({ targetPublicId: null })
})

afterEach(cleanup)

describe('MatterRelationsSection', () => {
  test('出向关系：类型 Pip + 对端标题 + PubId + provenance.note 备注', async () => {
    listRelations.mockResolvedValue([relation()])
    renderSection()
    await waitFor(() => expect(screen.getByText('Vendor compliance')).toBeTruthy())
    expect(screen.getByText('MAT-0042')).toBeTruthy()
    expect(screen.getByText('依赖')).toBeTruthy()
    expect(screen.getByText('等对方合规先过')).toBeTruthy()
  })

  test('入向关系显示对端 + 被动措辞（方向不读反）', async () => {
    listRelations.mockResolvedValue([
      relation({
        source_public_id: 'MAT-0042',
        source_title: 'Upstream deal',
        target_public_id: 'MAT-0001',
        target_title: 'Ours'
      })
    ])
    renderSection()
    await waitFor(() => expect(screen.getByText('Upstream deal')).toBeTruthy())
    expect(screen.getByText('被依赖')).toBeTruthy()
    expect(screen.queryByText('Ours')).toBeNull()
  })

  test('点对端卡片 → 打开那个事项', async () => {
    listRelations.mockResolvedValue([relation()])
    renderSection()
    await waitFor(() => expect(screen.getByText('Vendor compliance')).toBeTruthy())
    screen.getByText('Vendor compliance').closest('button')?.click()
    expect(useMatterNavigation.getState().targetPublicId).toBe('MAT-0042')
  })

  test('没有备注时不渲染空段；空列表走空态', async () => {
    listRelations.mockResolvedValue([relation({ provenance: {} })])
    renderSection()
    await waitFor(() => expect(screen.getByText('Vendor compliance')).toBeTruthy())
    expect(screen.queryByText('等对方合规先过')).toBeNull()

    cleanup()
    listRelations.mockResolvedValue([])
    renderSection()
    await waitFor(() => expect(screen.getByText('还没有关联事项')).toBeTruthy())
  })

  test('入向关系在本事项这一侧解除：带本事项的版本，撤销落在源事项上，两端都刷新', async () => {
    listRelations.mockResolvedValue([
      relation({
        source_public_id: 'MAT-0042',
        source_title: 'Upstream deal',
        target_public_id: 'MAT-0001',
        target_title: 'Ours'
      })
    ])
    const undo = {
      tool: 'matter_relation_mutate',
      label: '恢复',
      input: {
        public_id: 'MAT-0042',
        operation: 'restore',
        relation_id: 7,
        expected_version: 9,
        reverses_event_id: 5
      }
    }
    deleteRelation.mockResolvedValue({ matter: { public_id: 'MAT-0042', version: 9 }, undo })
    applyUndo.mockResolvedValue({})
    const client = renderSection()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    await screen.findByText('Upstream deal')
    fireEvent.click(screen.getByRole('button', { name: '解除关联' }))

    await waitFor(() => expect(undoLatestToast()).toBe(true))
    expect(deleteRelation).toHaveBeenCalledWith('MAT-0001', 7, {
      expectedVersion: 3,
      reason: 'user_removed_matter_relation'
    })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.matters.detail('MAT-0042') })
    await waitFor(() => expect(applyUndo).toHaveBeenCalledWith(undo, { reason: '撤销' }))
  })

  test('解除失败：说原因，不露后端原文', async () => {
    listRelations.mockResolvedValue([relation()])
    deleteRelation.mockRejectedValue(
      Object.assign(new Error('relation 7 not found'), { code: 'E_CHILD_NOT_FOUND' })
    )
    renderSection()
    await screen.findByText('Vendor compliance')
    fireEvent.click(screen.getByRole('button', { name: '解除关联' }))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(useToastStore.getState().items[0]!.detail).toBe('要修改的内容已经不存在，可能刚被删除。')
  })

  test('候选区分加载中、加载失败、没有匹配和没有候选', async () => {
    listRelations.mockResolvedValue([])
    let resolveList: (value: { items: Matter[] }) => void = () => {}
    list.mockImplementation(() => new Promise((resolve) => (resolveList = resolve)))
    renderSection()
    await screen.findByText('还没有关联事项')
    fireEvent.click(screen.getByRole('button', { name: i18n.t('matters.relations.add') }))
    expect(await screen.findByText(i18n.t('common.loading'))).toBeTruthy()
    expect(screen.queryByText('没有可关联的事项')).toBeNull()
    resolveList({ items: [] })
    expect(await screen.findByText('没有可关联的事项')).toBeTruthy()

    const search = screen.getByPlaceholderText(i18n.t('matters.relations.searchPlaceholder'))
    list.mockResolvedValue({ items: [] })
    fireEvent.change(search, { target: { value: '报价' } })
    expect(await screen.findByText('没有匹配「报价」的事项')).toBeTruthy()

    list.mockRejectedValue(new Error('boom'))
    fireEvent.change(search, { target: { value: '合同' } })
    expect(await screen.findByText('可关联的事项没能加载')).toBeTruthy()
  })

  test('关系列表读取失败不当成「还没有关联事项」', async () => {
    listRelations.mockRejectedValue(new Error('boom'))
    renderSection()
    expect(await screen.findByText('关联事项没能加载')).toBeTruthy()
    expect(screen.queryByText('还没有关联事项')).toBeNull()
  })
})
