// @vitest-environment happy-dom
//
// 标签工作区 store（task 08-27-l4-tab-workspace P2 波1）。
//
// 这里钉的是后面三个 lane（标签条 UI / 单例投影 / 快捷键）都要靠的语义：去重键、
// LRU 淘汰的**两条豁免**（激活的 + 锁定的）、「全锁定就别开也别关」的整体回滚、
// 关掉激活标签后谁接管、上限 clamp 与「调低不追溯」、以及一份烂存档不能卡住工作区。
// 四个主菜单各管各的标签在文件末尾那几节；旧存档迁移见 tab-workspace-migration.test.ts。
//
// happy-dom（本仓当前版本）不提供 localStorage —— store 里的 try/catch 会把持久化
// 静默降级成 no-op，那样持久化断言就全成了平凡绿。故在 import 之前先塞一份内存实现
// （抄 tests/shared/email-filter.test.ts 的先例）；happy-dom 下 window === globalThis，
// stubGlobal 同时补上 `window.localStorage`。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { NAV_DOMAINS, type NavDomain } from '@shared/navigation/registry'

const memory: Record<string, string> = {}
const localStorageStub = {
  getItem: (k: string) => (k in memory ? memory[k] : null),
  setItem: (k: string, v: string) => {
    memory[k] = v
  },
  removeItem: (k: string) => {
    delete memory[k]
  },
  clear: () => {
    for (const k of Object.keys(memory)) delete memory[k]
  },
  get length() {
    return Object.keys(memory).length
  }
}
vi.stubGlobal('localStorage', localStorageStub)

const {
  CLOSED_STACK_CAP,
  MAX_TABS_DEFAULT,
  MAX_TABS_MAX,
  MAX_TABS_MIN,
  BROWSER_TAB_ID,
  TAB_KIND_DOMAIN,
  isTabbedDomain,
  selectActiveId,
  selectActiveTab,
  selectActiveTargetId,
  selectDockAnchorTab,
  selectReopenable,
  selectRouteTarget,
  tabId,
  tabsInDomain,
  useTabWorkspace
} = await import('@shared/state/tab-workspace')

const KEY = 'mailagent.tabs.v1'
const SEARCH_TAB_ID = 'search:0'

function reset(): void {
  useTabWorkspace.setState({
    tabs: [],
    domain: 'mail',
    selected: {},
    maxTabs: MAX_TABS_DEFAULT,
    emailOpenInNewTab: false,
    closedStack: []
  })
  window.localStorage.clear()
}

