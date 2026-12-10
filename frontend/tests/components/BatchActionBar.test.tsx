// @vitest-environment happy-dom
//
// 批量操作：点下去列表就变、选择随即清空，失败把选择还回去；提示能撤销，中英文都走文案表。
// 选择只留看得见的邮件。键盘路径：X、⇧J / ⇧K、⇧ 点击、Esc。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { flag, batchResync } = vi.hoisted(() => ({ flag: vi.fn(), batchResync: vi.fn() }))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ email: { flag, batchResync } })
}))
vi.mock('@shared/state/resyncJob', () => ({ watchResyncJob: vi.fn() }))

import i18n from '@shared/i18n'
import { BatchActionBar } from '@shared/components/email/BatchActionBar'
import { useBatchSelectionShortcuts } from '@shared/hooks/useBatchSelectionShortcuts'
import { useEmailKeyboardNav } from '@shared/hooks/useEmailKeyboardNav'
import { useActiveEmail } from '@shared/state/active-email'
import { useBatch } from '@shared/state/batch'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const LIST = ['emails', 'inbox', '', 100]
let client: QueryClient
let shiftClick: (id: number) => void = () => {}

function Harness({ ids, filterKey = 'inbox' }: { ids: number[]; filterKey?: string }) {
  const activeId = useActiveEmail((s) => s.activeInternalId)
  useEmailKeyboardNav(ids)
  shiftClick = useBatchSelectionShortcuts(ids, activeId)
  return <BatchActionBar visibleIds={ids} filterKey={filterKey} selectedAllFlagged={false} />
}
const ui = (props: React.ComponentProps<typeof Harness>): React.ReactElement => (
  <QueryClientProvider client={client}>
    <Harness {...props} />
  </QueryClientProvider>
)

const selected = (): number[] => [...useBatch.getState().selectedIds].sort((a, b) => b - a)
const readIds = (): number[] =>
  (client.getQueryData<Array<{ internal_id: number; is_read: boolean }>>(LIST) ?? [])
    .filter((r) => r.is_read)
    .map((r) => r.internal_id)
const button = (name: string | RegExp): HTMLButtonElement => screen.getByRole('button', { name })
async function click(name: string | RegExp): Promise<void> {
  await act(async () => {
    fireEvent.click(button(name))
  })
}
function press(key: string, shiftKey = false, target: Element = document.body): void {
  act(() => {
    fireEvent.keyDown(target, { key, shiftKey })
  })
}

beforeEach(() => {
  __resetToastStore()
  flag.mockReset()
  flag.mockImplementation(async (id: number | null, opts: { ids?: number[] }) => ({
    updated_ids: id === null ? opts.ids : [id]
  }))
  batchResync.mockReset()
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(
    LIST,
    [4, 3, 2, 1].map((id) => ({
      internal_id: id,
      is_read: false,
      is_flagged: false,
      processing_status: null
    }))
  )
  useActiveEmail.setState({ activeInternalId: 4, orderedIds: [4, 3, 2, 1], navTargetId: null })
})
afterEach(() => {
  act(() => useBatch.getState().exit())
  cleanup()
})

