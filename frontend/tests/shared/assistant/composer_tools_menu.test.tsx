// @vitest-environment happy-dom
//
// ComposerToolsMenu — composer 的滑块菜单（task 08-05 WP-13）。
//
// 覆盖的契约（每条都是「改错了用户会中招」的那种）：
//   1. **未展开不打请求**：技能列表的 query 由菜单 open 门控 —— 一条常驻在工具条上的 hook
//      为了一个「N/M」数字在每个 chat 面首帧打一发请求，正是 ConnectorQuickPanel 当初写在案
//      的那条纪律（那边是 per-connector 的 tools 请求）。
//   2. **技能开关写穿后端**：`setSkillEnabled` + invalidate `qk.skills()`（与设置页同一个缓存
//      键 → 两处即时同步），且 toast 说清「约 15s 内生效」（gateway /chat/config 的 TTL）。
//      不可用的技能（KOS 凭证缺失等）开关灰掉 —— 打开一个注册不了工具的东西是纯误导。
//   3. **响应式二级形态（方案 C）**：量出来的可用宽度够 → 一二级**并排**（flyout），不够 →
//      替换式（收编前的行为，零回归）。判据是宽度**不是 variant**（chip 同时出现在 320px
//      侧栏与 704px agent 面，按 variant 分叉必然错一边）。
//      🔴 并排形态下**点二级不能把一级关掉** —— 计划书 §5 风险 10 记的第一个坑。本实现没有
//      portal（二级是同一子树里的绝对定位兄弟），所以单 ref `contains` 仍是对的判据；这条
//      测试就是钉住「将来若改 portal，必须同时换判据」。
//   4. **深链**「AI 设置…」跳设置-AI。
//
// connector 那一侧（显隐三态 / 开关写穿 / 常驻强调点 / 二级退场时序）在
// ConnectorQuickPanel.test.tsx 里测，那份文件的入口已随本包从「+」改成滑块。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'

import type { ConnectorSummary, SkillSummary } from '../../../src/shared/api/types'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

// t 恒返 key（断言按 key 走），插值参数查 mock.calls（ConnectorQuickPanel.test 同款手法）。
const { tMock } = vi.hoisted(() => ({
  tMock: vi.fn((key: string, _opts?: Record<string, unknown>) => key)
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: tMock, i18n: { language: 'zh-CN' } })
}))

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn()
}))
vi.mock('@shared/state/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/state/toast')>()),
  toastError,
  toastSuccess
}))

const { navigateMock } = vi.hoisted(() => ({ navigateMock: vi.fn() }))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
  useRouter: () => ({ navigate: navigateMock })
}))

const { flagFetch } = vi.hoisted(() => ({ flagFetch: vi.fn<() => Promise<boolean>>() }))
vi.mock('@shared/components/settings/custom-ai/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/components/settings/custom-ai/shared')>()),
  fetchConnectorToolsEnabled: flagFetch
}))

const { connectorApi, chatApi } = vi.hoisted(() => ({
  chatApi: {
    listSkills: vi.fn<() => Promise<SkillSummary[]>>(),
    setSkillEnabled: vi.fn<(name: string, enabled: boolean) => Promise<void>>()
  },
  connectorApi: { list: vi.fn<() => Promise<ConnectorSummary[]>>() }
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ connector: connectorApi, chat: chatApi })
}))

// 「＋」那一面要读线程能不能加附件；这里不搭 runtime，直接给。
const { thread } = vi.hoisted(() => ({ thread: { attachments: true } }))
vi.mock('@assistant-ui/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@assistant-ui/react')>()),
  useAuiState: (select: (s: unknown) => unknown) =>
    select({ thread: { capabilities: { attachments: thread.attachments } } })
}))

import { ComposerToolsMenu } from '../../../src/shared/assistant/components/ComposerToolsMenu'
import {
  TOOLS_FLYOUT_LEFT,
  TOOLS_FLYOUT_MIN_ROOM,
  TOOLS_MENU_W,
  TOOLS_PANEL_W,
  toolsFlyoutFits
} from '../../../src/shared/assistant/components/composerToolsMenu.lib'

// ─── fixtures ───────────────────────────────────────────────────────────────