beforeEach(() => {
  vi.stubGlobal('localStorage', localStorageStub)
  reset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('邮件浏览与保留', () => {
  test('单击复用，显式打开保留同一标签，编辑中可取消保留', () => {
    s().browseTab('email', 1)
    s().browseTab('email', 2)
    expect(s().tabs.map((tab) => tab.id)).toEqual(['email:2'])
    s().openTab('email', 2)
    expect(s().tabs).toHaveLength(1)
    expect(s().tabs[0].pinned).toBe(true)
    s().updateTab('email:2', { locked: true, draft: { dirty: true }, pinned: false })
    s().browseTab('email', 3)
    expect(s().tabs.map((tab) => tab.id)).toEqual(['email:2', 'email:3'])
    s().activateTab('email:2')
    s().updateTab('email:2', { locked: false, draft: undefined })
    s().browseTab('email', 4)
    expect(s().tabs.map((tab) => tab.id)).toEqual(['email:4', 'email:3'])
  })

  test('手动保留的标签不会被满额淘汰', () => {
    s().setMaxTabs(4)
    for (let id = 1; id <= 4; id++) s().openTab('email', id)
    expect(s().browseTab('email', 5).outcome).toBe('rejected')
    expect(s().tabs.map((tab) => tab.targetId)).toEqual([1, 2, 3, 4])
  })

  test('旧存档的邮件标签按未保留处理：满员时点新邮件复用标签，不拒绝', async () => {
    const tabs = Array.from({ length: 10 }, (_, i) => ({
      kind: 'email',
      targetId: i + 1,
      title: `邮件 ${i + 1}`,
      lastActiveAt: i + 1
    }))
    const mod = await reboot(
      JSON.stringify({ v: 1, tabs, active: 'email:10', mainPage: 'mail', maxTabs: 10 })
    )
    expect(mod.useTabWorkspace.getState().tabs.every((tab) => tab.pinned === false)).toBe(true)
    expect(mod.useTabWorkspace.getState().browseTab('email', 99).outcome).toBe('replaced')
    expect(mod.useTabWorkspace.getState().tabs).toHaveLength(10)
  })
})

const s = (): ReturnType<typeof useTabWorkspace.getState> => useTabWorkspace.getState()
const active = (): string | null => selectActiveId(s())
const ids = (domain: NavDomain): string[] => tabsInDomain(s().tabs, domain).map((t) => t.id)

/** 依次开 n 封邮件（id 1..n），返回它们的 tabId。stamp 单调，所以开的顺序 = LRU 顺序。 */
function openEmails(n: number): string[] {
  const ids: string[] = []
  for (let i = 1; i <= n; i++) {
    s().openTab('email', i, `邮件 ${i}`)
    s().updateTab(tabId('email', i), { pinned: false })
    ids.push(tabId('email', i))
  }
  return ids
}

function persisted(): Record<string, unknown> {
  const raw = window.localStorage.getItem(KEY)
  expect(raw, '没写 localStorage').toBeTruthy()
  return JSON.parse(raw as string) as Record<string, unknown>
}

/** 换一份存档重新加载模块 —— 「关掉 app 再开」的等价物。 */
async function reboot(raw: string | null): Promise<typeof import('@shared/state/tab-workspace')> {
  window.localStorage.clear()
  if (raw !== null) window.localStorage.setItem(KEY, raw)
  vi.resetModules()
  return await import('@shared/state/tab-workspace')
}

describe('标签种类 ↔ 主菜单', () => {
  test('有标签的正好是邮件、事项、任务、AI 对话、资料库', () => {
    const all = Object.keys(NAV_DOMAINS) as NavDomain[]
    expect(all.filter(isTabbedDomain).sort()).toEqual([
      'chats',
      'library',
      'mail',
      'matters',
      'tasks'
    ])
    expect(Object.values(TAB_KIND_DOMAIN).sort()).toEqual([
      'chats',
      'library',
      'mail',
      'matters',
      'tasks'
    ])
  })
})

// ── 去重 ────────────────────────────────────────────────────────────────────

describe('openTab —— 去重', () => {
  test('同一封邮件再点只激活，不重复开', () => {
    const first = s().openTab('email', 53675, '审批链卡在谁那里')
    expect(first).toEqual({ outcome: 'opened', id: 'email:53675', evicted: [] })

    s().openTab('email', 88, '另一封')
    expect(active()).toBe('email:88')

    const again = s().openTab('email', 53675, '审批链卡在谁那里')
    expect(again).toEqual({ outcome: 'activated', id: 'email:53675' })
    expect(s().tabs).toHaveLength(2)
    expect(active()).toBe('email:53675')
    // 重新激活要刷新 LRU 依据，否则「刚看过的」会被当成最久没看的淘汰掉。
    const [tab53675, tab88] = [s().tabs[0], s().tabs[1]]
    expect(tab53675.lastActiveAt).toBeGreaterThan(tab88.lastActiveAt)
  })

  test('去重键是 kind + targetId —— 邮件 7 与事项 7 是两个标签', () => {
    s().openTab('email', 7, '邮件七')
    s().openTab('matter', 7, '事项七')
    expect(s().tabs.map((t) => t.id)).toEqual(['email:7', 'matter:7'])
  })

  test('再次 open 时给了新标题就刷新；省略标题不清空已有的', () => {
    s().openTab('email', 7, '旧标题')
    s().openTab('email', 7, '新标题')
    expect(s().tabs[0].title).toBe('新标题')
    s().openTab('email', 7)
    expect(s().tabs[0].title).toBe('新标题')
  })
})

// ── LRU 淘汰 ────────────────────────────────────────────────────────────────

describe('openTab —— 满了之后的淘汰', () => {
  test('淘汰最久未激活的那个并把它报给调用方（驱逐静默，evicted 信息留给测试/轻提示）', () => {
    s().setMaxTabs(4)
    openEmails(4)
    const r = s().openTab('email', 5, '邮件 5')
    expect(r).toEqual({
      outcome: 'opened',
      id: 'email:5',
      evicted: [{ id: 'email:1', title: '邮件 1' }]
    })
    expect(s().tabs.map((t) => t.id)).toEqual(['email:2', 'email:3', 'email:4', 'email:5'])
    // 新标签在场且当场激活 —— 静默驱逐后这是用户能感知到「开成了」的唯一凭据
    expect(active()).toBe('email:5')
  })

  test('激活的那个不参与淘汰 —— 哪怕它是最久没被激活的', () => {
    s().setMaxTabs(4)
    openEmails(4)
    // 「激活项同时是最老的」这个局面走公开 API 摆不出来（激活恒刷新 lastActiveAt），
    // 但它在真实使用里会出现：盯着一个标签看很久，其余标签在别处被程序化激活过。
    // 故直接 setState 摆局，专测淘汰这一条规则本身。
    useTabWorkspace.setState({
      tabs: s().tabs.map((t) => (t.id === 'email:1' ? { ...t, lastActiveAt: 1 } : t)),
      selected: { mail: 'email:1' }
    })
    const r = s().openTab('email', 5, '邮件 5')
    expect(r.outcome).toBe('opened')
    expect(s().tabs.map((t) => t.id)).toContain('email:1')
    // 被淘汰的是「非激活里最老的」= 邮件 2
    expect(r.outcome === 'opened' && r.evicted).toEqual([{ id: 'email:2', title: '邮件 2' }])
  })

  test('锁定的那个不参与淘汰（写回复中 / 草稿写了一半）', () => {
    s().setMaxTabs(4)
    openEmails(4)
    s().updateTab('email:1', { locked: true })
    const r = s().openTab('email', 5, '邮件 5')
    expect(r.outcome === 'opened' && r.evicted).toEqual([{ id: 'email:2', title: '邮件 2' }])
    expect(s().tabs.map((t) => t.id)).toEqual(['email:1', 'email:3', 'email:4', 'email:5'])
  })

  test('全锁定 → 不开新标签，也不关任何一个（整体回滚，不是关一半）', () => {
    s().setMaxTabs(4)
    openEmails(4)
    s().updateTab('email:1', { locked: true })
    s().updateTab('email:2', { locked: true })
    s().updateTab('email:3', { locked: true })
    // email:4 是激活项，本来就不在候选里
    const r = s().openTab('email', 5, '邮件 5')
    expect(r).toEqual({ outcome: 'rejected', reason: 'all-locked' })
    expect(s().tabs.map((t) => t.id)).toEqual(['email:1', 'email:2', 'email:3', 'email:4'])
    expect(active()).toBe('email:4')
  })

  test('只有一个可淘汰但淘汰完仍然装不下 → 一个也不关', () => {
    // 上限 4、开着 5 个（先在 8 的上限下开满 5 个再调低），其中 3 个锁定 + 激活项 1 个，
    // 唯一候选被淘汰后长度仍是 4 ≥ 4 —— 此时必须整体放弃，不能「关了还开不了」。
    openEmails(5)
    s().updateTab('email:1', { locked: true })
    s().updateTab('email:2', { locked: true })
    s().updateTab('email:3', { locked: true })
    s().activateTab('email:5')
    s().setMaxTabs(4)
    const r = s().openTab('email', 9, '邮件 9')
    expect(r).toEqual({ outcome: 'rejected', reason: 'all-locked' })
    expect(s().tabs).toHaveLength(5)
  })
})

// ── 关闭 ────────────────────────────────────────────────────────────────────

describe('closeTab', () => {
  test('关掉激活的 → 由「最近用过」的邻居接管（不是数组首尾）', () => {
    openEmails(4)
    s().activateTab('email:2') // 2 成为「上一次看的」
    s().activateTab('email:4')
    s().closeTab('email:4')
    // 剩 [1,2,3]：首是 1、末是 3，都不是答案 —— 只有按 lastActiveAt 取才会得到 2。
    expect(active()).toBe('email:2')
    expect(s().tabs.map((t) => t.id)).toEqual(['email:1', 'email:2', 'email:3'])
  })

  test('接管者当场成为被看的那个，lastActiveAt 跟着刷新', () => {
    openEmails(3)
    s().activateTab('email:1')
    s().activateTab('email:3')
    const before = s().tabs.find((t) => t.id === 'email:1')?.lastActiveAt ?? 0
    s().closeTab('email:3')
    expect(s().tabs.find((t) => t.id === 'email:1')?.lastActiveAt).toBeGreaterThan(before)
  })

  test('关掉非激活的 → 激活项不动', () => {
    openEmails(3)
    s().closeTab('email:1')
    expect(active()).toBe('email:3')
  })

  test('关掉最后一个 → 留在邮件的空详情区，不离开邮件', () => {
    openEmails(1)
    s().closeTab('email:1')
    expect(s().tabs).toEqual([])
    expect(active()).toBeNull()
    expect(s().domain).toBe('mail')
  })

  test('关不存在的 id 是 no-op（连一次 set / 持久化都不做）', () => {
    openEmails(2)
    // 比对整个 state 的引用：zustand 每次 set 都换新对象，所以「引用没变」= 真的
    // 什么都没做（否则会白写一次 localStorage，并让所有订阅者重算）。
    const before = s()
    s().closeTab('email:999')
    expect(s()).toBe(before)
  })
})

// ── 激活 / 不停在标签上 ───────────────────────────────────────────────────────────

describe('激活语义', () => {
  test('activateTab 刷新 lastActiveAt；不存在的 id no-op', () => {
    openEmails(2)
    const stampBefore = s().tabs[0].lastActiveAt
    s().activateTab('email:1')
    expect(active()).toBe('email:1')
    expect(s().tabs[0].lastActiveAt).toBeGreaterThan(stampBefore)
    const before = s()
    s().activateTab('email:404')
    expect(s()).toBe(before)
  })

  test('回到主菜单自己的页面：没有标签高亮，标签一个不关', () => {
    openEmails(2)
    s().showDomainHome('mail')
    expect(active()).toBeNull()
    expect(s().tabs).toHaveLength(2)
  })
})

// ── 上限 ────────────────────────────────────────────────────────────────────

describe('maxTabs', () => {
  test('clamp 到 4-12，非有限值忽略', () => {
    s().setMaxTabs(1)
    expect(s().maxTabs).toBe(MAX_TABS_MIN)
    s().setMaxTabs(99)
    expect(s().maxTabs).toBe(MAX_TABS_MAX)
    s().setMaxTabs(Number.NaN)
    expect(s().maxTabs).toBe(MAX_TABS_MAX)
  })

  test('调低上限不追溯淘汰；下一次 openTab 才按新上限收敛到位', () => {
    openEmails(6)
    s().setMaxTabs(4)
    expect(s().tabs).toHaveLength(6) // 拖个滑杆不当场关掉正在看的东西
    const r = s().openTab('email', 7, '邮件 7')
    expect(r.outcome === 'opened' && r.evicted.map((e) => e.id)).toEqual([
      'email:1',
      'email:2',
      'email:3'
    ])
    expect(s().tabs.map((t) => t.id)).toEqual(['email:4', 'email:5', 'email:6', 'email:7'])
  })
})

// ── 每标签独立的状态 ────────────────────────────────────────────────────────

describe('updateTab', () => {
  test('草稿 / 滚动位置 / 抽屉开合各自独立，切走再回来是原样', () => {
    openEmails(2)
    s().updateTab('email:1', { draft: { body: '写了一半' }, scrollTop: 420, drawerOpen: true })
    s().activateTab('email:2')
    s().activateTab('email:1')
    const tab = s().tabs.find((t) => t.id === 'email:1')
    expect(tab?.draft).toEqual({ body: '写了一半' })
    expect(tab?.scrollTop).toBe(420)
    expect(tab?.drawerOpen).toBe(true)
    expect(s().tabs.find((t) => t.id === 'email:2')?.drawerOpen).toBe(false)
  })

  test('不存在的 id 是 no-op（不新建、也不白写一次）', () => {
    openEmails(1)
    const before = s()
    s().updateTab('email:404', { title: '幽灵' })
    expect(s()).toBe(before)
  })

  test('09-02 chatSessionId（dock 会话绑定）随标签走，并持久化；写 undefined 即清掉', () => {
    openEmails(2)
    s().updateTab('email:1', { chatSessionId: 5 })
    expect(s().tabs.find((t) => t.id === 'email:1')?.chatSessionId).toBe(5)
    expect(s().tabs.find((t) => t.id === 'email:2')?.chatSessionId).toBeUndefined()
    const stored = persisted().tabs as Array<Record<string, unknown>>
    expect(stored.find((t) => t.targetId === 1)?.chatSessionId).toBe(5)
    s().updateTab('email:1', { chatSessionId: undefined })
    expect(s().tabs.find((t) => t.id === 'email:1')?.chatSessionId).toBeUndefined()
  })
})

// ── 搜索标签（「新标签页」单例，P2 补批 Lane S）─────────────────────────────
//
// 走通用语义（LRU 可淘汰 / ⌘W 可关 / closedStack 可找回 / 持久化恢复），只有两条
// 专属规则要钉：单例（targetId 恒 0，去重即单例）与「永不 locked」
// （updateTab 丢弃锁定写入 + 存档里的 locked 放平）。

describe('搜索标签', () => {
  test('单例：开两次只有一个，第二次是 activated（去重键 = search:0）', () => {
    const first = s().openSingleton('search', '新标签页')
    expect(first).toEqual({ outcome: 'opened', id: SEARCH_TAB_ID, evicted: [] })
    s().openTab('email', 1, '邮件 1')
    const again = s().openSingleton('search', '新标签页')
    expect(again).toEqual({ outcome: 'activated', id: SEARCH_TAB_ID })
    expect(s().tabs.filter((t) => t.kind === 'search')).toHaveLength(1)
    expect(active()).toBe(SEARCH_TAB_ID)
  })

  test('参与 LRU 淘汰（永不锁定 ⇒ 恒是候选）', () => {
    s().setMaxTabs(4)
    s().openSingleton('search', '新标签页')
    openEmails(3) // 满 4，搜索标签是最久未激活的
    const r = s().openTab('email', 9, '邮件 9')
    expect(r.outcome === 'opened' && r.evicted).toEqual([{ id: SEARCH_TAB_ID, title: '新标签页' }])
  })

  test('updateTab 丢弃 locked 写入，其余字段照常', () => {
    s().openSingleton('search', '新标签页')
    s().updateTab(SEARCH_TAB_ID, { locked: true, scrollTop: 120 })
    const tab = s().tabs.find((t) => t.id === SEARCH_TAB_ID)
    expect(tab?.locked).toBe(false)
    expect(tab?.scrollTop).toBe(120)
  })

  test('关掉进最近关闭栈，⌘⇧T 找得回', () => {
    s().openSingleton('search', '新标签页')
    s().closeTab(SEARCH_TAB_ID)
    expect(s().closedStack).toEqual([
      { kind: 'search', targetId: 0, title: '新标签页', domain: 'mail' }
    ])
    expect(s().reopenLastClosed()?.outcome).toBe('opened')
    expect(active()).toBe(SEARCH_TAB_ID)
  })

  test('持久化恢复：搜索标签回来、激活槽保住，存档里的 locked 放平', async () => {
    const fresh = await reboot(
      JSON.stringify({
        v: 1,
        active: SEARCH_TAB_ID,
        mainPage: 'today',
        maxTabs: 8,
        tabs: [
          { kind: 'email', targetId: 1, title: '邮件 1' },
          { kind: 'search', targetId: 0, title: '新标签页', locked: true }
        ]
      })
    )
    const state = fresh.useTabWorkspace.getState()
    expect(state.tabs.map((t) => t.id)).toEqual(['email:1', SEARCH_TAB_ID])
    expect(selectActiveId(state)).toBe(SEARCH_TAB_ID)
    expect(state.tabs[1].locked).toBe(false)
  })

  test('存档被手改出第二个搜索标签（targetId ≠ 0）→ 丢弃，单例判据不破', async () => {
    const fresh = await reboot(
      JSON.stringify({
        v: 1,
        active: 'main',
        tabs: [
          { kind: 'search', targetId: 0, title: '新标签页' },
          { kind: 'search', targetId: 5, title: '第二个搜索标签' }
        ]
      })
    )
    expect(fresh.useTabWorkspace.getState().tabs.map((t) => t.id)).toEqual([SEARCH_TAB_ID])
  })
})

// ── 原位换目标（J/K 导航、归档后续选）────────────────────────────────────────

describe('replaceActiveTab', () => {
  test('当前是对象标签 → 原位变身，不新增也不减少标签', () => {
    openEmails(2)
    const r = s().replaceActiveTab('email', 77, '第七十七封')
    expect(r).toEqual({ outcome: 'replaced', id: 'email:77', previousId: 'email:2' })
    expect(s().tabs.map((t) => t.id)).toEqual(['email:1', 'email:77'])
    expect(active()).toBe('email:77')
    expect(s().tabs[1].title).toBe('第七十七封')
  })

  test('连按十次 J 只占一个标签位（这条是这个 action 存在的理由）', () => {
    openEmails(1)
    for (let i = 10; i < 20; i++) s().replaceActiveTab('email', i, `邮件 ${i}`)
    expect(s().tabs).toHaveLength(1)
    expect(active()).toBe('email:19')
  })

  test('变身会重置草稿 / 滚动位置 / 抽屉 —— 新目标没写过任何东西', () => {
    openEmails(1)
    s().updateTab('email:1', { draft: { body: '半截' }, scrollTop: 500, drawerOpen: true })
    s().replaceActiveTab('email', 2, '邮件 2')
    const tab = s().tabs[0]
    expect(tab.id).toBe('email:2')
    expect(tab.draft).toBeUndefined()
    expect(tab.scrollTop).toBe(0)
    expect(tab.drawerOpen).toBe(false)
    expect(tab.locked).toBe(false)
  })

  test('🔴 当前标签锁定 → 不原位变身，改开新标签（不吞掉没完成的工作）', () => {
    openEmails(1)
    s().updateTab('email:1', { locked: true, draft: { body: '写到一半的回复' } })
    const r = s().replaceActiveTab('email', 2, '邮件 2')
    expect(r.outcome).toBe('opened')
    expect(s().tabs.map((t) => t.id)).toEqual(['email:1', 'email:2'])
    expect(s().tabs[0].draft).toEqual({ body: '写到一半的回复' })
  })

  // 0903 返工：「绑着一段对话」是**独立于 locked** 的不原位替换判据（判据 = chatSessionId
  // 非空 = 抽屉里真的产生了会话）。挡的是「在抽屉里聊完这封、顺手按一下 J，那段对话的落脚
  // 标签当场被下一封吃掉」—— 原位变身有意不进最近关闭栈，⌘⇧T 也捞不回。
  test('🔴 绑着对话的标签 → 不原位变身，改开新标签', () => {
    openEmails(1)
    s().updateTab('email:1', { chatSessionId: 42 })
    const r = s().replaceActiveTab('email', 2, '邮件 2')
    expect(r.outcome).toBe('opened')
    expect(s().tabs.map((t) => t.id)).toEqual(['email:1', 'email:2'])
    expect(s().tabs[0].chatSessionId).toBe(42)
  })

  test('🔴 绑着对话只挡原位变身，**不**挡 LRU 淘汰（它不进 locked 的全部意义）', () => {
    s().setMaxTabs(MAX_TABS_MIN)
    openEmails(MAX_TABS_MIN)
    s().updateTab('email:1', { chatSessionId: 42 })
    const r = s().openTab('email', 9, '邮件 9')
    expect(r.outcome).toBe('opened')
    // 最久没看的仍是聊过的 email:1 —— 它照常被挤掉（进最近关闭栈，⌘⇧T 捞得回）。
    expect(s().tabs.map((t) => t.id)).toEqual(['email:2', 'email:3', 'email:4', 'email:9'])
  })

  test('对话解绑（绑定的会话被删 → 写回 null）后又能就地变身', () => {
    openEmails(1)
    s().updateTab('email:1', { chatSessionId: 42 })
    s().updateTab('email:1', { chatSessionId: undefined })
    const r = s().replaceActiveTab('email', 2, '邮件 2')
    expect(r.outcome).toBe('replaced')
    expect(s().tabs.map((t) => t.id)).toEqual(['email:2'])
  })

  test('目标已经开在别的标签里 → 只激活它，当前标签原样保留', () => {
    openEmails(3)
    s().activateTab('email:3')
    const r = s().replaceActiveTab('email', 1, '邮件 1')
    expect(r).toEqual({ outcome: 'activated', id: 'email:1' })
    expect(s().tabs.map((t) => t.id)).toEqual(['email:1', 'email:2', 'email:3'])
    expect(active()).toBe('email:1')
  })

  test('没停在标签上 → 退回 openTab 语义（开一个新的）', () => {
    s().enterDomain('today')
    const r = s().replaceActiveTab('matter', 5, '事项五')
    expect(r).toEqual({ outcome: 'opened', id: 'matter:5', evicted: [] })
    expect(s().tabs.map((t) => t.id)).toEqual(['matter:5'])
  })

  test('两条常走的分支都不会让调用方出 toast（判据只认 opened 带 evicted / rejected）', () => {
    openEmails(2)
    const morph = s().replaceActiveTab('email', 77, '第七十七封')
    const already = s().replaceActiveTab('email', 1, '邮件 1')
    for (const r of [morph, already]) {
      expect(r.outcome === 'opened' && r.evicted.length > 0).toBe(false)
      expect(r.outcome).not.toBe('rejected')
    }
  })

  test('变身掉的旧目标不进最近关闭栈（翻邮件不该灌满 ⌘⇧T 队列）', () => {
    openEmails(1)
    s().replaceActiveTab('email', 2, '邮件 2')
    expect(s().closedStack).toEqual([])
  })
})

// ── 最近关闭栈 / ⌘⇧T ────────────────────────────────────────────────────────

describe('reopenLastClosed', () => {
  test('LIFO：先关的后回来', () => {
    openEmails(3)
    s().closeTab('email:1')
    s().closeTab('email:2')
    expect(s().reopenLastClosed()?.outcome).toBe('opened')
    expect(active()).toBe('email:2')
    expect(s().reopenLastClosed()?.outcome).toBe('opened')
    expect(active()).toBe('email:1')
    expect(s().reopenLastClosed()).toBeNull()
  })

  test('恢复的标签带回标题快照', () => {
    openEmails(1)
    s().closeTab('email:1')
    s().reopenLastClosed()
    expect(s().tabs[0].title).toBe('邮件 1')
  })

  test('被 LRU 挤掉的也进栈 —— 用户没主动关它，得能捞回来', () => {
    s().setMaxTabs(4)
    openEmails(4)
    s().openTab('email', 5, '邮件 5') // 挤掉 email:1
    expect(s().closedStack).toEqual([
      { kind: 'email', targetId: 1, title: '邮件 1', domain: 'mail' }
    ])
    s().reopenLastClosed()
    expect(s().tabs.map((t) => t.id)).toContain('email:1')
  })

  test('栈深上限 10，更早的丢弃', () => {
    openEmails(12)
    for (let i = 1; i <= 12; i++) s().closeTab(`email:${i}`)
    expect(s().closedStack).toHaveLength(CLOSED_STACK_CAP)
    expect(s().closedStack[0].targetId).toBe(12 - CLOSED_STACK_CAP + 1)
    expect(s().closedStack[CLOSED_STACK_CAP - 1].targetId).toBe(12)
  })

  test('同一个对象在栈里只留一条（关两次不该按两下 ⌘⇧T）', () => {
    openEmails(2)
    s().closeTab('email:1')
    s().openTab('email', 1, '邮件 1')
    s().closeTab('email:1')
    expect(s().closedStack.filter((e) => e.targetId === 1)).toHaveLength(1)
  })

  test('恢复走去重：目标已经被重新打开过 → 只激活，条目照样出栈', () => {
    openEmails(2)
    s().closeTab('email:1')
    s().openTab('email', 1, '重新点开的') // 用户自己又点开了
    expect(s().reopenLastClosed()).toEqual({ outcome: 'activated', id: 'email:1' })
    expect(s().tabs).toHaveLength(2)
    expect(s().closedStack).toEqual([])
  })

  test('满且全锁定 → 开不成，条目留在栈里等下次', () => {
    s().setMaxTabs(4)
    openEmails(5) // 第 5 个挤掉 email:1，它进栈
    s().updateTab('email:2', { locked: true })
    s().updateTab('email:3', { locked: true })
    s().updateTab('email:4', { locked: true })
    const r = s().reopenLastClosed()
    expect(r).toEqual({ outcome: 'rejected', reason: 'all-locked' })
    expect(s().closedStack).toHaveLength(1)
  })

  test('恢复时顺带挤掉了别的标签 → 出栈的是恢复的那条，不是刚被挤掉的新栈顶', () => {
    s().setMaxTabs(4)
    openEmails(5) // 邮件 5 挤掉邮件 1 → 栈 [1]
    s().closeTab('email:2') // 栈 [1,2]
    s().openTab('email', 6, '邮件 6') // 补满到 4 个：[3,4,5,6]
    s().reopenLastClosed() // 恢复邮件 2，过程中挤掉最旧的邮件 3 → 栈顶变成 3
    const targets = s().closedStack.map((e) => e.targetId)
    expect(targets).toContain(1)
    expect(targets).toContain(3)
    expect(targets).not.toContain(2) // 弹的是「恢复的那条」而不是新栈顶
  })

  test('栈不持久化：重启后从空开始', async () => {
    openEmails(2)
    s().closeTab('email:1')
    expect(persisted()).not.toHaveProperty('closedStack')
    const fresh = await reboot(window.localStorage.getItem(KEY))
    expect(fresh.useTabWorkspace.getState().closedStack).toEqual([])
  })
})

// ── 选择器 ──────────────────────────────────────────────────────────────────

describe('选择器', () => {
  test('selectActiveTab —— 没停在标签上时是 null', () => {
    openEmails(1)
    expect(selectActiveTab(s())?.id).toBe('email:1')
    s().showDomainHome('mail')
    expect(selectActiveTab(s())).toBeNull()
  })

  test('selectActiveTargetId 按 kind 分流（激活的是另一类时给 null）', () => {
    s().openTab('matter', 12, '事项十二')
    expect(selectActiveTargetId(s(), 'matter')).toBe(12)
    expect(selectActiveTargetId(s(), 'email')).toBeNull()
  })

  test('09-02 selectDockAnchorTab —— 邮件 / 事项标签给标签本体；没停在标签上 / 搜索标签 null', () => {
    expect(selectDockAnchorTab(s())).toBeNull()
    s().openTab('email', 1, '邮件一')
    expect(selectDockAnchorTab(s())?.id).toBe('email:1')
    s().openTab('matter', 12, '事项十二')
    expect(selectDockAnchorTab(s())?.id).toBe('matter:12')
    s().openSingleton('search', '搜索')
    expect(selectDockAnchorTab(s())).toBeNull()
    s().showDomainHome('matters')
    expect(selectDockAnchorTab(s())).toBeNull()
  })
})

// ── 持久化 ──────────────────────────────────────────────────────────────────

describe('持久化', () => {
  test('关掉 app 再开：标签集、停在哪、上限都回来', async () => {
    s().setMaxTabs(6)
    openEmails(2)
    s().updateTab('email:1', { draft: { body: '半截草稿' }, scrollTop: 88, locked: true })
    s().activateTab('email:1')

    const fresh = await reboot(window.localStorage.getItem(KEY))
    const state = fresh.useTabWorkspace.getState()
    expect(state.tabs.map((t) => t.id)).toEqual(['email:1', 'email:2'])
    expect(selectActiveId(state)).toBe('email:1')
    expect(state.maxTabs).toBe(6)
    const restored = state.tabs[0]
    expect(restored.draft).toEqual({ body: '半截草稿' })
    expect(restored.scrollTop).toBe(88)
    expect(restored.locked).toBe(true)
  })

  test('坏 JSON → 回默认，不卡住工作区', async () => {
    const fresh = await reboot('{ 这不是 json')
    const state = fresh.useTabWorkspace.getState()
    expect(state.tabs).toEqual([])
    expect(selectActiveId(state)).toBeNull()
    expect(state.domain).toBe('today')
    expect(state.maxTabs).toBe(MAX_TABS_DEFAULT)
  })

  test('逐条校验：坏条目丢掉、重复条目去重、缺字段补默认', async () => {
    const fresh = await reboot(
      JSON.stringify({
        v: 1,
        maxTabs: 8,
        mainPage: 'today',
        active: 'main',
        tabs: [
          { kind: 'email', targetId: 1, title: '好的', lastActiveAt: 5, drawerOpen: true },
          { kind: 'email', targetId: 1, title: '重复的' },
          { kind: 'note', targetId: 2, title: '不认识的 kind' },
          { kind: 'email', targetId: 'abc', title: 'targetId 不是数' },
          null,
          { kind: 'matter', targetId: 3 }
        ]
      })
    )
    const tabs = fresh.useTabWorkspace.getState().tabs
    expect(tabs.map((t) => t.id)).toEqual(['email:1', 'matter:3'])
    expect(tabs[0].drawerOpen).toBe(true)
    expect(tabs[1]).toMatchObject({ title: '', locked: false, drawerOpen: false, scrollTop: 0 })
  })

  test('旧存档里的 Teams 标签丢弃；激活项指着它时回到当时的主菜单，其余标签不受影响', async () => {
    const fresh = await reboot(
      JSON.stringify({
        v: 1,
        maxTabs: 8,
        mainPage: 'reports',
        active: 'teams:99',
        tabs: [
          { kind: 'teams', targetId: 99, title: '某个会话', chatSessionId: 4 },
          { kind: 'email', targetId: 1, title: '邮件一' }
        ]
      })
    )
    const state = fresh.useTabWorkspace.getState()
    expect(state.tabs.map((t) => t.id)).toEqual(['email:1'])
    expect(state.domain).toBe('reports')
    expect(selectActiveId(state)).toBeNull()
  })

  test('09-02 存档里的 chatSessionId：正整数保留，其余（负数 / 0 / 非数）丢弃', async () => {
    const fresh = await reboot(
      JSON.stringify({
        v: 1,
        maxTabs: 8,
        mainPage: 'today',
        active: 'main',
        tabs: [
          { kind: 'email', targetId: 1, chatSessionId: 5 },
          { kind: 'email', targetId: 2, chatSessionId: -3 },
          { kind: 'matter', targetId: 3, chatSessionId: 0 },
          { kind: 'matter', targetId: 4, chatSessionId: 'x' }
        ]
      })
    )
    const byId = new Map(fresh.useTabWorkspace.getState().tabs.map((t) => [t.id, t]))
    expect(byId.get('email:1')?.chatSessionId).toBe(5)
    expect(byId.get('email:2')?.chatSessionId).toBeUndefined()
    expect(byId.get('matter:3')?.chatSessionId).toBeUndefined()
    expect(byId.get('matter:4')?.chatSessionId).toBeUndefined()
  })

  test('存档里停的标签已经不在了 → 回到主菜单自己的页面', async () => {
    const fresh = await reboot(
      JSON.stringify({
        v: 2,
        tabs: [{ kind: 'email', targetId: 1 }],
        domain: 'mail',
        selected: { mail: 'email:999' }
      })
    )
    expect(selectActiveId(fresh.useTabWorkspace.getState())).toBeNull()
  })

  test('存档里的主菜单 / maxTabs 离谱 → 各自回默认与 clamp', async () => {
    const fresh = await reboot(
      JSON.stringify({ v: 2, tabs: [], domain: 'nowhere', selected: {}, maxTabs: 999 })
    )
    expect(fresh.useTabWorkspace.getState().domain).toBe('today')
    expect(fresh.useTabWorkspace.getState().maxTabs).toBe(MAX_TABS_MAX)
  })

  test('存档里塞了几十个标签 → 截到硬上限，保留最近用过的', async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      kind: 'email',
      targetId: i + 1,
      title: `邮件 ${i + 1}`,
      lastActiveAt: i + 1
    }))
    const fresh = await reboot(JSON.stringify({ v: 1, tabs: many, active: 'main' }))
    const tabs = fresh.useTabWorkspace.getState().tabs
    expect(tabs).toHaveLength(MAX_TABS_MAX)
    expect(tabs[0].id).toBe(`email:${30 - MAX_TABS_MAX + 1}`)
    expect(tabs[MAX_TABS_MAX - 1].id).toBe('email:30')
  })
})

