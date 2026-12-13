// @vitest-environment happy-dom
//
// 邮件状态的共享写入，以及走它的 S / U / E 键：列表和详情一起变、一起回滚；成功不打扰；
// 批量和标记完成能撤销，撤销按写入前的快照逐项写回。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const flag = vi.fn()
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => ({ email: { flag } }) }))

import i18n from '@shared/i18n'
import { useEmailFlagMutation, type EmailFlagWrite } from '@shared/hooks/useEmailFlagMutation'
import { useInboxActionShortcuts } from '@shared/hooks/useInboxActionShortcuts'
import { qk } from '@shared/lib/queryKeys'
import { useActiveEmail } from '@shared/state/active-email'
import { closeCompose, openCompose } from '@shared/state/compose'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

interface Row {
  internal_id: number
  is_read: boolean
  is_flagged: boolean
  processing_status: string | null
}
const row = (id: number, over: Partial<Row> = {}): Row => ({
  internal_id: id,
  is_read: false,
  is_flagged: false,
  processing_status: null,
  ...over
})

const LIST = ['emails', 'inbox', '', 100]
let client: QueryClient
const listRow = (id: number): Row | undefined =>
  client.getQueryData<Row[]>(LIST)?.find((r) => r.internal_id === id)
const detailRow = (id: number): Row | undefined => client.getQueryData<Row>(qk.email.detail(id))
const toasts = (): ReturnType<typeof useToastStore.getState>['items'] =>
  useToastStore.getState().items

const wrapper = ({ children }: { children: React.ReactNode }): React.ReactElement => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
)
async function write(next: EmailFlagWrite): Promise<void> {
  const { result } = renderHook(() => useEmailFlagMutation(), { wrapper })
  await act(async () => result.current.write(next))
}
async function press(key: string, init: KeyboardEventInit = {}, target: Element = document.body) {
  await act(async () => {
    fireEvent.keyDown(target, { key, ...init })
  })
}
async function undoNewest(): Promise<void> {
  const item = toasts().find((i) => i.action?.kind === 'undo')
  if (!item) throw new Error('no undo toast')
  await act(async () => useToastStore.getState().runAction(item.id))
}

beforeEach(() => {
  __resetToastStore()
  flag.mockReset()
  flag.mockImplementation(async (id: number | null, opts: { ids?: number[] }) => ({
    updated_ids: id === null ? opts.ids : [id]
  }))
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(LIST, [row(3), row(2, { is_flagged: true }), row(1, { is_read: true })])
  client.setQueryData(qk.email.detail(2), { internal_id: 2, is_read: false, is_flagged: true })
  useActiveEmail.setState({
    activeInternalId: 2,
    orderedIds: [3, 2, 1],
    visibleIds: [3, 2, 1],
    navTargetId: null
  })
})
afterEach(() => {
  cleanup()
  closeCompose()
})