function skill(partial: Partial<SkillSummary> & { name: string }): SkillSummary {
  return {
    name: partial.name,
    title: partial.title ?? partial.name,
    description: partial.description ?? '',
    defaultEnabled: partial.defaultEnabled ?? false,
    enabled: partial.enabled ?? false,
    overridden: partial.overridden ?? false,
    sourceType: partial.sourceType ?? 'builtin',
    available: partial.available ?? true,
    unavailableReason: partial.unavailableReason ?? null,
    toolCount: partial.toolCount ?? 2,
    scopes: partial.scopes ?? [],
    // 三个都只对「装出来的」skill 有意义（sourceType 默认 builtin）：内建 skill 没有安装目录、
    // 不参与信任态、也没有安装错误 —— 全 null 就是内建行的真实形状。
    installDir: partial.installDir ?? null,
    trustState: partial.trustState ?? null,
    lastError: partial.lastError ?? null
  }
}

const SKILLS: SkillSummary[] = [
  skill({ name: 'email', title: 'Email', enabled: true }),
  skill({
    name: 'kos',
    title: 'KOS',
    enabled: false,
    available: false,
    unavailableReason: 'no creds'
  })
]

const NOTION: ConnectorSummary = {
  connector_id: 'notion',
  display_name: 'Notion',
  status: 'connected',
  enabled: true,
  preprocess_enabled: false,
  scopes: null,
  last_error: null,
  last_synced_at: null,
  credential: null,
  flow: null,
  server_url: 'https://mcp.notion.test/mcp',
  transport: 'streamable_http',
  // Notion 是**直连轨**（自建 MCP 打官方端点）→ 行侧既成事实 source='custom_mcp'；
  // 它与目录 track='direct' 相符，所以没有「已被取代」（superseded 只在行=composio/目录=direct 时为真）。
  source: 'custom_mcp',
  superseded_by_catalog: false
}

const TOOLS_LABEL = 'chat.tools.label'
const SKILLS_ITEM = 'chat.tools.skills'
const CONNECTORS_ITEM = 'chat.connectors.label'

/** 走 flyout 的门槛 = 208(一级) + 6(间隙) + 268(二级) + 12(边距) = 494（composerToolsMenu.lib）。 */
function stubWidth(room: number): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    right: room,
    top: 0,
    bottom: 0,
    width: room,
    height: 0,
    x: 0,
    y: 0,
    toJSON: () => ({})
  } as DOMRect)
}

/** 🔴 必须包一层 `<form>`：组件量的是 composer 容器（两个 composer 的 ComposerPrimitive.Root
 *  都是 form）到弹层左锚点之间还剩多少宽度。 */
function renderMenu(variant: 'icon' | 'chip' = 'icon') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement('form', null, createElement(ComposerToolsMenu, { variant }))
    )
  )
}

async function openMenu(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: TOOLS_LABEL }))
  await screen.findByRole('menu', { name: TOOLS_LABEL })
}

beforeEach(() => {
  flagFetch.mockResolvedValue(true)
  connectorApi.list.mockResolvedValue([NOTION])
  chatApi.listSkills.mockResolvedValue(SKILLS)
  chatApi.setSkillEnabled.mockResolvedValue(undefined)
  if (!('ResizeObserver' in globalThis)) {
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  }
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  __resetToastStore()
})

describe('toolsFlyoutFits — 门槛算式', () => {
  test('量不到（0）→ 替换式；刚好够 → flyout', () => {
    expect(TOOLS_FLYOUT_MIN_ROOM).toBe(494)
    expect(toolsFlyoutFits(0)).toBe(false)
    expect(toolsFlyoutFits(TOOLS_FLYOUT_MIN_ROOM - 1)).toBe(false)
    expect(toolsFlyoutFits(TOOLS_FLYOUT_MIN_ROOM)).toBe(true)
    // 真实场地：320/400/448 三档窄面走替换式，704（agent 面 thread max-width）走 flyout。
    expect([320, 400, 448].map(toolsFlyoutFits)).toEqual([false, false, false])
    expect(toolsFlyoutFits(704)).toBe(true)
  })
})