// ── retargetTab（dogfood 波3 —— draft replace 换锚）─────────────────────────

describe('retargetTab —— replace 换锚', () => {
  test('换锚是身份延续：字段与标签条位置全保留，只换 id / targetId，并持久化', () => {
    openEmails(3)
    s().updateTab('email:2', {
      title: '周报草稿',
      locked: true,
      draft: { kind: 'compose', dirty: true },
      scrollTop: 120
    })
    s().retargetTab('email', 2, 200)
    const tabs = s().tabs
    // 位置保留（不是关一个开一个挪到尾部）
    expect(tabs.map((t) => t.id)).toEqual(['email:1', 'email:200', 'email:3'])
    expect(tabs[1]).toMatchObject({
      kind: 'email',
      targetId: 200,
      title: '周报草稿',
      locked: true,
      scrollTop: 120
    })
    expect(tabs[1].draft).toEqual({ kind: 'compose', dirty: true })
    // 换的是后台标签 → 激活槽不动
    expect(active()).toBe('email:3')
    const savedTabs = persisted().tabs as Array<{ targetId: number }>
    expect(savedTabs.map((t) => t.targetId)).toEqual([1, 200, 3])
  })

  test('激活槽指向被换锚的标签 → 跟到新 id（激活态连续）', () => {
    openEmails(2)
    expect(active()).toBe('email:2')
    s().retargetTab('email', 2, 200)
    expect(active()).toBe('email:200')
  })

  test('新 targetId 已有同类标签 → 合并：保留源标签现场，重复者移除且不进最近关闭栈', () => {
    openEmails(2) // email:1, email:2
    s().openTab('email', 200, '镜像行提前开着')
    s().updateTab('email:2', { title: '源标签的现场', scrollTop: 66 })
    const stackBefore = s().closedStack
    s().activateTab('email:200')
    s().retargetTab('email', 2, 200)
    const tabs = s().tabs
    // 源标签（原位置 index 1）继承身份，重复者（原 index 2）消失
    expect(tabs.map((t) => t.id)).toEqual(['email:1', 'email:200'])
    expect(tabs[1].title).toBe('源标签的现场')
    expect(tabs[1].scrollTop).toBe(66)
    // 激活槽原指重复者 → 改指合并后的标签
    expect(active()).toBe('email:200')
    // 合并不是用户关闭 —— ⌘⇧T 捞回一个重复标签毫无意义
    expect(s().closedStack).toEqual(stackBefore)
  })

  test('no-op：源标签不存在 / 新旧同值', () => {
    openEmails(1)
    s().openSingleton('search', '新标签页')
    const before = s().tabs
    s().retargetTab('email', 999, 1000)
    s().retargetTab('email', 1, 1)
    expect(s().tabs).toBe(before)
    expect(s().tabs.some((t) => t.id === SEARCH_TAB_ID)).toBe(true)
  })
})

