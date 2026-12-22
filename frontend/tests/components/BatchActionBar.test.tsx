// @vitest-environment happy-dom
//
// 批量操作：点下去列表就变、选择随即清空，失败把选择还回去；提示能撤销，中英文都走文案表。
// 选择只留看得见的邮件。键盘路径：X、⇧J / ⇧K、⇧ 点击、Esc。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { flag, pin, batchResync, archive, move, getWhitelist } = vi.hoisted(() => ({
  flag: vi.fn(),
  pin: vi.fn(),
  batchResync: vi.fn(),
  archive: vi.fn(),
  move: vi.fn(),
  getWhitelist: vi.fn()
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    email: { flag, pin, batchResync, archive, move },
    folder: { getWhitelist }
  })
}))
vi.mock('@shared/state/resyncJob', () => ({ watchResyncJob: vi.fn() }))

import i18n from '@shared/i18n'
import { BatchActionBar } from '@shared/components/email/BatchActionBar'
import { useBatchSelectionShortcuts } from '@shared/hooks/useBatchSelectionShortcuts'
import { useEmailKeyboardNav } from '@shared/hooks/useEmailKeyboardNav'
import { EMAIL_MOVE_HIDE_SCOPE } from '@shared/hooks/useArchiveEmail'
import { useInboxActionShortcuts } from '@shared/hooks/useInboxActionShortcuts'
import { isDeferredHidden } from '@shared/lib/deferredCommit'
import { useEnvStore } from '@shared/state/env'
import { useActiveEmail } from '@shared/state/active-email'
import { useBatch } from '@shared/state/batch'
import { useEmailFilter } from '@shared/state/email-filter'
import { usePinned } from '@shared/state/pinned'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const LIST = ['emails', 'inbox', '', 100]
let client: QueryClient
let shiftClick: (id: number) => void = () => {}

