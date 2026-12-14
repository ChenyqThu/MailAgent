// @vitest-environment happy-dom
//
// 合并对话框：共同事项核对完才能确认；合并后 8 秒内可撤销，撤销被拒时说清原因。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const api = vi.hoisted(() => ({
  get: vi.fn(),
  list: vi.fn(),
  listMatters: vi.fn(),
  merge: vi.fn(),
  undoMerge: vi.fn(),
  setEmailFormer: vi.fn(),
  adoptSuggestion: vi.fn(),
  reopenSuggestion: vi.fn()
}))

vi.mock('@shared/api/contacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/api/contacts')>()),
  createContactsApi: () => api
}))

import i18n from '@shared/i18n'
import type { ContactDetailDto } from '@shared/api/types/contact'
import { MergeContactsDialog } from '@shared/components/contacts/MergeContactsDialog'
import { qk } from '@shared/lib/queryKeys'
import { useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

function person(id: number, name: string, mailCount: number): ContactDetailDto {
  return {
    id,
    display_name: name,
    kind: 'person',
    organization: null,
    department: null,
    role_title: null,
    mail_count: mailCount,
    sent_to_count: 0,
    first_seen_at: 1,
    last_seen_at: mailCount,
    name_variants: [],
    emails: [
      {
        address: `${id}@x.com`,
        is_primary: true,
        former_at: null,
        mail_count: mailCount,
        first_seen_at: 1,
        last_seen_at: mailCount
      }
    ]
  } as unknown as ContactDetailDto
}

const shared = { matter_id: 1, public_id: 'MAT-1', title: '年度合同', role: null, status: 'active' }
const onMerged = vi.fn()

function mount(
  seed?: (client: QueryClient) => void,
  suggestionId: number | null = null
): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  seed?.(client)
  // 工作台里它常驻挂载，点合并才打开。
  const ui = (open: boolean): React.ReactElement => (
    <QueryClientProvider client={client}>
      <MergeContactsDialog
        open={open}
        onOpenChange={vi.fn()}
        sourceId={null}
        pairIds={[1, 2]}
        suggestionId={suggestionId}
        onMerged={onMerged}
      />
    </QueryClientProvider>
  )
  render(ui(false)).rerender(ui(true))
  return client
}
const confirmButton = async (): Promise<HTMLButtonElement> =>
  (await screen.findByRole('button', { name: '合并到「张伟」' })) as HTMLButtonElement

beforeEach(() => {
  vi.clearAllMocks()
  useToastStore.setState({ items: [] })
  api.get.mockImplementation(async (id: number) =>
    id === 1 ? person(1, '张伟', 90) : person(2, '张大伟', 10)
  )
  api.listMatters.mockResolvedValue({ items: [shared], total: 1 })
  api.merge.mockResolvedValue({
    ...person(1, '张伟', 100),
    emails: [...person(1, '', 1).emails, ...person(2, '', 1).emails],
    merge_id: 42
  })
  api.undoMerge.mockResolvedValue({ merge_id: 42, already_undone: false })
})
afterEach(cleanup)

describe('确认之前', () => {
  test('共同事项还在读时不能确认', async () => {
    api.listMatters.mockReturnValue(new Promise(() => {}))
    mount()
    expect((await confirmButton()).disabled).toBe(true)
    expect(screen.getByText('正在核对两人共同参与的事项…')).toBeTruthy()
  })

  test('共同事项读取失败时不能跳过，重试成功后才能确认，并显示重复提示', async () => {
    api.listMatters.mockRejectedValue(new Error('x'))
    mount()
    await screen.findByText(/共同参与的事项没读出来/)
    expect((await confirmButton()).disabled).toBe(true)

    api.listMatters.mockResolvedValue({ items: [shared], total: 1 })
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    await waitFor(async () => expect((await confirmButton()).disabled).toBe(false))
    expect(screen.getByText(/TA 会在这个事项里出现两次/)).toBeTruthy()
  })

  test('手里只有旧的事项、重新读取失败：同样不能确认', async () => {
    api.listMatters.mockRejectedValue(new Error('x'))
    mount((client) => {
      for (const id of [1, 2]) {
        client.setQueryData(qk.contacts.matters(id), { items: [], total: 0 }, { updatedAt: 1 })
      }
    })
    await screen.findByText(/共同参与的事项没读出来/)
    expect((await confirmButton()).disabled).toBe(true)
    expect(screen.getByRole('button', { name: '重新加载' })).toBeTruthy()
  })

  test('另一位的档案没读出来：说明原因，可以重试或换人', async () => {
    api.get.mockImplementation(async (id: number) => {
      if (id === 2) throw new Error('x')
      return person(1, '张伟', 90)
    })
    api.list.mockResolvedValue({ items: [], total: 0, next_cursor: null })
    mount()
    await screen.findByText('这份档案没打开')
    fireEvent.click(await screen.findByRole('button', { name: '换一位联系人' }))
    expect(screen.getByPlaceholderText('搜索姓名 / 名字变体 / 邮箱')).toBeTruthy()
  })
})