// ── reorderTab（P5 拖拽排序）────────────────────────────────────────────────
//
// 数组序 = 标签条顺序 = ⌘1-9/⌃⇥ 的槽位序（tab-commands 的 slotOrder 直接
// `tabs.map(id)`，数组序对了它就对）。重排不是激活：lastActiveAt / active 都不动，
// 否则拖一下标签会改写 LRU 淘汰顺位。

describe('reorderTab —— 拖拽排序', () => {
  test('移到目标 index，其余标签相对序不变；激活槽不动，并持久化', () => {
    openEmails(3) // [1,2,3]，active = email:3
    s().reorderTab('email:1', 2)
    expect(s().tabs.map((t) => t.id)).toEqual(['email:2', 'email:3', 'email:1'])
    expect(active()).toBe('email:3')
    const savedTabs = persisted().tabs as Array<{ targetId: number }>
    expect(savedTabs.map((t) => t.targetId)).toEqual([2, 3, 1])
  })

  test('不刷新 lastActiveAt（重排不是激活，LRU 淘汰顺位不变）', () => {
    openEmails(3)
    const before = s().tabs.find((t) => t.id === 'email:1')?.lastActiveAt
    s().reorderTab('email:1', 2)
    expect(s().tabs.find((t) => t.id === 'email:1')?.lastActiveAt).toBe(before)
    // 挪到末位的 email:1 仍是最久未激活的 —— 满员时先淘汰的还是它
    s().setMaxTabs(4)
    s().openTab('email', 4, '邮件 4')
    const result = s().openTab('email', 5, '邮件 5')
    expect(result.outcome === 'opened' && result.evicted[0]?.id).toBe('email:1')
  })

  test('越界 index clamp 到首/末位', () => {
    openEmails(3)
    s().reorderTab('email:3', -5)
    expect(s().tabs.map((t) => t.id)).toEqual(['email:3', 'email:1', 'email:2'])
    s().reorderTab('email:3', 99)
    expect(s().tabs.map((t) => t.id)).toEqual(['email:1', 'email:2', 'email:3'])
  })

  test('no-op：同位 / 未知 id / 非有限 index —— 不动状态也不写盘', () => {
    openEmails(3)
    const before = s().tabs
    window.localStorage.clear()
    s().reorderTab('email:2', 1) // 已在 index 1
    s().reorderTab('email:999', 0)
    s().reorderTab('email:1', Number.NaN)
    expect(s().tabs).toBe(before)
    expect(window.localStorage.getItem(KEY)).toBeNull()
  })

  test('只有一个标签：任何 index 都 clamp 回 0 ⇒ 恒 no-op（length-1 边界）', () => {
    openEmails(1)
    const before = s().tabs
    window.localStorage.clear()
    s().reorderTab('email:1', 0)
    s().reorderTab('email:1', 3) // clamp 到 length-1 = 0，与原位相同
    expect(s().tabs).toBe(before)
    expect(window.localStorage.getItem(KEY)).toBeNull()
  })

  test('关掉 app 再开：重排后的顺序按存档恢复', async () => {
    openEmails(3)
    s().reorderTab('email:3', 0)
    const fresh = await reboot(window.localStorage.getItem(KEY))
    expect(fresh.useTabWorkspace.getState().tabs.map((t) => t.id)).toEqual([
      'email:3',
      'email:1',
      'email:2'
    ])
  })

  test('browser 单例标签永不 locked，非 0 targetId 的存档条目丢掉', async () => {
    const r1 = s().openSingleton('browser', '内置浏览器')
    expect(r1.outcome).toBe('opened')
    const r2 = s().openSingleton('browser', '内置浏览器')
    expect(r2.outcome).toBe('activated')
    s().updateTab(BROWSER_TAB_ID, { locked: true, title: 'OA Portal' })
    expect(s().tabs[0].locked).toBe(false)
    expect(s().tabs[0].title).toBe('OA Portal')
    expect(s().tabs.map((t) => t.id)).toEqual([BROWSER_TAB_ID])

    const tampered = JSON.stringify({
      v: 1,
      tabs: [
        { id: 'browser:0', kind: 'browser', targetId: 0, title: 'OK', locked: true },
        { id: 'browser:2', kind: 'browser', targetId: 2, title: 'Bad' }
      ],
      active: 'browser:0',
      mainPage: 'today'
    })
    const fresh = await reboot(tampered)
    expect(fresh.useTabWorkspace.getState().tabs).toHaveLength(1)
    expect(fresh.useTabWorkspace.getState().tabs[0].locked).toBe(false)
  })
})

