// @vitest-environment happy-dom
//
// 档案页的保存、失败态与动作键：没存上的文字不能丢；读取失败、已合并都要说清楚；
// c / h / m 作用于打开的这个人，有浮窗盖着时让位。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const api = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
  setPrimaryEmail: vi.fn(),
  setEmailFormer: vi.fn(),
  setLock: vi.fn(),
  listMails: vi.fn(),
  listMatters: vi.fn()
}))

vi.mock('@shared/api/contacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/api/contacts')>()),
  createContactsApi: () => api
}))
vi.mock('@shared/components/contacts/ContactProfileCard', () => ({
  ContactProfileCard: () => null
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))

import i18n from '@shared/i18n'
import type { ContactDetailDto } from '@shared/api/types/contact'
import { ContactDetail } from '@shared/components/contacts/ContactDetail'
import { resetContactDrafts } from '@shared/components/contacts/contactDrafts'
import { useContactNavigation } from '@shared/components/contacts/navigation'
import { __resetShortcutBus } from '@shared/hooks/useShortcut'
import { useCommandContext } from '@shared/state/command-context'
import { useComposeNewStore } from '@shared/state/compose-new'
import { useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

function detailOf(over: Partial<ContactDetailDto> = {}): ContactDetailDto {
  return {
    id: 7,
    display_name: '张伟',
    formal_name: null,
    organization: null,
    department: null,
    role_title: null,
    function: null,
    seniority: null,
    gender: null,
    kind: 'person',
    kind_locked_at: null,
    is_self: false,
    hidden_at: null,
    merged_into: null,
    notes: '旧手记',
    phone: null,
    contact_info: {},
    name_variants: [],
    identity_locks: {},
    mail_count: 12,
    sent_to_count: 3,
    first_seen_at: null,
    last_seen_at: null,
    created_at: 1,
    updated_at: 1,
    emails: [
      {
        address: 'zhang@example.com',
        is_primary: true,
        former_at: null,
        mail_count: 12,
        first_seen_at: null,
        last_seen_at: null
      }
    ],
    manager: null,
    manager_src: null,
    reports: [],
    peers: [],
    profile: { document: null, status: 'unconfigured' } as unknown as ContactDetailDto['profile'],
    ...over
  }
}

const actions = { onSetKind: vi.fn(), onToggleSelf: vi.fn(), onToggleHidden: vi.fn() }
const onMergeRequest = vi.fn()
const onBack = vi.fn()

function apiError(code: string, message = 'boom'): Error {
  return Object.assign(new Error(message), { code })
}

function mount(contactId = 7, showBack = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  const ui = (id: number): React.ReactElement => (
    <QueryClientProvider client={client}>
      <ContactDetail
        contactId={id}
        showBack={showBack}
        onBack={onBack}
        actions={actions}
        onMergeRequest={onMergeRequest}
      />
    </QueryClientProvider>
  )
  const view = render(ui(contactId))
  return {
    show: (id: number) => view.rerender(ui(id)),
    leave: () => view.unmount(),
    /** 离开页面后再回来：缓存还在，档案立刻就有。 */
    comeBack: () => render(ui(contactId))
  }
}

const notesBox = async (): Promise<HTMLTextAreaElement> =>
  (await screen.findByRole('textbox', { name: '手记' })) as HTMLTextAreaElement

/** 服务端：PATCH 成功就真的改掉，之后 GET 读到新值。 */
let server: Record<number, ContactDetailDto>

beforeEach(() => {
  vi.clearAllMocks()
  __resetShortcutBus()
  resetContactDrafts()
  useToastStore.setState({ items: [] })
  useComposeNewStore.setState({ open: false, prefillTo: null, prefillCc: null })
  useContactNavigation.setState({ targetContactId: null })
  server = { 7: detailOf(), 8: detailOf({ id: 8, display_name: '李娜', notes: '李娜的手记' }) }
  api.get.mockImplementation(async (id: number) => server[id])
  api.patch.mockImplementation(async (id: number, body: object) => {
    server[id] = { ...server[id]!, ...body }
    return {}
  })
  api.listMails.mockResolvedValue({ items: [], total: 0, next_cursor: null })
  api.listMatters.mockResolvedValue({ items: [], total: 0 })
})
afterEach(cleanup)

describe('手记', () => {
  test('保存失败：文字留着并标「未保存」，「重试」后存上', async () => {
    api.patch.mockRejectedValueOnce(apiError('E_INTERNAL'))
    mount()
    const box = await notesBox()
    fireEvent.change(box, { target: { value: '很长的新手记' } })
    fireEvent.blur(box)

    await screen.findByText('未保存')
    expect(box.value).toBe('很长的新手记')
    expect(useToastStore.getState().items[0]!.title).toBe('没保存上 · 你写的内容还在，可以重试')

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(screen.queryByText('未保存')).toBeNull())
    expect(api.patch).toHaveBeenLastCalledWith(7, { notes: '很长的新手记' })
    expect((await notesBox()).value).toBe('很长的新手记')
  })

  test('保存途中和成功后都显示新内容，不闪回旧值', async () => {
    let finish!: () => void
    api.patch.mockImplementationOnce(
      (id: number, body: object) =>
        new Promise((resolve) => {
          finish = () => {
            server[id] = { ...server[id]!, ...body }
            resolve({})
          }
        })
    )
    mount()
    const box = await notesBox()
    fireEvent.change(box, { target: { value: '新手记' } })
    fireEvent.blur(box)
    await waitFor(() => expect(api.patch).toHaveBeenCalled())
    expect(box.value).toBe('新手记')
    await act(async () => finish())
    expect(box.value).toBe('新手记')
  })

  test('保存途中换了人，失败后回来草稿还在；另一个人的手记不受影响', async () => {
    let fail!: () => void
    api.patch.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = () => reject(apiError('E_NETWORK'))
        })
    )
    const { show } = mount()
    const box = await notesBox()
    fireEvent.change(box, { target: { value: '给张伟的手记' } })
    fireEvent.blur(box)
    await waitFor(() => expect(api.patch).toHaveBeenCalled())

    show(8)
    await screen.findByText('李娜', { selector: 'button:not(.flex-1)' })
    await act(async () => fail())
    expect((await notesBox()).value).toBe('李娜的手记')

    show(7)
    await waitFor(async () => expect((await notesBox()).value).toBe('给张伟的手记'))
    expect(screen.getByText('未保存')).toBeTruthy()
  })

  test('保存途中接着写的字不会被那次保存的结果清掉', async () => {
    let finish!: () => void
    api.patch.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve({}))))
    mount()
    const box = await notesBox()
    fireEvent.change(box, { target: { value: '第一版' } })
    fireEvent.blur(box)
    await waitFor(() => expect(api.patch).toHaveBeenCalled())
    fireEvent.change(box, { target: { value: '第一版，再补一句' } })
    await act(async () => finish())
    expect(box.value).toBe('第一版，再补一句')
  })
})

