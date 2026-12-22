// useTabRouteSync 的纯逻辑腿（08-27 P2 Lane W）：route → tab 收敛 + 该显示哪个页面 +
// 域缺省落点派生（每域恰一格 rail，从 registry 派生不手抄映射表）+ 每域最近落点的
// 记录与回放（P2 补批 Lane R）。
// hook 本体（订阅接线）依赖 router context，由 dev 实测覆盖。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const localStorageStub = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
  clear: () => undefined
}
vi.stubGlobal('localStorage', localStorageStub)

const { selectActiveId, selectRouteTarget, useTabWorkspace } =
  await import('../../src/shared/state/tab-workspace')
const { alignMatterTabs, needsRouteResync, reconcileRouteToTabs } =
  await import('../../src/shared/navigation/useTabRouteSync')
const { useMatterWorkspace } =
  await import('../../src/shared/components/matters/matterWorkspaceStore')
// 「域 → 落点」的记忆与解析在自己的叶子模块（Sidebar 的导轨切域点击也读它）。
const { __resetDomainLocations, domainDefaultEntry, navigateToDomain, recordRouteLocation } =
  await import('../../src/shared/navigation/domain-location')
const { NAV_DOMAINS } = await import('../../src/shared/navigation/registry')

function resetTabs(): void {
  useTabWorkspace.setState({
    tabs: [],
    domain: 'today',
    selected: {},
    maxTabs: 8,
    closedStack: []
  })
}

const active = (): string | null => selectActiveId(useTabWorkspace.getState())
const target = (): string => selectRouteTarget(useTabWorkspace.getState())