describe('retargetTab — 标签已经关掉', () => {
  test('最近关闭栈里的那一项换到新行', () => {
    const ws = useTabWorkspace.getState()
    ws.openTab('email', 99, '草稿')
    useTabWorkspace.getState().closeTab('email:99')
    useTabWorkspace.getState().retargetTab('email', 99, 1099)
    expect(useTabWorkspace.getState().closedStack.at(-1)).toMatchObject({
      kind: 'email',
      targetId: 1099
    })
  })
})

// ── 各主菜单各管各的 ────────────────────────────────────────────────────────

/** 四个主菜单各开 n 个。 */
function openEverywhere(n: number): void {
  for (const kind of ['email', 'matter', 'chat', 'file'] as const) {
    for (let i = 1; i <= n; i++) s().openTab(kind, i, `${kind} ${i}`, false)
  }
}

describe('四个主菜单互不影响', () => {
  test('标签按种类归各自主菜单，停在哪个也各记一份', () => {
    openEverywhere(2)
    s().activateTab('email:1')
    s().activateTab('chat:1')
    for (const [domain, at] of [
      ['mail', 'email:1'],
      ['matters', 'matter:2'],
      ['chats', 'chat:1'],
      ['library', 'file:2']
    ] as const) {
      s().enterDomain(domain)
      expect(active(), domain).toBe(at)
    }
  })

  test('切走再回来还是原来那个；没停在标签上的也照旧', () => {
    openEverywhere(3)
    s().activateTab('email:2')
    s().showDomainHome('matters')
    s().enterDomain('teams')
    expect(active()).toBeNull()
    s().enterDomain('mail')
    expect(active()).toBe('email:2')
    s().enterDomain('matters')
    expect(active()).toBeNull()
    expect(ids('matters')).toHaveLength(3)
  })

  test('重启后主菜单和每个主菜单停的标签都回来', async () => {
    openEverywhere(3)
    s().activateTab('matter:1')
    s().activateTab('file:2')
    s().showDomainHome('chats')
    s().enterDomain('teams')
    const fresh = await reboot(window.localStorage.getItem(KEY))
    const state = fresh.useTabWorkspace.getState()
    expect(state.domain).toBe('teams')
    expect(state.selected).toEqual({ mail: 'email:3', matters: 'matter:1', library: 'file:2' })
    expect(state.tabs).toHaveLength(12)
  })

  test('上限分开算：一个主菜单满了只在自己里面淘汰', () => {
    s().setMaxTabs(4)
    openEverywhere(4)
    expect(s().tabs).toHaveLength(16)
    // 全局最久没看的是 email:1，被淘汰的却是资料库自己最久没看的那个。
    const r = s().openTab('file', 5, 'file 5', false)
    expect(r.outcome === 'opened' && r.evicted.map((e) => e.id)).toEqual(['file:1'])
    expect(ids('mail')).toHaveLength(4)
    expect(ids('library')).toEqual(['file:2', 'file:3', 'file:4', 'file:5'])
  })

  test('一个主菜单全锁定开不了新的，别的主菜单照开', () => {
    s().setMaxTabs(4)
    openEmails(4)
    for (const tab of s().tabs) s().updateTab(tab.id, { locked: true })
    expect(s().openTab('email', 9).outcome).toBe('rejected')
    expect(s().openTab('matter', 9).outcome).toBe('opened')
  })

  test('关掉一个主菜单最后一个标签，不会跳到别的主菜单的标签上', () => {
    s().openTab('email', 1)
    s().openTab('matter', 1)
    s().closeTab('matter:1')
    expect(s().domain).toBe('matters')
    expect(active()).toBeNull()
    expect(ids('mail')).toEqual(['email:1'])
  })

  test('拖动排序只在本主菜单的标签里数位置', () => {
    openEverywhere(3)
    s().reorderTab('matter:3', 0)
    expect(ids('matters')).toEqual(['matter:3', 'matter:1', 'matter:2'])
    s().reorderTab('matter:3', 99)
    expect(ids('matters')).toEqual(['matter:1', 'matter:2', 'matter:3'])
    expect(ids('mail')).toEqual(['email:1', 'email:2', 'email:3'])
    expect(ids('library')).toEqual(['file:1', 'file:2', 'file:3'])
  })
})