describe('write', () => {
  test('请求返回前列表和详情都已改好；成功不弹提示', async () => {
    let finish!: (v: unknown) => void
    flag.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    await write({ ids: [2], opts: { isRead: true } })
    expect([listRow(2)?.is_read, detailRow(2)?.is_read]).toEqual([true, true])
    await act(async () => finish({ updated_ids: [2] }))
    expect(flag).toHaveBeenCalledWith(2, { isRead: true })
    expect(toasts()).toEqual([])
  })

  test('失败：列表和详情一起回滚，只弹一句统一的提示', async () => {
    flag.mockRejectedValue(new Error('SQLITE_BUSY'))
    const onFailed = vi.fn()
    await write({ ids: [2], opts: { isFlagged: false }, onFailed })
    await waitFor(() => expect(onFailed).toHaveBeenCalledTimes(1))
    expect([listRow(2)?.is_flagged, detailRow(2)?.is_flagged]).toEqual([true, true])
    expect(toasts()).toHaveLength(1)
    expect(toasts()[0].title).toBe('没能更新邮件状态，已恢复原样')
    expect(toasts()[0].detail).not.toContain('SQLITE')
  })

  test('接口返回成功但一封都没找到：同样按失败回滚', async () => {
    flag.mockResolvedValue({ updated_ids: [], not_found: [2] })
    await write({ ids: [2], opts: { isRead: true } })
    await waitFor(() => expect(toasts()[0]?.variant).toBe('error'))
    expect(listRow(2)?.is_read).toBe(false)
  })

  test('给已完成的邮件标旗：处理状态同时离开「已完成」，否则旗标显示不出来', async () => {
    client.setQueryData(LIST, [row(2, { processing_status: '已完成' })])
    await write({ ids: [2], opts: { isFlagged: true } })
    expect(listRow(2)).toMatchObject({ is_flagged: true, processing_status: '已同步' })
  })

  test('撤销：按原状态分组写回，没改变的邮件不写，空状态写「已同步」', async () => {
    client.setQueryData(LIST, [
      row(3),
      row(2, { is_flagged: true, processing_status: 'AI Reviewed' }),
      row(1, { processing_status: '已完成' })
    ])
    await write({
      ids: [1, 2, 3],
      opts: { isFlagged: false, processingStatus: '已完成' },
      undo: { title: (n) => `${n} 封` }
    })
    expect(flag).toHaveBeenLastCalledWith(null, {
      ids: [1, 2, 3],
      isFlagged: false,
      processingStatus: '已完成'
    })
    expect(toasts()[0].title).toBe('3 封')
    flag.mockClear()
    await undoNewest()
    expect(listRow(2)).toMatchObject({ is_flagged: true, processing_status: 'AI Reviewed' })
    expect(flag.mock.calls).toEqual([
      [2, { isFlagged: true, processingStatus: 'AI Reviewed' }],
      [3, { processingStatus: '已同步' }]
    ])
  })

  test('部分没找到：那几封回滚，提示里写明数量，撤销也不碰它们', async () => {
    flag.mockResolvedValueOnce({ updated_ids: [3], not_found: [2] })
    await write({ ids: [3, 2], opts: { isRead: true }, undo: { title: (n) => `${n} 封` } })
    expect([listRow(3)?.is_read, listRow(2)?.is_read]).toEqual([true, false])
    expect(toasts()[0]).toMatchObject({
      title: '1 封',
      detail: '1 封没有找到，可能已移走或删除'
    })
    flag.mockClear()
    await undoNewest()
    expect(flag.mock.calls).toEqual([[3, { isRead: false }]])
  })

  test('撤销时邮件已经找不到了：提示没能撤销，不说「已撤销」', async () => {
    await write({ ids: [2], opts: { isRead: true }, undo: { title: () => 'x' } })
    flag.mockResolvedValue({ updated_ids: [], not_found: [2] })
    await undoNewest()
    await waitFor(() => expect(toasts().map((i) => i.title)).toContain(i18n.t('undo.failed')))
    expect(toasts().map((i) => i.title)).not.toContain(i18n.t('undo.done'))
  })

  test('线程级联：其余成员只摘旗，不改处理状态', async () => {
    client.setQueryData(LIST, [row(3, { is_flagged: true }), row(2, { is_flagged: true })])
    await write({
      ids: [3],
      opts: { isFlagged: false, processingStatus: '已完成' },
      cascadeIds: [2]
    })
    expect(listRow(2)).toMatchObject({ is_flagged: false, processing_status: null })
    expect(flag).toHaveBeenCalledWith(3, {
      isFlagged: false,
      processingStatus: '已完成',
      cascadeThread: true
    })
  })
})