describe('字段与姓名', () => {
  const rowOf = (label: string): HTMLElement => screen.getByText(label).parentElement!
  // 行里第一颗按钮是值本身，点它进入编辑。
  const startEdit = (label: string): void => {
    fireEvent.click(within(rowOf(label)).getAllByRole('button')[0]!)
  }

  test('字段保存失败：输入框带着原来输入的字回来；Esc 放弃', async () => {
    api.patch.mockRejectedValueOnce(apiError('E_INTERNAL'))
    mount()
    await notesBox()
    startEdit('组织')
    const input = within(rowOf('组织')).getByRole('textbox')
    fireEvent.change(input, { target: { value: 'ACME' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await within(rowOf('组织')).findByText('未保存')
    const back = within(rowOf('组织')).getByRole('textbox') as HTMLInputElement
    expect(back.value).toBe('ACME')
    expect(api.patch).toHaveBeenCalledTimes(1)

    fireEvent.keyDown(back, { key: 'Escape' })
    expect(within(rowOf('组织')).queryByRole('textbox')).toBeNull()
  })

  test('点开字段没改就切走，回来不冒出「未保存」', async () => {
    const { leave, comeBack } = mount()
    await notesBox()
    startEdit('组织')
    leave()
    comeBack()
    await notesBox()
    expect(within(rowOf('组织')).queryByRole('textbox')).toBeNull()
    expect(screen.queryByText('未保存')).toBeNull()
  })

  test('改了一半切走，回来文字还在并标「未保存」，不抢焦点', async () => {
    const { leave, comeBack } = mount()
    await notesBox()
    startEdit('组织')
    fireEvent.change(within(rowOf('组织')).getByRole('textbox'), { target: { value: 'ACM' } })
    leave()
    comeBack()
    await notesBox()
    const input = within(rowOf('组织')).getByRole('textbox') as HTMLInputElement
    expect(input.value).toBe('ACM')
    expect(within(rowOf('组织')).getByText('未保存')).toBeTruthy()
    expect(document.activeElement).not.toBe(input)
  })

  test('输入法上屏的 Enter 不提交', async () => {
    mount()
    await notesBox()
    startEdit('组织')
    const input = within(rowOf('组织')).getByRole('textbox')
    fireEvent.change(input, { target: { value: 'shanghai' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(api.patch).not.toHaveBeenCalled()
    expect(within(rowOf('组织')).getByRole('textbox')).toBeTruthy()
  })

  test('没改就离开不发请求', async () => {
    mount()
    await notesBox()
    startEdit('常用名')
    fireEvent.blur(within(rowOf('常用名')).getByRole('textbox'))
    expect(within(rowOf('常用名')).queryByRole('textbox')).toBeNull()
    expect(api.patch).not.toHaveBeenCalled()
  })

  test('档案头改名失败：只有档案头出输入框，留着输入的字，可以重试', async () => {
    api.patch.mockRejectedValueOnce(apiError('E_INTERNAL'))
    mount()
    await notesBox()
    fireEvent.click(screen.getAllByRole('button', { name: '张伟' })[0]!)
    const input = screen.getByRole('textbox', { name: '常用名' })
    fireEvent.change(input, { target: { value: '张大伟' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await screen.findByText('未保存')
    expect((screen.getByRole('textbox', { name: '常用名' }) as HTMLInputElement).value).toBe(
      '张大伟'
    )
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(screen.queryByText('未保存')).toBeNull())
    await waitFor(() => expect(screen.getAllByText('张大伟').length).toBeGreaterThan(1))
  })

  test('复制地址：真的写进剪贴板才说已复制，失败就说没成功', async () => {
    const writeText = vi
      .fn()
      .mockRejectedValueOnce(new Error('denied'))
      .mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    mount()
    const copy = async (): Promise<void> => {
      const card = (await screen.findByText('12 封')).parentElement!
      fireEvent.click(within(card).getByRole('button', { name: '更多操作' }))
      fireEvent.click(screen.getByRole('menuitem', { name: '复制地址' }))
    }
    await copy()
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(useToastStore.getState().items[0].variant).toBe('error')
    await copy()
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(2))
    expect(useToastStore.getState().items[1].variant).toBe('success')
    vi.unstubAllGlobals()
  })

  test('主邮箱的菜单里只有「复制地址」，封数带单位', async () => {
    mount()
    await notesBox()
    expect(screen.getByText('12 封')).toBeTruthy()
    const card = screen.getByText('12 封').parentElement!
    fireEvent.click(within(card).getByRole('button', { name: '更多操作' }))
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['复制地址'])
  })
})

describe('读取失败与已合并', () => {
  test('读取失败：说明原因并能重试', async () => {
    api.get.mockRejectedValueOnce(apiError('E_NETWORK'))
    mount(7, true)
    await screen.findByText('这份档案没打开')
    fireEvent.click(screen.getByRole('button', { name: '回到列表' }))
    expect(onBack).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    await notesBox()
  })

  test('单列态还在读取时也能返回列表', () => {
    api.get.mockReturnValue(new Promise(() => {}))
    mount(7, true)
    fireEvent.click(screen.getByRole('button', { name: '回到列表' }))
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  test('人已经不在了：给出返回列表', async () => {
    api.get.mockRejectedValue(apiError('E_CONTACT_NOT_FOUND'))
    mount()
    await screen.findByText('这位联系人已不存在')
    fireEvent.click(screen.getByRole('button', { name: '回到列表' }))
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  test('已合并的记录不当普通档案展示，可以打开保留的那条；动作键不生效', async () => {
    server[7] = detailOf({ merged_into: 8 })
    mount()
    await screen.findByText('这条记录已并入另一位联系人')
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.keyDown(document.body, { key: 'h' })
    expect(actions.onToggleHidden).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '打开保留的记录' }))
    expect(useContactNavigation.getState().targetContactId).toBe(8)
  })

  test('往来邮件、关联事项读取失败不说成「没有」，也不报数字', async () => {
    api.listMails.mockRejectedValue(apiError('E_INTERNAL'))
    api.listMatters.mockRejectedValue(apiError('E_INTERNAL'))
    mount()
    const mails = await screen.findByText('往来邮件没加载出来')
    expect(await screen.findByText('关联事项没加载出来')).toBeTruthy()
    expect(screen.queryByText('没有关联邮件')).toBeNull()
    expect(screen.queryByText('还没有事项挂到 TA 身上')).toBeNull()
    expect(screen.getByText('TA 参与的事项').parentElement!.textContent).toBe('TA 参与的事项')

    api.listMails.mockResolvedValue({ items: [], total: 0, next_cursor: null })
    fireEvent.click(within(mails.parentElement!).getByRole('button', { name: '重新加载' }))
    await screen.findByText('没有关联邮件')
  })

  test('关联事项还没读完时不显示「没有」', async () => {
    api.listMatters.mockReturnValue(new Promise(() => {}))
    mount()
    await notesBox()
    expect(screen.queryByText('还没有事项挂到 TA 身上')).toBeNull()
  })
})

describe('动作键 c / h / m', () => {
  test('写邮件、隐藏、合并都作用于打开的这个人', async () => {
    mount()
    await notesBox()
    fireEvent.keyDown(document.body, { key: 'h' })
    expect(actions.onToggleHidden).toHaveBeenCalledWith(
      expect.objectContaining({ id: 7, hidden_at: null })
    )
    fireEvent.keyDown(document.body, { key: 'm' })
    expect(onMergeRequest).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(document.body, { key: 'c' })
    expect(useComposeNewStore.getState()).toMatchObject({
      open: true,
      prefillTo: 'zhang@example.com'
    })
  })

  test('长按连发、⌘ 组合键、在手记里打字、写新邮件浮窗开着时都不触发', async () => {
    mount()
    const box = await notesBox()
    fireEvent.keyDown(document.body, { key: 'h', repeat: true })
    fireEvent.keyDown(document.body, { key: 'h', metaKey: true })
    fireEvent.keyDown(box, { key: 'h' })
    useComposeNewStore.setState({ open: true })
    fireEvent.keyDown(document.body, { key: 'h' })
    fireEvent.keyDown(document.body, { key: 'm' })
    expect(actions.onToggleHidden).not.toHaveBeenCalled()
    expect(onMergeRequest).not.toHaveBeenCalled()
  })

  test('「更多操作」菜单开着时不触发，菜单里标着键位', async () => {
    mount()
    await notesBox()
    fireEvent.click(screen.getAllByRole('button', { name: '更多操作' })[0]!)
    expect(screen.getByRole('menuitem', { name: /^隐藏/ }).textContent).toContain('H')
    fireEvent.keyDown(document.body, { key: 'h' })
    expect(actions.onToggleHidden).not.toHaveBeenCalled()
  })
})

// 设主邮箱、标曾用、锁定：点下去界面就变，不等服务端；主邮箱和曾用可以撤销。
describe('邮箱与锁定（乐观写入）', () => {
  const twoEmails = (): ContactDetailDto =>
    detailOf({
      emails: [
        {
          address: 'zhang@example.com',
          is_primary: true,
          former_at: null,
          mail_count: 12,
          first_seen_at: null,
          last_seen_at: null
        },
        {
          address: 'zw@old.com',
          is_primary: false,
          former_at: null,
          mail_count: 4,
          first_seen_at: null,
          last_seen_at: null
        }
      ]
    })
  /** 身份信息区的那张邮箱卡（档案头副行也可能显示主邮箱）。 */
  const cardOf = (address: string): HTMLElement =>
    screen.getAllByText(address).find((el) => el.className.includes('font-mono'))!.parentElement!
  const openMenu = (address: string): void => {
    fireEvent.click(within(cardOf(address)).getByRole('button', { name: '更多操作' }))
  }

  test('设为主邮箱：请求没返回就换过来；成功后可撤销，提示写出原来的主邮箱', async () => {
    server[7] = twoEmails()
    let finish!: () => void
    api.setPrimaryEmail.mockImplementationOnce(
      () => new Promise((resolve) => (finish = () => resolve({ primary_email: 'zw@old.com' })))
    )
    api.setPrimaryEmail.mockResolvedValue({ primary_email: 'zhang@example.com' })
    mount()
    await notesBox()
    openMenu('zw@old.com')
    fireEvent.click(screen.getByRole('menuitem', { name: '设为主邮箱' }))
    await waitFor(() => expect(api.setPrimaryEmail).toHaveBeenCalledWith(7, 'zw@old.com'))
    await waitFor(() => expect(within(cardOf('zw@old.com')).queryByText('主邮箱')).toBeTruthy())
    expect(within(cardOf('zhang@example.com')).queryByText('主邮箱')).toBeNull()

    await act(async () => finish())
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    const toast = useToastStore.getState().items[0]!
    expect(toast.action?.kind).toBe('undo')
    expect(toast.detail).toContain('zhang@example.com')
    toast.action!.onClick()
    await waitFor(() =>
      expect(api.setPrimaryEmail).toHaveBeenLastCalledWith(7, 'zhang@example.com')
    )
  })

  test('设为主邮箱失败：退回原来的主邮箱并提示', async () => {
    server[7] = twoEmails()
    api.setPrimaryEmail.mockRejectedValue(apiError('E_NETWORK'))
    mount()
    await notesBox()
    openMenu('zw@old.com')
    fireEvent.click(screen.getByRole('menuitem', { name: '设为主邮箱' }))
    await waitFor(() => expect(useToastStore.getState().items[0]?.variant).toBe('error'))
    expect(within(cardOf('zhang@example.com')).queryByText('主邮箱')).toBeTruthy()
  })

  test('标为曾用：立刻显示「曾用」；撤销时取消曾用标记', async () => {
    server[7] = twoEmails()
    api.setEmailFormer.mockImplementationOnce(() => new Promise(() => {}))
    mount()
    await notesBox()
    openMenu('zw@old.com')
    fireEvent.click(screen.getByRole('menuitem', { name: '标为曾用' }))
    await waitFor(() => expect(within(cardOf('zw@old.com')).queryByText('曾用')).toBeTruthy())
    await waitFor(() => expect(api.setEmailFormer).toHaveBeenCalledWith(7, 'zw@old.com', true))
  })

  test('标为曾用成功后撤销 = 反向调同一个接口', async () => {
    server[7] = twoEmails()
    api.setEmailFormer.mockResolvedValue({ email: 'zw@old.com', former: true })
    mount()
    await notesBox()
    openMenu('zw@old.com')
    fireEvent.click(screen.getByRole('menuitem', { name: '标为曾用' }))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    useToastStore.getState().items[0]!.action!.onClick()
    await waitFor(() => expect(api.setEmailFormer).toHaveBeenLastCalledWith(7, 'zw@old.com', false))
  })

  test('锁定字段：请求没返回就显示已锁定', async () => {
    api.setLock.mockImplementation(() => new Promise(() => {}))
    mount()
    await notesBox()
    const row = screen.getByText('组织').closest('div')!
    fireEvent.click(within(row).getByRole('button', { name: /未锁定/ }))
    await waitFor(() => expect(api.setLock).toHaveBeenCalledWith(7, 'organization', true))
    await waitFor(() => expect(within(row).getByRole('button', { name: /已锁定/ })).toBeTruthy())
  })
})

describe('返回上一个人', () => {
  beforeEach(() => {
    const w = window as unknown as { electron?: unknown }
    w.electron = { process: { platform: 'darwin' } }
    useContactNavigation.setState({ trail: [] })
  })
  afterEach(() => {
    delete (window as unknown as { electron?: unknown }).electron
    useContactNavigation.setState({ trail: [] })
  })

  test('从关系卡跳过来：档案头写着回到谁，点它回去', async () => {
    useContactNavigation.setState({ trail: [{ from: 8, to: 7 }] })
    mount()
    const back = await screen.findByRole('button', { name: '返回李娜' })
    fireEvent.click(back)
    expect(useContactNavigation.getState().targetContactId).toBe(8)
    expect(useContactNavigation.getState().trail).toEqual([])
  })

  test('⌘[ 和 ⌥← 同样回去；在输入框里不抢', async () => {
    useContactNavigation.setState({ trail: [{ from: 8, to: 7 }] })
    mount()
    const box = await notesBox()
    await screen.findByRole('button', { name: '返回李娜' })
    fireEvent.keyDown(box, { key: 'ArrowLeft', altKey: true })
    expect(useContactNavigation.getState().targetContactId).toBeNull()
    fireEvent.keyDown(document.body, { key: '[', metaKey: true })
    expect(useContactNavigation.getState().targetContactId).toBe(8)
  })

  test('焦点在弹窗里时 ⌘[ 不往回跳；⌘K 里的「回到上一个人」照样能用', async () => {
    useContactNavigation.setState({ trail: [{ from: 8, to: 7 }] })
    mount()
    await screen.findByRole('button', { name: '返回李娜' })
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    const button = document.createElement('button')
    dialog.appendChild(button)
    document.body.appendChild(dialog)
    button.focus()
    fireEvent.keyDown(button, { key: '[', metaKey: true })
    expect(useContactNavigation.getState().targetContactId).toBeNull()
    dialog.remove()
    const command = useCommandContext
      .getState()
      .registrations.flatMap((r) => r.commands)
      .find((c) => c.shortcut === 'contactsBack')
    expect(command).toBeDefined()
    act(() => void command!.run())
    expect(useContactNavigation.getState().targetContactId).toBe(8)
  })

  test('不是从关系卡过来的（路径最后一站不是这个人）就不显示', async () => {
    useContactNavigation.setState({ trail: [{ from: 8, to: 9 }] })
    mount()
    await notesBox()
    expect(screen.queryByRole('button', { name: /^返回/ })).toBeNull()
  })
})

test('⌘K 里有这个人的动作，单键动作带着同一个键', async () => {
  mount()
  await notesBox()
  const group = useCommandContext.getState().registrations.find((r) => r.key.startsWith('contact:'))
  expect(group?.title).toBe(i18n.t('palette.context.contact', { name: '张伟' }))
  const shortcuts = Object.fromEntries(group!.commands.map((c) => [c.id, c.shortcut]))
  expect(shortcuts).toMatchObject({
    compose: 'contactsCompose',
    hide: 'contactsHide',
    toggleLock: undefined
  })
  const lock = group!.commands.find((c) => c.id === 'toggleLock')!
  act(() => void lock.run())
  await waitFor(() => expect(api.setLock).toHaveBeenCalledWith(7, 'display_name', true))
})

test('档案头统计行与加载骨架共用同一套行高', async () => {
  const { DOSSIER_STATS_CLASS } = await import('@shared/components/contacts/dossierHead')
  mount()
  await notesBox()
  const tokens = DOSSIER_STATS_CLASS.split(' ')
  const stats = Array.from(document.querySelectorAll<HTMLElement>('div')).find((el) =>
    tokens.every((token) => el.classList.contains(token))
  )
  expect(stats?.textContent).toMatch(/往来/)
})