describe('重开最近关闭：只看本主菜单', () => {
  test('有标签的主菜单里重开自己最近关掉的', () => {
    openEverywhere(2)
    s().closeTab('email:1')
    s().closeTab('file:1')
    s().enterDomain('mail')
    expect(s().reopenLastClosed()).toMatchObject({ outcome: 'opened', id: 'email:1' })
    expect(s().domain).toBe('mail')
    expect(s().reopenLastClosed()).toBeNull()
    expect(s().closedStack.map((e) => e.kind)).toEqual(['file'])
  })

  test('没有标签的主菜单里重开全局最近的一个，并切过去', () => {
    openEverywhere(2)
    s().closeTab('file:1')
    s().closeTab('email:1')
    s().enterDomain('teams')
    expect(s().reopenLastClosed()?.outcome).toBe('opened')
    expect(s().domain).toBe('mail')
    expect(active()).toBe('email:1')
  })

  test('栈深各算各的：一个主菜单关得再多也不会挤掉别人的', () => {
    s().openTab('matter', 1)
    s().closeTab('matter:1')
    openEmails(12)
    for (let i = 1; i <= 12; i++) s().closeTab(`email:${i}`)
    s().enterDomain('matters')
    expect(selectReopenable(s())?.targetId).toBe(1)
  })

  test('对象已经没了的标签关掉后不给重开', () => {
    s().openTab('file', 1)
    s().closeTab('file:1', { reopenable: false })
    expect(s().closedStack).toEqual([])
  })
})