describe('批量写入', () => {
  test('请求返回前列表已变、选择已清空、按钮禁用并标 aria-busy；成功提示能撤销', async () => {
    let finish!: (v: unknown) => void
    flag.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    render(ui({ ids: [4, 3, 2, 1] }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([4, 3]))
    await click('标为已读')
    expect(readIds()).toEqual([4, 3])
    expect(selected()).toEqual([])
    expect([button('标记完成').disabled, button('标记完成').getAttribute('aria-busy')]).toEqual([
      true,
      'true'
    ])

    await act(async () => finish({ updated_ids: [4, 3] }))
    expect(button('标记完成').disabled).toBe(false)
    const [toast] = useToastStore.getState().items
    expect([toast.title, toast.action?.kind]).toEqual(['标为已读：已处理 2 封', 'undo'])
    await act(async () => useToastStore.getState().runAction(toast.id))
    expect(readIds()).toEqual([])
    expect(flag).toHaveBeenLastCalledWith(null, { ids: [3, 4], isRead: false })
  })

  test('失败：列表回滚，选择还回来，方便再试', async () => {
    flag.mockRejectedValueOnce(new Error('x'))
    render(ui({ ids: [4, 3, 2, 1] }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([4, 3]))
    await click('标记完成')
    expect(readIds()).toEqual([])
    expect(selected()).toEqual([4, 3])
    expect(useToastStore.getState().items[0].title).toBe('没能更新邮件状态，已恢复原样')
  })

  test('没有与「标记完成」重复的「归档」；全选写明只含已加载的', async () => {
    render(ui({ ids: [4, 3, 2, 1] }))
    act(() => useBatch.getState().enter())
    expect(screen.queryByRole('button', { name: '归档' })).toBeNull()
    await click('选择已加载的 4 封')
    expect(selected()).toEqual([4, 3, 2, 1])
  })

  test('重传没排上队：不清选择，提示里没有错误码', async () => {
    batchResync.mockRejectedValue(Object.assign(new Error('boom'), { code: 'E_NETWORK' }))
    render(ui({ ids: [4, 3] }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([4]))
    await click('重传 Notion')
    expect(selected()).toEqual([4])
    const [toast] = useToastStore.getState().items
    expect(toast.title).toBe('重传失败')
    expect(toast.detail).not.toContain('E_NETWORK')
  })
})

describe('选择只留看得见的邮件', () => {
  test('邮件离开列表就从选择里去掉；改筛选整批清空', () => {
    const { rerender } = render(ui({ ids: [4, 3, 2, 1] }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([4, 3, 2]))
    rerender(ui({ ids: [4, 2, 1] }))
    expect(selected()).toEqual([4, 2])
    rerender(ui({ ids: [4, 2, 1], filterKey: 'inbox|unread' }))
    expect(selected()).toEqual([])
    expect(useBatch.getState().mode).toBe('on')
  })
})

describe('键盘', () => {
  test('X 进入批量模式并勾选当前这封，再按取消', () => {
    render(ui({ ids: [4, 3, 2, 1] }))
    press('x')
    expect([useBatch.getState().mode, selected()]).toEqual(['on', [4]])
    press('x')
    expect(selected()).toEqual([])
  })

  test('⇧J 往下延伸、⇧K 往回缩，高亮跟着走；J 移开后 ⇧J 从新位置另起一段', () => {
    render(ui({ ids: [4, 3, 2, 1] }))
    press('J', true)
    press('J', true)
    expect([selected(), useActiveEmail.getState().activeInternalId]).toEqual([[4, 3, 2], 2])
    press('K', true)
    expect([selected(), useActiveEmail.getState().activeInternalId]).toEqual([[4, 3], 3])
    press('j')
    press('J', true)
    expect(selected()).toEqual([4, 3, 2, 1])
  })

  test('⇧ 点击：没有起点时从当前这封选起', () => {
    render(ui({ ids: [4, 3, 2, 1] }))
    act(() => shiftClick(2))
    expect([useBatch.getState().mode, selected()]).toEqual(['on', [4, 3, 2]])
    act(() => shiftClick(3))
    expect(selected()).toEqual([4, 3])
  })

  test('Esc 退出批量模式，但先让给开着的菜单；输入框里也不退出', () => {
    render(ui({ ids: [4, 3] }))
    press('x')
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    document.body.append(menu)
    press('Escape')
    expect(useBatch.getState().mode).toBe('on')
    // 侧栏速览靠悬停打开，焦点不在里面，也自己响应 Esc。
    menu.setAttribute('role', 'dialog')
    menu.setAttribute('data-nav-peek', 'mail')
    press('Escape')
    expect(useBatch.getState().mode).toBe('on')
    // 停靠着的助手对话不算：它常开着，Esc 仍退出批量模式。
    menu.removeAttribute('data-nav-peek')
    press('Escape')
    expect(useBatch.getState().mode).toBe('off')
    press('x')
    menu.remove()
    const input = document.createElement('input')
    document.body.append(input)
    press('Escape', false, input)
    press('x', false, input)
    input.remove()
    expect([useBatch.getState().mode, selected()]).toEqual(['on', [4]])
    press('Escape')
    expect([useBatch.getState().mode, selected()]).toEqual(['off', []])
  })
})