describe('合并之后', () => {
  async function merge(suggestionId: number | null = null): Promise<QueryClient> {
    const client = mount(undefined, suggestionId)
    await waitFor(async () => expect((await confirmButton()).disabled).toBe(false))
    fireEvent.click(await confirmButton())
    await waitFor(() => expect(onMerged).toHaveBeenCalledWith(1))
    return client
  }
  const toast = () => useToastStore.getState().items[0]!

  test('撤销按 merge_id 拆回，并重拉联系人和受影响的事项', async () => {
    const client = await merge()
    expect(toast().title).toBe('已合并 · 保留方现在有 2 个邮箱')
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    toast().action!.onClick()
    await waitFor(() => expect(api.undoMerge).toHaveBeenCalledWith(42))
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.contacts.all() }))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.matters.detail('MAT-1') })
  })

  test('从合并建议进来：合并完成才标已采纳，撤销合并时建议放回队列', async () => {
    api.adoptSuggestion.mockResolvedValue({ id: 7, status: 'adopted', decided_at: 1 })
    api.reopenSuggestion.mockResolvedValue({ id: 7, status: 'pending' })
    mount(undefined, 7)
    await waitFor(async () => expect((await confirmButton()).disabled).toBe(false))
    // 预览打开了、还没确认：建议不动（在这里取消，它就原样留在队列里）。
    expect(api.adoptSuggestion).not.toHaveBeenCalled()
    fireEvent.click(await confirmButton())
    await waitFor(() => expect(onMerged).toHaveBeenCalledWith(1))
    expect(api.adoptSuggestion).toHaveBeenCalledWith(7)

    toast().action!.onClick()
    await waitFor(() => expect(api.reopenSuggestion).toHaveBeenCalledWith(7))
    expect(api.undoMerge.mock.invocationCallOrder[0]!).toBeLessThan(
      api.reopenSuggestion.mock.invocationCallOrder[0]!
    )
  })

  test('合并成了、曾用邮箱没改回在用：说清是哪一步，给「重试」再改一次', async () => {
    api.get.mockImplementation(async (id: number) => {
      if (id === 1) return person(1, '张伟', 90)
      const other = person(2, '张大伟', 10)
      return { ...other, emails: [{ ...other.emails[0], former_at: 5 }] }
    })
    api.setEmailFormer.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce({})
    mount()
    await waitFor(async () => expect((await confirmButton()).disabled).toBe(false))
    const former = screen.getByRole('checkbox')
    fireEvent.click(former)
    fireEvent.click(await confirmButton())
    await waitFor(() => expect(onMerged).toHaveBeenCalledWith(1))
    const failure = useToastStore
      .getState()
      .items.find((item) => item.title === '已合并，但这几个邮箱没能改回在用：2@x.com')
    expect(failure).toBeTruthy()
    expect(failure!.action!.label).toBe('重试')
    failure!.action!.onClick()
    await waitFor(() => expect(api.setEmailFormer).toHaveBeenCalledTimes(2))
    expect(api.setEmailFormer).toHaveBeenLastCalledWith(1, '2@x.com', false)
  })

  test('采纳建议失败不影响合并，撤销时也不去放回', async () => {
    api.adoptSuggestion.mockRejectedValue(new Error('down'))
    await merge(7)
    expect(toast().title).toBe('已合并 · 保留方现在有 2 个邮箱')
    toast().action!.onClick()
    await waitFor(() => expect(api.undoMerge).toHaveBeenCalledWith(42))
    expect(api.reopenSuggestion).not.toHaveBeenCalled()
  })

  test('合并进行中：确认按钮转圈并报「忙」，再点不会再发一次', async () => {
    let finish: (value: unknown) => void = () => {}
    api.merge.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    mount()
    await waitFor(async () => expect((await confirmButton()).disabled).toBe(false))
    fireEvent.click(await confirmButton())
    await waitFor(async () =>
      expect((await confirmButton()).getAttribute('aria-busy')).toBe('true')
    )
    fireEvent.click(await confirmButton())
    expect(api.merge).toHaveBeenCalledTimes(1)
    finish({ ...person(1, '张伟', 100), merge_id: 42 })
    await waitFor(() => expect(onMerged).toHaveBeenCalledWith(1))
  })

  test('撤销被拒（409）：写明合并之后改过什么', async () => {
    api.undoMerge.mockRejectedValue(
      Object.assign(new Error('merge 42 can no longer be undone'), {
        code: 'E_CONFLICT',
        data: { reasons: ['emails_changed', 'managers_changed', 'something_new'] }
      })
    )
    await merge()
    toast().action!.onClick()
    await waitFor(() => expect(useToastStore.getState().items.at(-1)!.variant).toBe('error'))
    const failed = useToastStore.getState().items.at(-1)!
    expect(failed.title).toBe('没能撤销')
    expect(failed.detail).toContain('邮箱改过和上下级关系改过')
    expect(failed.detail).not.toContain('something_new')
    // 原始报错不在正文里，在「复制详情」里。
    expect(failed.detail).not.toContain('can no longer be undone')
    expect(failed.action?.label).toBe('复制详情')
  })
})
