// @vitest-environment happy-dom
// 设置 →「手机」：各种读取结果各显示什么；添加手机的每一步跟着后端的状态走；
// 允许、不允许、改名、断开和两项设置各发出什么请求。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import type { PhoneDto, PhoneInviteDto, PhonesData } from '@shared/api/phones'
import i18n from '@shared/i18n'

const { api, navigate, openExternalUrl, toastFailure, toastInfo, toastSuccess } = vi.hoisted(
  () => ({
    api: {
      getPhones: vi.fn(),
      createInvite: vi.fn(),
      closeInvite: vi.fn(),
      answerInvite: vi.fn(),
      renamePhone: vi.fn(),
      disconnectPhone: vi.fn(),
      updatePhoneSettings: vi.fn(),
      testRelay: vi.fn()
    },
    navigate: vi.fn(),
    openExternalUrl: vi.fn(),
    toastFailure: vi.fn(),
    toastInfo: vi.fn(),
    toastSuccess: vi.fn()
  })
)
vi.mock('@shared/api/phones', () => api)
vi.mock('@shared/ipc/client', async (original) => ({
  ...(await original<typeof import('@shared/ipc/client')>()),
  openExternalUrl
}))
vi.mock('@shared/lib/toastFailure', () => ({ toastFailure }))
vi.mock('@shared/state/toast', async (original) => ({
  ...(await original<typeof import('@shared/state/toast')>()),
  toastInfo,
  toastSuccess
}))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigate
}))

const { PhonePage } = await import('@shared/components/settings/phone/PhonePage')

await i18n.changeLanguage('zh-CN')

const LINK = 'mailagent://pair?id=sample&code=sample'
const phone = (over: Partial<PhoneDto> = {}): PhoneDto => ({
  id: 'a',
  name: '我的 iPhone',
  model: 'iPhone 15 Pro',
  added_at: 1,
  last_seen_at: 1,
  connection: 'direct',
  delay_ms: 15,
  ...over
})
const invite = (over: Partial<PhoneInviteDto> = {}): PhoneInviteDto => ({
  state: 'waiting',
  expires_in: 120,
  name: '',
  model: '',
  digits: '',
  phone_id: null,
  ...over
})
const ASKING = invite({
  state: 'asking',
  name: 'iPhone 15 Pro',
  model: 'iPhone 15 Pro',
  digits: '482160'
})

/** 假后端手里的状态，改它就等于后端变了。 */
let server: PhonesData
const failure = (code: string): Error => Object.assign(new Error('raw text'), { code })