describe('搜索页和内置浏览器：归打开它的主菜单', () => {
  test.each(['search', 'browser'] as const)('%s 从别处再打开就挪过去，仍只有一个', (kind) => {
    s().openTab('email', 1)
    s().openSingleton(kind, 'x')
    expect(ids('mail')).toEqual(['email:1', `${kind}:0`])
    expect(selectRouteTarget(s())).toBe(kind)

    s().enterDomain('chats')
    expect(s().openSingleton(kind, 'x').outcome).toBe('opened')
    expect(ids('chats')).toEqual([`${kind}:0`])
    expect(ids('mail')).toEqual(['email:1'])
    // 它挪走以后，邮件停回自己最近用过的标签。
    s().enterDomain('mail')
    expect(active()).toBe('email:1')
  })

  test('没有标签的主菜单里打开：只有它自己；离开它就收掉', () => {
    s().openTab('email', 1)
    s().enterDomain('teams')
    s().openSingleton('browser', 'x')
    expect(ids('teams')).toEqual(['browser:0'])
    expect(s().domain).toBe('teams')
    s().showDomainHome('teams')
    expect(ids('teams')).toEqual([])
    expect(selectRouteTarget(s())).toBe('teams')
  })

  test('重启后仍归原来的主菜单', async () => {
    s().enterDomain('teams')
    s().openSingleton('browser', 'x')
    const fresh = await reboot(window.localStorage.getItem(KEY))
    const state = fresh.useTabWorkspace.getState()
    expect(state.domain).toBe('teams')
    expect(selectRouteTarget(state)).toBe('browser')
  })
})