// 🔴 计数闸（08-05 WP-13 复核补）。滑块的触发器**一挂载就在工具条上**，所以这个组件里的每一条
// query 都必须在 `open` 门后面 —— 漏一条 = 每渲染一次 composer 就多打一发 loopback 请求。
// 首版漏了 connector 那两发（`useConnectorQuickRows()` 无参调用 = 无条件拉取），实测
// `composer_plus_menu.test.tsx` 一轮往 serve-api 发 7 次 `/api/chat/config`，而同一个菜单里的
// skill 摘要（`enabled: open`）只发 1 次 —— 自相矛盾正是被抓住的地方。本组三条断言覆盖全部
// 三条查询；把 `useConnectorQuickRows(open)` 改回无参即必红（mutation 已自验）。
describe('ComposerToolsMenu — 未展开不打请求（三条查询全在门后）', () => {
  test('🔴 菜单没开 → flag / connector list / listSkills 一发都不打', async () => {
    renderMenu()
    await screen.findByRole('button', { name: TOOLS_LABEL })
    // 放行几轮宏/微任务：漏门的 query 是在挂载 effect 里起跑的，这里要给它足够机会跑出来，
    // 否则「没打请求」可能只是断言太早。
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(flagFetch).not.toHaveBeenCalled()
    expect(connectorApi.list).not.toHaveBeenCalled()
    expect(chatApi.listSkills).not.toHaveBeenCalled()
  })

  test('打开 → 三条各拉一次，N/M 摘要就位', async () => {
    renderMenu()
    await openMenu()
    await waitFor(() => expect(chatApi.listSkills).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(flagFetch).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(connectorApi.list).toHaveBeenCalledTimes(1))
    // 摘要 = 已启用且可用 / 总数（SKILLS 里 email 开着可用、kos 关着且不可用）。
    await waitFor(() =>
      expect(tMock).toHaveBeenCalledWith('chat.tools.summary', { enabled: 1, total: 2 })
    )
  })

  test('关掉再打开 → staleTime 内走缓存，不重复拉', async () => {
    renderMenu()
    await openMenu()
    await waitFor(() => expect(connectorApi.list).toHaveBeenCalledTimes(1))
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu', { name: TOOLS_LABEL })).toBeNull())
    await openMenu()
    await waitFor(() => expect(chatApi.listSkills).toHaveBeenCalledTimes(1))
    expect(flagFetch).toHaveBeenCalledTimes(1)
    expect(connectorApi.list).toHaveBeenCalledTimes(1)
  })
})

describe('ComposerToolsMenu — 技能二级', () => {
  test('点「技能」→ 行 + 开关；toggle 写穿 setSkillEnabled 并说清 15s TTL', async () => {
    renderMenu()
    await openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: SKILLS_ITEM }))
    const sw = await screen.findByRole('switch', { name: 'settings.skills.enabled · Email' })
    fireEvent.click(sw)
    await waitFor(() => expect(chatApi.setSkillEnabled).toHaveBeenCalledWith('email', false))
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(
        'chat.tools.skillSaved',
        'chat.tools.skillSavedDetail'
      )
    )
    // invalidate 生效 = 列表被重新拉了一次（与设置页同一个 queryKey）。
    await waitFor(() => expect(chatApi.listSkills).toHaveBeenCalledTimes(2))
  })

  test('不可用的技能 → 开关禁用（开了也注册不了工具）', async () => {
    renderMenu()
    await openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: SKILLS_ITEM }))
    const sw = (await screen.findByRole('switch', {
      name: 'settings.skills.enabled · KOS'
    })) as HTMLButtonElement
    expect(sw.disabled).toBe(true)
    // 原因说人话，后端原文只在「复制详情」里。
    expect(screen.getByText('settings.skills.problem.unavailableUnknown')).toBeTruthy()
    expect(screen.queryByText(/no creds/)).toBeNull()
    expect(screen.getByRole('button', { name: 'common.copyDetails' })).toBeTruthy()
  })

  test('点了立即变；保存失败回到原来的位置，提示说哪个没切换成，不谎报成功', async () => {
    let fail: (err: Error) => void = () => {}
    chatApi.setSkillEnabled.mockImplementation(
      () => new Promise<void>((_resolve, reject) => (fail = reject))
    )
    renderMenu()
    await openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: SKILLS_ITEM }))
    const sw = await screen.findByRole('switch', { name: 'settings.skills.enabled · Email' })
    fireEvent.click(sw)
    // 和设置页一样：不等服务端，开关当场翻过去，也不在保存期间禁用。
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'))
    expect((sw as HTMLButtonElement).disabled).toBe(false)

    await act(async () => fail(new Error('boom')))
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'))
    const [toast] = useToastStore.getState().items
    expect(toast).toMatchObject({ variant: 'error', title: 'settings.toggleFailed' })
    // 原始报错不进提示正文。
    expect(JSON.stringify(toast)).not.toContain('"boom"')
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  test('拨完开关后的那次重读失败 → 列表留着，不整块换成失败态', async () => {
    renderMenu()
    await openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: SKILLS_ITEM }))
    const sw = await screen.findByRole('switch', { name: 'settings.skills.enabled · Email' })
    chatApi.listSkills.mockRejectedValue(new Error('E_NETWORK'))
    const reads = chatApi.listSkills.mock.calls.length
    fireEvent.click(sw)
    await waitFor(() => expect(chatApi.listSkills.mock.calls.length).toBeGreaterThan(reads))
    await act(async () => {})
    expect(screen.queryByText('chat.tools.skillsLoadError')).toBeNull()
    expect(screen.getByRole('switch', { name: 'settings.skills.enabled · Email' })).toBeTruthy()
  })

  test('技能列表读失败 → 说没加载出来并能重试，不说「没有技能」', async () => {
    // 一级的 N/M 摘要先读一次，展开二级时失败的查询还会再读一次，所以两次都要失败。
    chatApi.listSkills.mockRejectedValue(new Error('E_NETWORK'))
    renderMenu()
    await openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: SKILLS_ITEM }))
    expect(await screen.findByText('chat.tools.skillsLoadError')).toBeTruthy()
    expect(screen.queryByText('chat.tools.skillsEmpty')).toBeNull()
    chatApi.listSkills.mockResolvedValue(SKILLS)
    fireEvent.click(screen.getByRole('button', { name: 'common.reload' }))
    expect(
      await screen.findByRole('switch', { name: 'settings.skills.enabled · Email' })
    ).toBeTruthy()
  })
})