beforeEach(() => {
  server = {
    supported: true,
    error_code: null,
    relay_connected: null,
    phones: [],
    invite: null,
    settings: { relay: '', keep_awake: true }
  }
  const set = (over: Partial<PhonesData>): PhonesData => (server = { ...server, ...over })
  api.getPhones.mockImplementation(async () => server)
  api.createInvite.mockImplementation(async () => {
    set({ invite: invite() })
    return { url: LINK, qr: { size: 33, path: 'M0 0h1v1h-1z' }, expires_in: 120 }
  })
  api.closeInvite.mockImplementation(async () => set({ invite: null }))
  api.answerInvite.mockImplementation(async (allow: boolean) =>
    allow
      ? set({
          invite: { ...ASKING, state: 'allowed', phone_id: 'n' },
          phones: [...server.phones, phone({ id: 'n', name: 'iPhone 15 Pro' })]
        })
      : set({ invite: { ...ASKING, state: 'denied' } })
  )
  api.renamePhone.mockImplementation(async (id: string, name: string) =>
    set({ phones: server.phones.map((p) => (p.id === id ? { ...p, name } : p)) })
  )
  api.disconnectPhone.mockImplementation(async (id: string) =>
    set({ phones: server.phones.filter((p) => p.id !== id) })
  )
  api.updatePhoneSettings.mockImplementation(async (patch: object) =>
    set({ settings: { ...server.settings, ...patch } })
  )
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

let client: QueryClient
function show(): ReturnType<typeof render> {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <PhonePage />
    </QueryClientProvider>
  )
}
/** 后端变了之后，等不及一秒一次的轮询，直接再读一次。 */
async function serverSays(over: Partial<PhonesData>): Promise<void> {
  server = { ...server, ...over }
  await client.refetchQueries()
}
const button = (name: string | RegExp): Promise<HTMLElement> =>
  screen.findByRole('button', { name })
const dialog = (name: string | RegExp): Promise<HTMLElement> =>
  screen.findByRole('dialog', { name })

async function openAdd(): Promise<void> {
  fireEvent.click(await button('添加手机'))
  await screen.findByText(/后失效，只能用一次/)
}

describe('页面', () => {
  test('没有手机：只有一个添加按钮，但中继可以先设好', async () => {
    show()
    expect(await screen.findByText('还没有连上手机')).toBeTruthy()
    expect(screen.queryByText('已连上的手机')).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
    expect(await button('高级')).toBeTruthy()
  })

  test('还没装 App：空页面和弹窗里都能打开官网的安装页', async () => {
    show()
    fireEvent.click(await button('去装 iPhone 版'))
    await openAdd()
    fireEvent.click(
      within(await dialog('添加手机')).getByRole('button', { name: '去装 iPhone 版' })
    )
    expect(openExternalUrl.mock.calls).toEqual([
      ['https://mailagent.chenge.ink/101/phone/'],
      ['https://mailagent.chenge.ink/101/phone/']
    ])
  })

  test('在线、经中继、离线分别写明', async () => {
    server.phones = [
      phone(),
      phone({ id: 'b', name: '备用机', connection: 'relay' }),
      phone({ id: 'c', name: '旧手机', connection: null, last_seen_at: Date.now() / 1000 - 7200 })
    ]
    show()
    expect(await screen.findByText(/在线，直接连接/)).toBeTruthy()
    expect(screen.getByText(/在线，经中继连接/)).toBeTruthy()
    expect(screen.getByText(/上次在线：2\s?小时前/)).toBeTruthy()
  })

  test('没读出来时说明原因，不当成没有手机', async () => {
    api.getPhones.mockRejectedValue(failure('E_NETWORK'))
    show()
    expect(await screen.findByText('没读到手机列表')).toBeTruthy()
    expect(screen.queryByText('还没有连上手机')).toBeNull()
    expect(screen.queryByText(/raw text/)).toBeNull()
  })

  test('Intel Mac：不能添加，给出远程访问的入口', async () => {
    server.supported = false
    show()
    fireEvent.click(await button('打开「远程访问」'))
    expect(navigate).toHaveBeenCalledWith({
      to: '/settings',
      search: { tab: 'realtime', section: 'remote' }
    })
    expect(screen.queryByRole('button', { name: '添加手机' })).toBeNull()
  })

  test('Windows 上没有不休眠的开关', async () => {
    server.phones = [phone()]
    server.settings.keep_awake = null
    show()
    await screen.findByText('已连上的手机')
    expect(screen.queryByRole('switch')).toBeNull()
  })

  test('连接密钥读不出来时写明怎么办', async () => {
    server.phones = [phone({ connection: null })]
    server.error_code = 'E_PHONE_IDENTITY'
    show()
    expect(await screen.findByText('读不出这台电脑的连接密钥')).toBeTruthy()
  })

  test('连不上中继：过几秒还没连上才提醒', async () => {
    server.phones = [phone()]
    server.relay_connected = false
    show()
    await screen.findByText('已连上的手机')
    expect(screen.queryByText('连不上中继服务器')).toBeNull()
    expect(await screen.findByText('连不上中继服务器', {}, { timeout: 4500 })).toBeTruthy()
  }, 8000)

  test('中继马上又连上了：不提醒', async () => {
    server.phones = [phone()]
    server.relay_connected = false
    api.getPhones.mockImplementation(async () => {
      await new Promise((done) => setTimeout(done, 100))
      return server
    })
    show()
    await screen.findByText('已连上的手机')
    server = { ...server, relay_connected: true }
    await expect(screen.findByText('连不上中继服务器', {}, { timeout: 3500 })).rejects.toThrow()
  }, 8000)
})

describe('添加手机', () => {
  test('扫码、核对、允许、起名字', async () => {
    show()
    await openAdd()
    expect(screen.getByRole('img', { name: '配对二维码' })).toBeTruthy()

    await serverSays({ invite: ASKING })
    const ask = await dialog('允许这台手机连接？')
    expect(within(ask).getByText('48 21 60')).toBeTruthy()
    expect(within(ask).getByText(/「iPhone 15 Pro」想连接这台电脑/)).toBeTruthy()
    // 误按回车不会放一台手机进来。
    expect(document.activeElement?.textContent).toBe('不允许')

    fireEvent.click(await button('数字一样，允许'))
    await dialog('手机连上了')
    expect(api.answerInvite).toHaveBeenCalledWith(true, '482160')
    const name = screen.getByLabelText('给这台手机起个名字') as HTMLInputElement
    expect(name.value).toBe('iPhone 15 Pro')
    expect(document.activeElement).toBe(name)

    fireEvent.change(name, { target: { value: ' 随身的 ' } })
    fireEvent.keyDown(name, { key: 'Enter', keyCode: 229 })
    expect(api.renamePhone).not.toHaveBeenCalled()
    fireEvent.keyDown(name, { key: 'Enter' })
    await waitFor(() => expect(api.renamePhone).toHaveBeenCalledWith('n', '随身的'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByText('随身的')).toBeTruthy()
    expect(api.closeInvite).toHaveBeenCalled()
    // 空页面的那个按钮已经没了，焦点到列表上的「添加手机」。
    await waitFor(() => expect(document.activeElement?.textContent).toBe('添加手机'))
  })

  test('不允许：把数字一起发回去，关掉弹窗', async () => {
    show()
    await openAdd()
    await serverSays({ invite: ASKING })
    fireEvent.click(await button('不允许'))
    await waitFor(() => expect(toastInfo).toHaveBeenCalledWith('没有允许这台手机连接'))
    expect(api.answerInvite).toHaveBeenCalledWith(false, '482160')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByText('还没有连上手机')).toBeTruthy()
    await waitFor(() => expect(document.activeElement?.textContent).toBe('添加手机'))
  })

  test.each([
    ['expired', '二维码失效了'],
    ['cancelled', '手机那边取消了']
  ] as const)('%s：说明原因，换一个新的就能接着扫', async (state, title) => {
    show()
    await openAdd()
    await serverSays({ invite: invite({ state, expires_in: 0 }) })
    expect(await screen.findByText(title)).toBeTruthy()
    fireEvent.click(await button('换一个新的'))
    expect(await screen.findByText(/后失效，只能用一次/)).toBeTruthy()
    expect(api.createInvite).toHaveBeenCalledTimes(2)
  })

  test('点允许时手机刚好取消：不报错，换成取消的说明', async () => {
    show()
    await openAdd()
    await serverSays({ invite: ASKING })
    api.answerInvite.mockImplementation(async () => {
      server = { ...server, invite: { ...ASKING, state: 'cancelled' } }
      throw failure('E_INVALID_STATE')
    })
    fireEvent.click(await button('数字一样，允许'))
    expect(await screen.findByText('手机那边取消了')).toBeTruthy()
    expect(toastFailure).not.toHaveBeenCalled()
  })

  test('连不上中继时生成不了二维码：就地说明，可以重试', async () => {
    api.createInvite.mockRejectedValueOnce(failure('E_RELAY_UNREACHABLE'))
    show()
    fireEvent.click(await button('添加手机'))
    expect(await screen.findByText(/连不上中继服务器。先检查这台电脑的网络/)).toBeTruthy()
    fireEvent.click(await button('重试'))
    expect(await screen.findByText(/后失效，只能用一次/)).toBeTruthy()
  })

  test('关掉弹窗或离开这一页，二维码都作废', async () => {
    const page = show()
    await openAdd()
    fireEvent.click(await button('关闭'))
    await waitFor(() => expect(api.closeInvite).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await openAdd()
    page.unmount()
    expect(api.closeInvite).toHaveBeenCalledTimes(2)
  })

  test('复制的是配对链接', async () => {
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    show()
    await openAdd()
    fireEvent.click(await button('复制配对链接'))
    expect(writeText).toHaveBeenCalledWith(LINK)
  })
})

describe('手机列表', () => {
  beforeEach(() => {
    server.phones = [phone()]
  })

  test('改名：回车保存，Esc 还原，名字没变或清空了都不发请求', async () => {
    show()
    const edit = async (value: string, key: string): Promise<void> => {
      fireEvent.click(await button(/改名/))
      const input = screen.getByLabelText('手机的名字')
      expect(document.activeElement).toBe(input)
      fireEvent.change(input, { target: { value } })
      // 按键要拦下来，不然焦点到了「改名」按钮上，这次回车会再按一下它。
      expect(fireEvent.keyDown(input, { key })).toBe(false)
      await waitFor(() => expect(screen.queryByLabelText('手机的名字')).toBeNull())
    }
    await edit('不要的名字', 'Escape')
    await edit('', 'Enter')
    await edit('我的 iPhone', 'Enter')
    expect(api.renamePhone).not.toHaveBeenCalled()
    expect(screen.getByText('我的 iPhone')).toBeTruthy()
    await edit('新名字', 'Enter')
    await waitFor(() => expect(api.renamePhone).toHaveBeenCalledWith('a', '新名字'))
    expect(api.renamePhone).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('新名字')).toBeTruthy()
  })

  test('改名失败：恢复原名并说明', async () => {
    api.renamePhone.mockRejectedValue(failure('E_NETWORK'))
    show()
    fireEvent.click(await button(/改名/))
    const input = screen.getByLabelText('手机的名字')
    fireEvent.change(input, { target: { value: '新名字' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(toastFailure).toHaveBeenCalled())
    expect(await screen.findByText('我的 iPhone')).toBeTruthy()
  })

  test('断开：确认之后才发请求', async () => {
    show()
    fireEvent.click(await button('断开「我的 iPhone」'))
    const ask = await screen.findByRole('alertdialog', { name: '断开「我的 iPhone」？' })
    expect(document.activeElement?.textContent).toBe('取消')
    expect(api.disconnectPhone).not.toHaveBeenCalled()
    fireEvent.click(within(ask).getByRole('button', { name: '断开这台手机' }))
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('已断开「我的 iPhone」'))
    expect(api.disconnectPhone).toHaveBeenCalledWith('a')
    expect(await screen.findByText('还没有连上手机')).toBeTruthy()
    await waitFor(() => expect(document.activeElement?.textContent).toBe('添加手机'))
  })

  test('不休眠：拨动就存，失败退回原状', async () => {
    show()
    const toggle = await screen.findByRole('switch', { name: '接着电源时，不让这台 Mac 休眠' })
    fireEvent.click(toggle)
    await waitFor(() => expect(api.updatePhoneSettings).toHaveBeenCalledWith({ keep_awake: false }))
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'))
    api.updatePhoneSettings.mockRejectedValue(failure('E_NETWORK'))
    fireEvent.click(toggle)
    await waitFor(() => expect(toastFailure).toHaveBeenCalled())
    expect(toggle.getAttribute('aria-checked')).toBe('false')
  })
})

describe('中继', () => {
  beforeEach(() => {
    server.settings.relay = 'https://relay.example.com'
  })

  async function addressField(): Promise<HTMLInputElement> {
    fireEvent.click(await button('高级'))
    return (await screen.findByLabelText('服务器地址')) as HTMLInputElement
  }

  test('不是 https 地址不保存，改对了才存', async () => {
    show()
    const input = await addressField()
    expect(input.value).toBe('https://relay.example.com')
    fireEvent.change(input, { target: { value: 'relay.example.org' } })
    fireEvent.blur(input)
    expect(await screen.findByText('地址要以 https:// 开头')).toBeTruthy()
    expect(api.updatePhoneSettings).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: 'https://relay.example.org' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() =>
      expect(api.updatePhoneSettings).toHaveBeenCalledWith({ relay: 'https://relay.example.org' })
    )
  })

  test('清空后离开，恢复成现在用的地址', async () => {
    show()
    const input = await addressField()
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)
    expect(input.value).toBe('https://relay.example.com')
    expect(api.updatePhoneSettings).not.toHaveBeenCalled()
  })

  test.each([
    [true, '能连上'],
    [false, '连不上，检查地址和服务器']
  ])('测试连接：%s', async (reachable, text) => {
    api.testRelay.mockResolvedValue({ reachable })
    show()
    await addressField()
    fireEvent.click(await button('测试连接'))
    expect(await screen.findByText(text)).toBeTruthy()
    expect(api.testRelay.mock.calls[0][0]).toBe('https://relay.example.com')
  })
})