describe('S / U / E', () => {
  beforeEach(() => {
    renderHook(() => useInboxActionShortcuts(), { wrapper })
  })

  test('S 走三态：标旗 → 标记完成 → 取消完成，都不弹提示', async () => {
    useActiveEmail.setState({ activeInternalId: 3 })
    await press('s')
    await press('s')
    await press('s')
    expect(flag.mock.calls.map(([, opts]) => opts)).toEqual([
      { isFlagged: true },
      { isFlagged: false, processingStatus: '已完成' },
      { isFlagged: false, processingStatus: '已同步' }
    ])
    expect(toasts()).toEqual([])
  })

  test('U 切换已读；失败时详情也回滚', async () => {
    flag.mockRejectedValue(new Error('x'))
    await press('u')
    await waitFor(() => expect(toasts()).toHaveLength(1))
    expect([listRow(2)?.is_read, detailRow(2)?.is_read]).toEqual([false, false])
  })

  test('E 标记完成并换到下一封；撤销写回原状态，选中项也换回来', async () => {
    await press('e')
    expect(useActiveEmail.getState().activeInternalId).toBe(1)
    expect(listRow(2)?.processing_status).toBe('已完成')
    expect(toasts()[0].title).toBe('已标记完成')
    await undoNewest()
    expect(useActiveEmail.getState().activeInternalId).toBe(2)
    expect(listRow(2)).toMatchObject({ is_flagged: true, processing_status: null })
    expect(flag).toHaveBeenLastCalledWith(2, { isFlagged: true, processingStatus: '已同步' })
  })

  test('撤销前已经自己选了别的邮件：不抢走选中项', async () => {
    await press('e')
    act(() => useActiveEmail.getState().setActive(3, { mode: 'replace' }))
    await undoNewest()
    expect(useActiveEmail.getState().activeInternalId).toBe(3)
  })

  test('E 在最后一封上：换到上一封', async () => {
    useActiveEmail.setState({ activeInternalId: 1 })
    await press('e')
    expect(useActiveEmail.getState().activeInternalId).toBe(2)
  })

  test('下一封收在折叠的线程里、没有自己的一行：跳过它', async () => {
    useActiveEmail.setState({ activeInternalId: 3, visibleIds: [3, 1] })
    await press('e')
    expect(useActiveEmail.getState().activeInternalId).toBe(1)
  })

  test('折叠的线程上按 E：整条线程办完，其余成员一并摘旗；撤销时一起还原', async () => {
    // 2 是折叠线程的母行，4 是线程里带旗的旧邮件，没有自己的一行。
    client.setQueryData(LIST, [row(3), row(2), row(4, { is_flagged: true }), row(1)])
    useActiveEmail.setState({
      orderedIds: [3, 2, 4, 1],
      collapsedThreads: new Map([
        [2, [2, 4]],
        [4, [2, 4]]
      ])
    })
    await press('e')
    expect(flag).toHaveBeenLastCalledWith(2, {
      isFlagged: false,
      processingStatus: '已完成',
      cascadeThread: true
    })
    expect(listRow(4)?.is_flagged).toBe(false)
    await undoNewest()
    expect(listRow(4)?.is_flagged).toBe(true)
    expect(flag).toHaveBeenCalledWith(4, { isFlagged: true })
  })

  test('折叠的线程上按 S：按整条线程算状态，从「已标旗」往下走就整条办完，可撤销', async () => {
    // 母行 2 自己没旗，线程里的旧邮件 4 带旗：这一行显示「已标旗」。
    client.setQueryData(LIST, [row(3), row(2), row(4, { is_flagged: true }), row(1)])
    client.setQueryData(qk.email.detail(2), row(2))
    useActiveEmail.setState({
      orderedIds: [3, 2, 4, 1],
      collapsedThreads: new Map([
        [2, [2, 4]],
        [4, [2, 4]]
      ])
    })
    await press('s')
    expect(flag).toHaveBeenLastCalledWith(2, {
      isFlagged: false,
      processingStatus: '已完成',
      cascadeThread: true
    })
    expect(listRow(4)?.is_flagged).toBe(false)
    expect(toasts()[0].title).toBe('已标记完成')
    await undoNewest()
    expect(listRow(4)?.is_flagged).toBe(true)
  })

  test('折叠的线程一封带旗的都没有：S 只给母行标旗，不连带', async () => {
    client.setQueryData(LIST, [row(3), row(2), row(4), row(1)])
    client.setQueryData(qk.email.detail(2), row(2))
    useActiveEmail.setState({
      collapsedThreads: new Map([
        [2, [2, 4]],
        [4, [2, 4]]
      ])
    })
    await press('s')
    expect(flag).toHaveBeenLastCalledWith(2, { isFlagged: true })
    expect(toasts()).toEqual([])
  })

  test('展开的线程里按 E：只处理这一封', async () => {
    useActiveEmail.setState({ collapsedThreads: new Map() })
    await press('e')
    expect(flag).toHaveBeenLastCalledWith(2, { isFlagged: false, processingStatus: '已完成' })
  })

  test('按住不放、写信面板开着、焦点在对话框里：E 都不生效', async () => {
    await press('e', { repeat: true })
    act(() => openCompose(2, 'reply'))
    await press('e')
    act(() => closeCompose())
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.append(dialog)
    await press('e', {}, dialog)
    dialog.remove()
    expect(flag).not.toHaveBeenCalled()
  })

  test('草稿上按 E 不标记完成', async () => {
    client.setQueryData(qk.email.detail(2), { ...row(2), mailbox: '草稿箱' })
    await press('e')
    expect(flag).not.toHaveBeenCalled()
  })
})