describe('ComposerToolsMenu — 响应式二级形态（方案 C）', () => {
  test('窄面（可用宽 < 494）→ 替换式：一级被换掉，顶上有返回钮', async () => {
    stubWidth(320)
    renderMenu()
    await openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: SKILLS_ITEM }))
    // 同一个壳换内容：一级的菜单项没了，壳变成 dialog。
    await waitFor(() => expect(screen.queryByRole('menu', { name: TOOLS_LABEL })).toBeNull())
    expect(screen.getByRole('dialog', { name: SKILLS_ITEM })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'chat.composer.back' })).toBeTruthy()
    // 返回回一级（仍在同一颗触发器上，不是关掉重开）。
    fireEvent.click(screen.getByRole('button', { name: 'chat.composer.back' }))
    expect(screen.getByRole('menu', { name: TOOLS_LABEL })).toBeTruthy()
  })

  test('键盘：焦点进菜单，→ 进二级（焦点到返回钮），← 回一级', async () => {
    stubWidth(320)
    renderMenu()
    await openMenu()
    const skills = await screen.findByRole('menuitem', { name: SKILLS_ITEM })
    await waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('menuitem'))
    skills.focus()
    fireEvent.keyDown(skills, { key: 'ArrowRight' })
    const back = await screen.findByRole('button', { name: 'chat.composer.back' })
    await waitFor(() => expect(document.activeElement).toBe(back))
    fireEvent.keyDown(back, { key: 'ArrowLeft' })
    expect(screen.getByRole('menu', { name: TOOLS_LABEL })).toBeTruthy()
  })

  test('宽面（可用宽 ≥ 494）→ flyout：一二级并排，且没有返回钮', async () => {
    stubWidth(800)
    renderMenu()
    await openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: SKILLS_ITEM }))
    const flyout = await screen.findByRole('dialog', { name: SKILLS_ITEM })
    // 一级仍在屏幕上（这就是「并排」的可观测签名）。
    const root = screen.getByRole('menu', { name: TOOLS_LABEL })
    expect(screen.queryByRole('button', { name: 'chat.composer.back' })).toBeNull()
    // 🔴 几何一致性闸：类字面量必须与 composerToolsMenu.lib 的算式对得上。
    // （**必须是类不是内联 style** —— useExitAnimation 的 reduced-motion 分支
    //  `clearProps:'all'` 会把内联 style 清空，二级会当场叠到一级上面。实测踩过。）
    expect(root.className).toContain(`w-[${TOOLS_MENU_W}px]`)
    expect(flyout.className).toContain(`left-[${TOOLS_FLYOUT_LEFT}px]`)
    expect(flyout.className).toContain(`w-[${TOOLS_PANEL_W}px]`)
    expect((flyout as HTMLElement).style.left).toBe('')
  })

  test('键盘（flyout）：→ 把焦点移进二级第一个开关，↑↓ 在二级里移动，← 回到一级那一行', async () => {
    stubWidth(800)
    renderMenu()
    await openMenu()
    const skills = await screen.findByRole('menuitem', { name: SKILLS_ITEM })
    skills.focus()
    fireEvent.keyDown(skills, { key: 'ArrowRight' })
    const flyout = await screen.findByRole('dialog', { name: SKILLS_ITEM })
    const first = await within(flyout).findByRole('switch', { name: /Email/ })
    await waitFor(() => expect(document.activeElement).toBe(first))
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(document.activeElement).not.toBe(first)
    expect(flyout.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(first, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: SKILLS_ITEM }))
  })

  test('🔴 flyout 形态下点二级内部不会把菜单关掉（风险 10 的第一个坑）', async () => {
    stubWidth(800)
    renderMenu()
    await openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: SKILLS_ITEM }))
    const flyout = await screen.findByRole('dialog', { name: SKILLS_ITEM })
    // 单 ref `contains` 判据若失效（例如改成 portal 后没换判据），这一下 mousedown 会被判成
    // 「点外」→ 整个弹层当场关掉。
    fireEvent.mouseDown(flyout)
    expect(screen.getByRole('menu', { name: TOOLS_LABEL })).toBeTruthy()
    expect(screen.getByRole('dialog', { name: SKILLS_ITEM })).toBeTruthy()
    // 真的点外面才关。
    fireEvent.mouseDown(document.body)
    await waitFor(() => expect(screen.queryByRole('menu', { name: TOOLS_LABEL })).toBeNull())
  })

  test('flyout 下切另一项：二级换成外部连接，一级仍在', async () => {
    stubWidth(800)
    renderMenu()
    await openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: SKILLS_ITEM }))
    await screen.findByRole('dialog', { name: SKILLS_ITEM })
    fireEvent.click(screen.getByRole('menuitem', { name: CONNECTORS_ITEM }))
    await screen.findByRole('dialog', { name: CONNECTORS_ITEM })
    expect(screen.queryByRole('dialog', { name: SKILLS_ITEM })).toBeNull()
    expect(screen.getByRole('menu', { name: TOOLS_LABEL })).toBeTruthy()
  })
})