function Harness({
  ids,
  listed = ids,
  filterKey = 'inbox',
  allRead = false
}: {
  ids: number[]
  listed?: number[]
  filterKey?: string
  allRead?: boolean
}) {
  const activeId = useActiveEmail((s) => s.activeInternalId)
  useEmailKeyboardNav(ids, activeId)
  useInboxActionShortcuts()
  shiftClick = useBatchSelectionShortcuts(ids, activeId)
  return (
    <BatchActionBar
      visibleIds={ids}
      listedIds={listed}
      filterKey={filterKey}
      selectedAllFlagged={false}
      selectedAllRead={allRead}
    />
  )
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

function setBackend(kind: string): void {
  useEnvStore.setState({
    state: {
      status: 'ready',
      snapshot: {
        path: '',
        exists: true,
        values: { MAILAGENT_BACKEND: kind },
        managedKeys: [],
        secretKeys: []
      }
    }
  } as never)
}

beforeEach(() => {
  __resetToastStore()
  flag.mockReset()
  flag.mockImplementation(async (id: number | null, opts: { ids?: number[] }) => ({
    updated_ids: id === null ? opts.ids : [id]
  }))
  batchResync.mockReset()
  archive.mockReset()
  archive.mockResolvedValue({ from_mailbox: '收件箱' })
  move.mockReset()
  move.mockResolvedValue({ from_mailbox: '收件箱' })
  getWhitelist.mockResolvedValue({ folders: ['Jira'] })
  setBackend('davmail')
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
  useActiveEmail.setState({
    activeInternalId: 4,
    orderedIds: [4, 3, 2, 1],
    navTargetId: null,
    collapsedThreads: new Map()
  })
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

  test('全选写明只含已加载的；邮件源是 Mail.app 时没有归档和移动', async () => {
    setBackend('applescript')
    render(ui({ ids: [4, 3, 2, 1] }))
    act(() => useBatch.getState().enter())
    expect(screen.queryByRole('button', { name: /^归档/ })).toBeNull()
    expect(screen.queryByRole('button', { name: '移到…' })).toBeNull()
    await click('选择已加载的 4 封')
    expect(selected()).toEqual([4, 3, 2, 1])
  })

  test('放得下时只写「已选 N 封」，不再另放一个数字', () => {
    render(ui({ ids: [4, 3] }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([4, 3]))
    expect(screen.getByText('已选 2 封').className).not.toContain('sr-only')
    expect(screen.queryByText('2')).toBeNull()
  })

  test('选中的全部已读时，「标为已读」换成「标为未读」', async () => {
    render(ui({ ids: [4, 3], allRead: true }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([4]))
    await click(/^标为未读/)
    expect(flag).toHaveBeenLastCalledWith(4, { isRead: false })
  })

  test('归档：选中的邮件立刻从列表里拿掉，能撤销；没归档成的放回列表，选择也还回去', async () => {
    archive.mockImplementation(async (id: number) => {
      if (id === 3) throw new Error('x')
      return { from_mailbox: '收件箱' }
    })
    render(ui({ ids: [4, 3, 2, 1] }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([4, 3]))
    await click(/^归档/)
    expect(isDeferredHidden(EMAIL_MOVE_HIDE_SCOPE, 4)).toBe(false)
    expect(isDeferredHidden(EMAIL_MOVE_HIDE_SCOPE, 3)).toBe(false)
    expect(archive.mock.calls.map(([id]) => id).sort()).toEqual([3, 4])
    expect(selected()).toEqual([3])
    const toast = useToastStore.getState().items.find((i) => i.action?.kind === 'undo')
    expect(toast?.title).toBe('归档：已处理 1 封')
    expect(useToastStore.getState().items.find((i) => i.variant === 'error')?.title).toBe(
      '1 封没能移走，已放回列表'
    )
    await act(async () => useToastStore.getState().runAction(toast!.id))
    expect(move).toHaveBeenCalledWith(4, 'INBOX')
  })

  test('归档勾选里的折叠线程：线程在当前列表里的成员一起移走，撤销一起移回', async () => {
    useActiveEmail.setState({
      collapsedThreads: new Map([
        [4, [4, 10]],
        [10, [4, 10]]
      ])
    })
    render(ui({ ids: [4, 3, 2, 1], listed: [4, 10, 3, 2, 1] }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([4, 3]))
    await click(/^归档/)
    expect(archive.mock.calls.map(([id]) => id).sort((a, b) => a - b)).toEqual([3, 4, 10])
    const toast = useToastStore.getState().items.find((i) => i.action?.kind === 'undo')
    await act(async () => useToastStore.getState().runAction(toast!.id))
    expect(move.mock.calls.map(([id]) => id).sort((a, b) => a - b)).toEqual([3, 4, 10])
  })

  test('移到…：列出收件箱以外的同步文件夹，选了就移过去', async () => {
    render(ui({ ids: [4, 3] }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([4]))
    await click('移到…')
    expect(screen.queryByRole('menuitem', { name: '收件箱' })).toBeNull()
    await act(async () => {
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Jira' }))
    })
    expect(move).toHaveBeenCalledWith(4, 'Jira')
    expect(useToastStore.getState().items[0]?.title).toBe('已把 1 封移到「Jira」')
  })

  test('标记完成：勾选里有折叠线程的母行时，整条线程一并摘旗；撤销一起还原', async () => {
    const row = (id: number, flagged: boolean) => ({
      internal_id: id,
      is_read: false,
      is_flagged: flagged,
      processing_status: null
    })
    client.setQueryData(LIST, [
      row(4, true),
      row(10, true),
      row(11, true),
      row(3, false),
      row(2, true)
    ])
    useActiveEmail.setState({
      collapsedThreads: new Map([
        [4, [4, 10, 11]],
        [10, [4, 10, 11]],
        [11, [4, 10, 11]]
      ])
    })
    render(ui({ ids: [4, 3, 2], listed: [4, 10, 11, 3, 2] }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([4, 2]))
    await click('标记完成')
    expect(flag.mock.calls).toEqual([
      [4, { isFlagged: false, processingStatus: '已完成', cascadeThread: true }],
      [2, { isFlagged: false, processingStatus: '已完成' }]
    ])
    const flaggedIds = (): number[] =>
      (client.getQueryData<Array<{ internal_id: number; is_flagged: boolean }>>(LIST) ?? [])
        .filter((r) => r.is_flagged)
        .map((r) => r.internal_id)
    expect(flaggedIds()).toEqual([])

    const toasts = useToastStore.getState().items.filter((i) => i.action?.kind === 'undo')
    expect(toasts).toHaveLength(1)
    flag.mockClear()
    await act(async () => useToastStore.getState().runAction(toasts[0]!.id))
    expect(flag.mock.calls).toEqual([
      [null, { ids: [2, 4], isFlagged: true, processingStatus: '已同步' }],
      [null, { ids: [10, 11], isFlagged: true }]
    ])
    expect(flaggedIds()).toEqual([4, 10, 11, 2])
  })

  test('标记完成：单封那一半全没找到时，已写进去的线程母行不回滚', async () => {
    flag.mockImplementation(async (id: number | null, opts: { ids?: number[] }) =>
      id === 2
        ? { updated_ids: [], not_found: [2] }
        : { updated_ids: id === null ? opts.ids : [id] }
    )
    const row = (id: number) => ({
      internal_id: id,
      is_read: false,
      is_flagged: true,
      processing_status: null
    })
    client.setQueryData(LIST, [row(4), row(10), row(2)])
    useActiveEmail.setState({
      collapsedThreads: new Map([
        [4, [4, 10]],
        [10, [4, 10]]
      ])
    })
    render(ui({ ids: [4, 2], listed: [4, 10, 2] }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([4, 2]))
    await click('标记完成')
    const flaggedIds = (
      client.getQueryData<Array<{ internal_id: number; is_flagged: boolean }>>(LIST) ?? []
    )
      .filter((r) => r.is_flagged)
      .map((r) => r.internal_id)
    expect(flaggedIds).toEqual([2])
    expect(useToastStore.getState().items.some((i) => i.variant === 'error')).toBe(false)
  })

  test('移到…：在「已标旗」里也不列已经都在收件箱的邮件的收件箱；混选时只移不在目标里的', async () => {
    const row = (id: number, mailbox: string) => ({
      internal_id: id,
      is_read: false,
      is_flagged: true,
      processing_status: null,
      mailbox
    })
    client.setQueryData(LIST, [row(4, '收件箱'), row(3, 'Jira'), row(2, '收件箱')])
    useEmailFilter.setState({ view: 'flagged', customMailbox: null })
    render(ui({ ids: [4, 3, 2] }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([4, 2]))
    await click('移到…')
    expect(screen.queryByRole('menuitem', { name: '收件箱' })).toBeNull()
    expect(await screen.findByRole('menuitem', { name: 'Jira' })).toBeTruthy()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })

    act(() => useBatch.getState().selectAll([4, 3]))
    await click('移到…')
    await act(async () => {
      fireEvent.click(await screen.findByRole('menuitem', { name: '收件箱' }))
    })
    expect(move.mock.calls).toEqual([[3, 'INBOX']])
    useEmailFilter.setState({ view: 'inbox', customMailbox: null })
  })

  test('批量移动部分失败：另起一条失败提示，写明原因，能复制详情', async () => {
    move.mockImplementation(async (id: number) => {
      if (id === 3) throw Object.assign(new Error('IMAP MOVE refused'), { code: 'E_UPSTREAM' })
      return { from_mailbox: '收件箱' }
    })
    render(ui({ ids: [4, 3] }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([4, 3]))
    await click('移到…')
    await act(async () => {
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Jira' }))
    })
    const items = useToastStore.getState().items
    expect(items.find((i) => i.action?.kind === 'undo')?.title).toBe('已把 1 封移到「Jira」')
    const failure = items.find((i) => i.variant === 'error')
    expect(failure?.title).toBe('1 封没能移走，已放回列表')
    expect(failure?.detail).toBe(i18n.t('errors.upstream'))
    expect(failure?.action?.label).toBe('复制详情')
  })

  test('重传 Notion 收在「更多」里，先确认会覆盖几个页面；取消就不发请求', async () => {
    batchResync.mockResolvedValue({ job_id: 1 })
    render(ui({ ids: [4, 3] }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([4, 3]))
    expect(screen.queryByRole('button', { name: '覆盖 Notion 页面' })).toBeNull()
    await click('更多')
    await act(async () => {
      fireEvent.click(await screen.findByRole('menuitem', { name: '覆盖 Notion 页面…' }))
    })
    expect(screen.getByRole('dialog').textContent).toContain('用 2 封邮件的内容覆盖 Notion 页面？')
    await click('取消')
    expect(batchResync).not.toHaveBeenCalled()
    await click('更多')
    await act(async () => {
      fireEvent.click(await screen.findByRole('menuitem', { name: '覆盖 Notion 页面…' }))
    })
    await click('覆盖 2 个页面')
    expect(batchResync).toHaveBeenCalledWith([3, 4])
  })

  test('窗口窄到一个动作都放不下：全收进「更多」，照样能用', async () => {
    flag.mockResolvedValue({ updated_ids: [4] })
    setBackend('davmail')
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        return new DOMRect(0, 0, this.id === 'batch-bar' ? 100 : 500, 20)
      })
    const css = document.head.appendChild(document.createElement('style'))
    css.textContent = '#batch-bar { padding-right: 14px }'
    try {
      render(ui({ ids: [4, 3] }))
      act(() => useBatch.getState().enter())
      act(() => useBatch.getState().selectAll([4]))
      expect(screen.queryByRole('button', { name: /^标为已读/ })).toBeNull()
      // 整句收起后仍看得到数字。
      expect(screen.getByText('已选 1 封').className).toContain('sr-only')
      expect(screen.getByText('1').className).not.toContain('sr-only')
      await click('更多')
      expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
        expect.stringContaining('标为已读'),
        expect.stringContaining('标旗'),
        expect.stringContaining('标记完成'),
        expect.stringContaining('归档'),
        '移到…',
        expect.stringContaining('置顶'),
        '覆盖 Notion 页面…'
      ])
      await act(async () => {
        fireEvent.click(screen.getByRole('menuitem', { name: '标为已读' }))
      })
      expect(readIds()).toEqual([4])
    } finally {
      rect.mockRestore()
      css.remove()
    }
  })

  test('重传没排上队：不清选择，提示里没有错误码', async () => {
    batchResync.mockRejectedValue(Object.assign(new Error('boom'), { code: 'E_NETWORK' }))
    render(ui({ ids: [4, 3] }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([4]))
    await click('更多')
    await act(async () => {
      fireEvent.click(await screen.findByRole('menuitem', { name: '覆盖 Notion 页面…' }))
    })
    await click('覆盖 1 个页面')
    expect(selected()).toEqual([4])
    const [toast] = useToastStore.getState().items
    expect(toast.title).toBe('没能覆盖 Notion 页面')
    expect(toast.detail).not.toContain('E_NETWORK')
  })
})

describe('批量置顶', () => {
  const pinnedNow = (): number[] => [...usePinned.getState().pinned].sort((a, b) => b - a)
  async function pickPin(): Promise<void> {
    await click('更多')
    await act(async () => {
      fireEvent.click(await screen.findByRole('menuitem', { name: '置顶' }))
    })
  }
  beforeEach(() => {
    pin.mockReset()
    usePinned.getState().setPinned([])
  })

  test('全部成功：一条「已置顶 N 封」，撤销把这几封取消置顶', async () => {
    pin.mockResolvedValue(true)
    render(ui({ ids: [4, 3, 2, 1] }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([4, 3]))
    await pickPin()
    expect(pinnedNow()).toEqual([4, 3])
    expect(selected()).toEqual([])
    const items = useToastStore.getState().items
    expect(items).toHaveLength(1)
    expect([items[0].title, items[0].action?.kind]).toEqual(['已置顶 2 封', 'undo'])
    await act(async () => useToastStore.getState().runAction(items[0].id))
    expect(pinnedNow()).toEqual([])
    expect(pin).toHaveBeenCalledWith(4, false)
    expect(pin).toHaveBeenCalledWith(3, false)
  })

  test('有一封失败：已置顶的反向写回，整批恢复原状，只出一条失败提示，选择还回来', async () => {
    pin.mockImplementation(async (id: number, target: boolean) => {
      if (id === 3 && target) throw Object.assign(new Error('boom'), { code: 'E_NETWORK' })
      return true
    })
    render(ui({ ids: [4, 3, 2, 1] }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([4, 3]))
    await pickPin()
    expect(pinnedNow()).toEqual([])
    expect(pin).toHaveBeenCalledWith(4, false)
    const items = useToastStore.getState().items
    expect(items).toHaveLength(1)
    expect(items[0].title).toBe('没能置顶这 2 封，已全部恢复原状')
    expect(selected()).toEqual([4, 3])
  })
})

describe('选择只留列表里的邮件', () => {
  test('折叠线程或日期组不会取消勾选，批量栏写明有几封在折叠的分组里', () => {
    const { rerender } = render(ui({ ids: [4, 3, 2, 1] }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([4, 3, 2]))
    rerender(ui({ ids: [4, 1], listed: [4, 3, 2, 1] }))
    expect(selected()).toEqual([4, 3, 2])
    expect(screen.getByText('其中 2 封在折叠的分组里')).toBeTruthy()
  })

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

  test('勾选了邮件时 S / U / E 作用于勾选的邮件，不动高亮的那封；没勾选时照旧作用于高亮的', async () => {
    render(ui({ ids: [4, 3, 2, 1] }))
    act(() => useBatch.getState().enter())
    act(() => useBatch.getState().selectAll([3, 2]))
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'u' })
    })
    expect(flag).toHaveBeenLastCalledWith(null, { ids: [2, 3], isRead: true })
    expect(useActiveEmail.getState().activeInternalId).toBe(4)
    act(() => useBatch.getState().selectAll([3, 2]))
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'e' })
    })
    expect(flag).toHaveBeenLastCalledWith(null, {
      ids: [2, 3],
      isFlagged: false,
      processingStatus: '已完成'
    })
    expect(useActiveEmail.getState().activeInternalId).toBe(4)
    act(() => useBatch.getState().selectAll([3]))
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'E', shiftKey: true })
    })
    expect(archive).toHaveBeenCalledWith(3)
    act(() => useBatch.getState().clear())
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 's' })
    })
    expect(flag).toHaveBeenLastCalledWith(4, { isFlagged: true })
  })

  test('批量栏按钮旁显示键位', () => {
    render(ui({ ids: [4, 3] }))
    act(() => useBatch.getState().enter())
    const markDone = screen.getByRole('button', { name: /标记完成/ })
    expect(markDone.querySelector('kbd')?.textContent).toBe('E')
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
