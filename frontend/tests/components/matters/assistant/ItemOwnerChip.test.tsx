// @vitest-environment happy-dom
//
// 行动项归属芯片（阶段 2 契约 5.3、10.3）：两种归属、点一下切换、已结束的不能交给助手、
// 派发没成功时单独提示、请求进行中不重复发。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import type { MatterItem } from '@shared/api/types/matter'
import i18n from '@shared/i18n'

const { setItemOwner, refreshMatter, toastFailure, motionState } = vi.hoisted(() => ({
  setItemOwner: vi.fn(),
  refreshMatter: vi.fn(),
  toastFailure: vi.fn(),
  motionState: { reduce: false }
}))

vi.mock('@shared/api/assistant', () => ({ setItemOwner }))
vi.mock('@shared/components/matters/matterMutation', () => ({ refreshMatter }))
vi.mock('@shared/lib/toastFailure', () => ({ toastFailure }))
vi.mock('@shared/hooks/useReducedMotion', () => ({ useReducedMotion: () => motionState.reduce }))

const { ItemOwnerChip } = await import('@shared/components/matters/assistant/ItemOwnerChip')

await i18n.changeLanguage('zh-CN')

function item(patch: Partial<MatterItem> = {}): MatterItem {
  return {
    id: 7,
    matter_id: 1,
    kind: 'action',
    title: '确认报价单',
    description: null,
    position: 0,
    status: 'open',
    priority: null,
    owner_kind: null,
    owner_id: null,
    waiting_on_stakeholder_id: null,
    due_at: null,
    completed_at: null,
    checklist: [],
    source_resource_id: null,
    source_locator: null,
    created_at: 0,
    updated_at: 0,
    deleted_at: null,
    ...patch
  }
}

function mount(it: MatterItem) {
  const qc = new QueryClient()
  return render(
    <QueryClientProvider client={qc}>
      <ItemOwnerChip matterId="MAT-0001" item={it} />
    </QueryClientProvider>
  )
}

const chip = () => screen.getByTestId('item-owner-chip') as HTMLButtonElement

beforeEach(() => {
  vi.clearAllMocks()
  motionState.reduce = false
  setItemOwner.mockResolvedValue({})
})
afterEach(cleanup)

describe('显示', () => {
  test.each([
    [null, '我的'],
    ['user', '我的'],
    ['system', '我的'],
    ['agent', '交给助手']
  ] as const)('owner_kind=%s 读作「%s」', (kind, text) => {
    mount(item({ owner_kind: kind }))
    expect(chip().textContent).toBe(text)
  })

  test.each([
    ['triage', '助手建议'],
    ['quick_add', '快速添加']
  ] as const)('found_by=%s 显示小标签「%s」', (found, text) => {
    mount(item({ found_by: found }))
    expect(screen.getByTestId('item-owner-found-by').textContent).toBe(text)
  })

  test('found_by 为空不显示标签', () => {
    mount(item({ found_by: null }))
    expect(screen.queryByTestId('item-owner-found-by')).toBeNull()
  })

  test('非行动项不显示芯片', () => {
    mount(item({ kind: 'todo' as MatterItem['kind'] }))
    expect(screen.queryByTestId('item-owner')).toBeNull()
  })
})

describe('切换', () => {
  test('「我的」点一下交给助手，成功后刷新事项', async () => {
    mount(item())
    fireEvent.click(chip())
    await waitFor(() => expect(refreshMatter).toHaveBeenCalledTimes(1))
    expect(setItemOwner).toHaveBeenCalledWith('MAT-0001', 7, 'agent')
    expect(refreshMatter.mock.calls[0]![1]).toBe('MAT-0001')
    expect(toastFailure).not.toHaveBeenCalled()
  })

  test('「交给助手」点一下改回我的', async () => {
    mount(item({ owner_kind: 'agent' }))
    fireEvent.click(chip())
    await waitFor(() => expect(setItemOwner).toHaveBeenCalledWith('MAT-0001', 7, 'me'))
  })

  test('请求失败用失败提示，不刷新事项', async () => {
    setItemOwner.mockRejectedValue(new Error('boom'))
    mount(item())
    fireEvent.click(chip())
    await waitFor(() => expect(toastFailure).toHaveBeenCalledTimes(1))
    expect(toastFailure.mock.calls[0]![0].title).toBe('没能改归属')
    expect(refreshMatter).not.toHaveBeenCalled()
  })

  test('派发没成功：归属已改所以照常刷新，另给一条提示', async () => {
    setItemOwner.mockResolvedValue({ dispatch_error_code: 'E_DISPATCH_FAILED' })
    mount(item())
    fireEvent.click(chip())
    await waitFor(() => expect(toastFailure).toHaveBeenCalledTimes(1))
    expect(toastFailure.mock.calls[0]![0].title).toBe(
      '已交给助手，但没能开始，可以在这一行重新派发'
    )
    expect(refreshMatter).toHaveBeenCalledTimes(1)
  })

  test('请求进行中按钮标为忙，再点不重复发', async () => {
    let resolve!: (v: unknown) => void
    setItemOwner.mockReturnValue(new Promise((r) => (resolve = r)))
    mount(item())
    fireEvent.click(chip())
    await waitFor(() => expect(chip().getAttribute('aria-busy')).toBe('true'))
    fireEvent.click(chip())
    expect(setItemOwner).toHaveBeenCalledTimes(1)
    await act(async () => resolve({}))
    await waitFor(() => expect(chip().getAttribute('aria-busy')).toBeNull())
  })
})

describe('已结束的行动项', () => {
  test.each(['done', 'canceled'] as const)(
    '%s 不能交给助手：标为禁用、不发请求',
    async (status) => {
      mount(item({ status }))
      expect(chip().getAttribute('aria-disabled')).toBe('true')
      fireEvent.click(chip())
      // 写入是在点击之后的下一拍才发出去的：等一拍再断言，否则点了也测不出来
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(setItemOwner).not.toHaveBeenCalled()
    }
  )

  test('悬停时说明原因', async () => {
    mount(item({ status: 'done' }))
    fireEvent.mouseEnter(chip().parentElement!)
    fireEvent.mouseEnter(chip())
    expect((await screen.findByRole('tooltip')).textContent).toBe('已结束的行动项不能交给助手')
  })

  test('已完成但归属是助手时仍可切回「我的」', async () => {
    mount(item({ status: 'done', owner_kind: 'agent' }))
    expect(chip().getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(chip())
    await waitFor(() => expect(setItemOwner).toHaveBeenCalledWith('MAT-0001', 7, 'me'))
  })
})

describe('动效', () => {
  test('减少动效时切换不带位移', () => {
    motionState.reduce = true
    const { rerender } = mount(item())
    const qc = new QueryClient()
    rerender(
      <QueryClientProvider client={qc}>
        <ItemOwnerChip matterId="MAT-0001" item={item({ owner_kind: 'agent' })} />
      </QueryClientProvider>
    )
    const spans = chip().querySelectorAll('span')
    expect(spans.length).toBeGreaterThan(0)
    for (const span of spans) {
      expect(span.getAttribute('style') ?? '').not.toMatch(/translate/)
    }
  })
})