beforeEach(() => {
  vi.stubGlobal('localStorage', localStorageStub)
  resetTabs()
  __resetDomainLocations()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('domainDefaultEntry', () => {
  // 🔴 域清单从 NAV_DOMAINS 派生而不是手抄十个名字：这条闸守的是
  // 「每个域恰有一格 rail」这条 useTabRouteSync 赖以工作的不变量，手抄清单会漏掉
  // 后来新增的域 —— 而它失效是**静默**的（boot 目标取不到 entry ⇒ route→tab 腿
  // 整个会话不再收敛，没有任何报错）。
  test('每个域都有一条缺省落点（rail 派生），且 domain 一致', () => {
    expect(domainDefaultEntry('groups')).toBeNull()
    const domains = (Object.keys(NAV_DOMAINS) as Array<keyof typeof NAV_DOMAINS>).filter(
      (d) => d !== 'groups'
    )
    expect(domains.length).toBeGreaterThanOrEqual(10)
    for (const domain of domains) {
      const entry = domainDefaultEntry(domain)
      expect(entry, domain).not.toBeNull()
      expect(entry?.domain).toBe(domain)
    }
  })
})

describe('selectRouteTarget —— 该显示哪个页面', () => {
  test('没停在单例上 → 现在的主菜单；对象标签把人带到自己的主菜单', () => {
    expect(target()).toBe('today')
    useTabWorkspace.getState().enterDomain('calendar')
    expect(target()).toBe('calendar')
    for (const [kind, domain] of [
      ['email', 'mail'],
      ['matter', 'matters'],
      ['chat', 'chats'],
      ['file', 'library']
    ] as const) {
      useTabWorkspace.getState().openTab(kind, 1)
      expect(target()).toBe(domain)
    }
  })

  test('停在搜索页或内置浏览器上 → 它们自己的页面，不管归哪个主菜单', () => {
    useTabWorkspace.getState().enterDomain('chats')
    useTabWorkspace.getState().openSingleton('search', '新标签页')
    expect(target()).toBe('search')
    useTabWorkspace.getState().enterDomain('teams')
    useTabWorkspace.getState().openSingleton('browser', '内置浏览器')
    expect(target()).toBe('browser')
  })
})

// 订阅腿的触发判据。⌘T /「+」按在已经停着的搜索标签上时，停的标签不变，而路由可能已经走开，
// 只看「停在哪」有没有变就不导航，那一按什么也不发生。
describe('needsRouteResync', () => {
  test('该显示的页面变了 → 要校；同一个主菜单里换标签 → 不校', () => {
    const prev = useTabWorkspace.getState()
    useTabWorkspace.getState().openTab('email', 1, '邮件 1')
    expect(needsRouteResync(useTabWorkspace.getState(), prev)).toBe(true)
    const onMail = useTabWorkspace.getState()
    useTabWorkspace.getState().openTab('email', 2, '邮件 2')
    expect(needsRouteResync(useTabWorkspace.getState(), onMail)).toBe(false)
  })

  test('搜索单例被重新激活（active 不变、lastActiveAt 变）→ 要校', () => {
    useTabWorkspace.getState().openSingleton('search', '新标签页')
    const prev = useTabWorkspace.getState()
    useTabWorkspace.getState().openSingleton('search', '新标签页')
    const next = useTabWorkspace.getState()
    expect(selectActiveId(next)).toBe(selectActiveId(prev))
    expect(needsRouteResync(next, prev)).toBe(true)
  })

  test('对象标签被重新激活 → 不校（再点一次同一封邮件不带导航意图）', () => {
    useTabWorkspace.getState().openTab('email', 1, '邮件 1')
    const prev = useTabWorkspace.getState()
    useTabWorkspace.getState().openTab('email', 1, '邮件 1')
    expect(needsRouteResync(useTabWorkspace.getState(), prev)).toBe(false)
  })

  test('只是写字段（updateTab）→ 不校，免得无关提交把人从别的域拽走', () => {
    useTabWorkspace.getState().openSingleton('search', '新标签页')
    const prev = useTabWorkspace.getState()
    useTabWorkspace.getState().updateTab('search:0', { scrollTop: 42 })
    expect(needsRouteResync(useTabWorkspace.getState(), prev)).toBe(false)
  })
})

describe('reconcileRouteToTabs —— 路由变了，标签跟过去', () => {
  test('没有标签的主菜单：没有标签高亮，别处的标签都留着', () => {
    useTabWorkspace.getState().openTab('email', 1)
    reconcileRouteToTabs('settings')
    expect(useTabWorkspace.getState().domain).toBe('settings')
    expect(active()).toBeNull()
    expect(useTabWorkspace.getState().tabs).toHaveLength(1)
  })

  test('已经在那里 → 不动', () => {
    useTabWorkspace.getState().openTab('email', 1)
    const before = useTabWorkspace.getState()
    reconcileRouteToTabs('mail')
    expect(useTabWorkspace.getState()).toBe(before)
  })

  test('回到有标签的主菜单 → 停在上次停的那个，不是最近用过的', () => {
    const s = useTabWorkspace.getState()
    s.openTab('email', 1)
    s.openTab('email', 2)
    s.activateTab('email:1')
    s.openTab('matter', 9)
    s.updateTab('email:2', { title: '后台改了标题' })
    reconcileRouteToTabs('mail')
    expect(active()).toBe('email:1')
  })

  test('那里没停在任何标签上 → 仍然没有高亮，不抓一个来停', () => {
    const s = useTabWorkspace.getState()
    s.openTab('chat', 11)
    s.showDomainHome('chats')
    s.openTab('email', 1)
    reconcileRouteToTabs('chats')
    expect(useTabWorkspace.getState().domain).toBe('chats')
    expect(active()).toBeNull()
  })

  test('停在搜索页时点它所属的主菜单 → 停到最近用过的内容标签，搜索标签留着', () => {
    useTabWorkspace.getState().openTab('email', 1)
    useTabWorkspace.getState().openSingleton('search', '新标签页')
    reconcileRouteToTabs('mail')
    expect(active()).toBe('email:1')
    expect(useTabWorkspace.getState().tabs.some((t) => t.kind === 'search')).toBe(true)
  })

  test('没有标签的主菜单里停在内置浏览器上，再点这个主菜单 → 回到页面，浏览器标签收掉', () => {
    useTabWorkspace.getState().enterDomain('teams')
    useTabWorkspace.getState().openSingleton('browser', '内置浏览器')
    reconcileRouteToTabs('teams')
    expect(target()).toBe('teams')
    expect(useTabWorkspace.getState().tabs).toEqual([])
  })

  test('路由直接到 /search：已经开着就回到它原来的主菜单，没开就在现在的主菜单打开', () => {
    useTabWorkspace.getState().enterDomain('chats')
    reconcileRouteToTabs('search')
    expect(useTabWorkspace.getState().tabs[0].home).toBe('chats')
    useTabWorkspace.getState().enterDomain('mail')
    reconcileRouteToTabs('search')
    expect(useTabWorkspace.getState().domain).toBe('chats')
  })
})

describe('事项的看板没有对应的标签', () => {
  test('切到看板 → 没有标签高亮；停在搜索页时不去动它', () => {
    useTabWorkspace.getState().openTab('matter', 9)
    useMatterWorkspace.setState({ tab: 'board', selectedId: null })
    alignMatterTabs()
    expect(active()).toBeNull()
    expect(useTabWorkspace.getState().tabs).toHaveLength(1)

    useTabWorkspace.getState().openSingleton('search', '新标签页')
    alignMatterTabs()
    expect(target()).toBe('search')
  })
})

// 跨域切回落该域上次的落点（P2 补批 Lane R）。域内位置在 URL 里（邮件五视图 /?view=、
// 日历 ?view=、设置 ?tab=），恒落缺省 entry 会把「已加星标」重置成收件箱 —— owner 报的
// 就是这一条。
//
// boot 腿也走 navigateToDomain，但**吃不到记录**：落点由 route→tab 腿写，那条 effect 在
// boot effect 之后跑，首挂载时表必空 ⇒ boot 恒落缺省 entry（跨会话不要求恢复，符合需求）。
// 共用一条解析路径只是为了不出现第二份「域 → 落点」判据，故这里只测前两条。
describe('每域最近落点：记录与回放', () => {
  type NavigateArg = { to: string; search?: Record<string, unknown> }
  function lastNavigate(navigate: ReturnType<typeof vi.fn>): NavigateArg | undefined {
    return navigate.mock.calls.at(-1)?.[0] as NavigateArg | undefined
  }

  test('在「已加星标」切走再切回 → 回放 flagged，不是缺省的 inbox', () => {
    expect(recordRouteLocation('/', { view: 'flagged' })).toBe('mail')
    expect(recordRouteLocation('/matters', {})).toBe('matters')
    const navigate = vi.fn()
    navigateToDomain(navigate as never, 'mail')
    expect(lastNavigate(navigate)).toEqual({ to: '/', search: { view: 'flagged' } })
  })

  test('同域再访 → 后一次覆盖前一次', () => {
    recordRouteLocation('/', { view: 'flagged' })
    recordRouteLocation('/', { view: 'all' })
    const navigate = vi.fn()
    navigateToDomain(navigate as never, 'mail')
    expect(lastNavigate(navigate)).toEqual({ to: '/', search: { view: 'all' } })
  })

  test('无记录 → 落该域缺省 entry（邮件 = 收件箱，日历 = 上次用的视图）', () => {
    const navigate = vi.fn()
    navigateToDomain(navigate as never, 'mail')
    expect(lastNavigate(navigate)).toEqual({ to: '/', search: { view: 'inbox' } })
    navigateToDomain(navigate as never, 'calendar')
    expect(lastNavigate(navigate)).toEqual({ to: '/admin/calendar' })
  })

  test('日历 ?view= 同样回放（不是只对邮件生效）', () => {
    expect(recordRouteLocation('/admin/calendar', { view: 'month' })).toBe('calendar')
    const navigate = vi.fn()
    navigateToDomain(navigate as never, 'calendar')
    expect(lastNavigate(navigate)).toEqual({ to: '/admin/calendar', search: { view: 'month' } })
  })

  // 08-27 P3：报告拿到自己的路由，团队与报告不再共用 `/agents`（`?tab=` 归属那套
  // 胶水随之退役）。落点各记各的这条不变，只是判据回到纯 pathname：报告域记的是
  // 「上次看的那一份」，切回来直接回那一份而不是清单缺省。
  test('团队与报告各记各的落点（报告回放到上次看的那一份）', () => {
    expect(recordRouteLocation('/reports/daily-2026-08-27', {})).toBe('reports')
    expect(recordRouteLocation('/agents', {})).toBe('agents')
    const navigate = vi.fn()
    navigateToDomain(navigate as never, 'reports')
    expect(lastNavigate(navigate)).toEqual({ to: '/reports/daily-2026-08-27', search: {} })
    navigateToDomain(navigate as never, 'agents')
    expect(lastNavigate(navigate)).toEqual({ to: '/agents', search: {} })
  })

  test('不属于任何域的 path → 不记（回放仍走缺省）', () => {
    expect(recordRouteLocation('/nowhere', {})).toBeNull()
    const navigate = vi.fn()
    navigateToDomain(navigate as never, 'mail')
    expect(lastNavigate(navigate)).toEqual({ to: '/', search: { view: 'inbox' } })
  })

  // '/search' 是搜索标签的专属面，不归任何域 —— 若它被记进某个域的落点，跨域切回
  // 那个域会落到搜索页（域内位置被搜索页顶掉）。
  test("'/search' 不属于任何域，也不进落点记忆", () => {
    expect(recordRouteLocation('/search', {})).toBeNull()
    const navigate = vi.fn()
    navigateToDomain(navigate as never, 'mail')
    expect(lastNavigate(navigate)).toEqual({ to: '/', search: { view: 'inbox' } })
  })

  test('内置浏览器被重新激活也要重新同步，且不进域落点记忆', () => {
    useTabWorkspace.getState().openSingleton('browser', '内置浏览器')
    const prev = useTabWorkspace.getState()
    useTabWorkspace.getState().openSingleton('browser', '内置浏览器')
    expect(needsRouteResync(useTabWorkspace.getState(), prev)).toBe(true)
    expect(recordRouteLocation('/browser', {})).toBeNull()
  })

  test('那个主菜单停在内置浏览器上 → 切过去回到内置浏览器，不是它底下的页面', () => {
    recordRouteLocation('/', { view: 'flagged' })
    useTabWorkspace.getState().enterDomain('mail')
    useTabWorkspace.getState().openSingleton('browser', '内置浏览器')
    useTabWorkspace.getState().enterDomain('today')
    const navigate = vi.fn()
    navigateToDomain(navigate as never, 'mail')
    expect(lastNavigate(navigate)).toEqual({ to: '/browser' })
  })
})