describe('ComposerToolsMenu — AI 对话输入框的「＋」', () => {
  const PLUS = 'chat.composer.plus'
  const open = async (): Promise<string[]> => {
    renderMenu('chip')
    fireEvent.click(await screen.findByRole('button', { name: PLUS }))
    await screen.findByRole('menuitem', { name: 'chat.connectors.label' })
    return screen
      .getAllByRole('menuitem')
      .map((el) => el.getAttribute('aria-label') ?? el.textContent ?? '')
  }
  afterEach(() => {
    thread.attachments = true
  })

  test('四行：加文件、外部连接、技能、管理工具和技能', async () => {
    expect(await open()).toEqual([
      'chat.tools.attach',
      'chat.connectors.label',
      SKILLS_ITEM,
      'chat.tools.settingsLink'
    ])
  })

  test('这个线程加不了附件 → 没有第一行，其余照旧', async () => {
    thread.attachments = false
    expect(await open()).toEqual(['chat.connectors.label', SKILLS_ITEM, 'chat.tools.settingsLink'])
  })

  test('窄面：进二级再返回，仍是同一个「＋」菜单', async () => {
    stubWidth(320)
    await open()
    fireEvent.click(screen.getByRole('menuitem', { name: SKILLS_ITEM }))
    expect(await screen.findByRole('dialog', { name: SKILLS_ITEM })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'chat.composer.back' }))
    expect(screen.getByRole('menu', { name: PLUS })).toBeTruthy()
  })
})

describe('ComposerToolsMenu — 深链', () => {
  test('「管理工具和技能」跳到设置的技能页并收起菜单', async () => {
    renderMenu()
    await openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'chat.tools.settingsLink' }))
    expect(navigateMock).toHaveBeenCalledWith({
      to: '/settings',
      search: { tab: 'ai', section: 'skills' }
    })
    await waitFor(() => expect(screen.queryByRole('menu', { name: TOOLS_LABEL })).toBeNull())
  })
})