describe('资料库的文件标签', () => {
  test('浏览时换掉没保留、没锁定的那个；没有才新开', () => {
    s().browseTab('file', 1, 'a')
    s().browseTab('file', 2, 'b')
    expect(ids('library')).toEqual(['file:2'])
    s().updateTab('file:2', { locked: true })
    s().browseTab('file', 3, 'c')
    expect(ids('library')).toEqual(['file:2', 'file:3'])
    s().updateTab('file:3', { pinned: true })
    s().browseTab('file', 4, 'd')
    expect(ids('library')).toEqual(['file:2', 'file:3', 'file:4'])
  })

  test('不会换掉邮件的浏览标签，反过来也一样', () => {
    s().browseTab('email', 1)
    s().browseTab('file', 1)
    s().browseTab('email', 2)
    expect(ids('mail')).toEqual(['email:2'])
    expect(ids('library')).toEqual(['file:1'])
  })

  test('保留在重启后还在；事项和 AI 对话没有「保留」', async () => {
    s().openTab('file', 1)
    s().openTab('matter', 1)
    s().openTab('chat', 1)
    const fresh = await reboot(window.localStorage.getItem(KEY))
    expect(fresh.useTabWorkspace.getState().tabs.map((t) => t.pinned)).toEqual([true, false, false])
  })
})
