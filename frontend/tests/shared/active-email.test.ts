// active-email 状态测试。08-27 标签工作区（Lane W）起它是「激活邮件标签 targetId 的投影」：
// setActive 是唯一桥（默认 openTab / mode:'replace' 原位换目标），标签条侧的激活变化经
// 订阅反向投影（带 navTarget 豁免语义）。pickRow 是纯函数表格测试。
//
// The zustand store instance touches localStorage on construction, which we stub at
// module level so the test stays in the node-environment pool (no jsdom).

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

// Stub localStorage BEFORE importing the store so the module-level hydrate
// doesn't blow up under the node pool.
const memoryStore: Record<string, string> = {}
const localStorageStub = {
  getItem: (k: string) => (k in memoryStore ? memoryStore[k] : null),
  setItem: (k: string, v: string) => {
    memoryStore[k] = v
  },
  removeItem: (k: string) => {
    delete memoryStore[k]
  },
  clear: () => {
    for (const k of Object.keys(memoryStore)) delete memoryStore[k]
  }
}
vi.stubGlobal('localStorage', localStorageStub)
// tab-workspace 的持久化走 `window.localStorage`（`typeof window === 'undefined'` 短路）——
// node 池里补一个最小 window，冷启动恢复的用例才有存取面。
vi.stubGlobal('window', { localStorage: localStorageStub, addEventListener: () => {} })

const mod = await import('../../src/shared/state/active-email')
const { pickRow, useActiveEmail } = mod
const { selectActiveId, useTabWorkspace } = await import('../../src/shared/state/tab-workspace')

function resetTabs(): void {
  useTabWorkspace.setState({
    tabs: [],
    domain: 'today',
    selected: {},
    maxTabs: 8,
    emailOpenInNewTab: false,
    closedStack: []
  })
}

beforeEach(() => {
  vi.stubGlobal('localStorage', localStorageStub)
  vi.stubGlobal('window', { localStorage: localStorageStub, addEventListener: () => {} })
  for (const k of Object.keys(memoryStore)) delete memoryStore[k]
  resetTabs()
  useActiveEmail.setState({ activeInternalId: null, navTargetId: null, orderedIds: [] })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('pickRow — J / K 与上一封 / 下一封按列表的行走', () => {
  // 完整顺序 1..7：2、3 是折叠线程（母行 1）的成员，5、6 在折叠的日期组里，没有自己一行。
  const ordered = [1, 2, 3, 4, 5, 6, 7]
  const visible = [1, 4, 7]

  test('空列表 / 没选中 / 不在列表里', () => {
    expect(pickRow([], [], 1, 1, null)).toBeNull()
    expect(pickRow(visible, ordered, null, 1, null)).toBe(1)
    expect(pickRow(visible, ordered, 999, -1, null)).toBe(1)
  })

  test('有自己一行的：跳过折叠线程的成员和折叠的日期组，到头不绕回', () => {
    expect(pickRow(visible, ordered, 1, 1, 1)).toBe(4)
    expect(pickRow(visible, ordered, 4, 1, 4)).toBe(7)
    expect(pickRow(visible, ordered, 7, 1, 7)).toBeNull()
    expect(pickRow(visible, ordered, 7, -1, 7)).toBe(4)
    expect(pickRow(visible, ordered, 1, -1, 1)).toBeNull()
  })

  test('正在看折叠线程里的一封：从代表它的母行出发', () => {
    expect(pickRow(visible, ordered, 3, 1, 1)).toBe(4)
    expect(pickRow(visible, ordered, 3, -1, 1)).toBeNull()
  })

  test('正在看折叠日期组里的一封（没有哪一行代表它）：取前后最近的行', () => {
    expect(pickRow(visible, ordered, 5, 1, null)).toBe(7)
    expect(pickRow(visible, ordered, 6, -1, null)).toBe(4)
    expect(pickRow(visible, ordered, 5, -1, null)).toBe(4)
    expect(pickRow(visible, ordered, 6, 1, null)).toBe(7)
  })
})

describe('useActiveEmail — setActive 转发标签 store（08-27 标签工作区）', () => {
  test('setActive(n) 落本地投影并开出邮件标签', () => {
    useActiveEmail.getState().setActive(53675, { title: '主题' })
    expect(useActiveEmail.getState().activeInternalId).toBe(53675)
    const ws = useTabWorkspace.getState()
    expect(ws.tabs.map((t) => t.id)).toEqual(['email:53675'])
    expect(selectActiveId(ws)).toBe('email:53675')
    expect(ws.tabs[0].title).toBe('主题')
  })

  test('同一封再点只激活，不重复开（kind+targetId 去重）', () => {
    useActiveEmail.getState().setActive(1)
    useActiveEmail.getState().setActive(2)
    useActiveEmail.getState().setActive(1)
    expect(useTabWorkspace.getState().tabs.map((t) => t.id)).toEqual(['email:1'])
    expect(selectActiveId(useTabWorkspace.getState())).toBe('email:1')
  })

  test("J/K（mode:'replace'）原位换目标，不涨标签数", () => {
    useActiveEmail.getState().setActive(1)
    useActiveEmail.getState().setActive(2, { mode: 'replace' })
    useActiveEmail.getState().setActive(3, { mode: 'replace' })
    expect(useTabWorkspace.getState().tabs.map((t) => t.id)).toEqual(['email:3'])
    expect(useActiveEmail.getState().activeInternalId).toBe(3)
    // replace 是「用户自己翻邮件」，不设 navTarget
    expect(useActiveEmail.getState().navTargetId).toBeNull()
  })

  test('setActive(null) 取消选中：标签留着，只是没有一个高亮', () => {
    useActiveEmail.getState().setActive(7)
    useActiveEmail.getState().setActive(null)
    expect(useActiveEmail.getState().activeInternalId).toBeNull()
    expect(useTabWorkspace.getState().tabs.map((t) => t.id)).toEqual(['email:7'])
    expect(selectActiveId(useTabWorkspace.getState())).toBeNull()
  })

  test('navTarget 语义按调用透传（深链/搜索跳转豁免 active-reset）', () => {
    useActiveEmail.getState().setActive(9, { navTarget: true })
    expect(useActiveEmail.getState().navTargetId).toBe(9)
    useActiveEmail.getState().setActive(10)
    expect(useActiveEmail.getState().navTargetId).toBeNull()
  })
})

describe('useActiveEmail — 标签 store 侧激活的反向投影', () => {
  test('每封新开：每次点击开未保留的新标签，J/K 在当前标签里原位切换', () => {
    useTabWorkspace.getState().setEmailOpenInNewTab(true)
    useActiveEmail.getState().setActive(1)
    useActiveEmail.getState().setActive(2)
    expect(useTabWorkspace.getState().tabs.map((tab) => tab.id)).toEqual(['email:1', 'email:2'])
    expect(useTabWorkspace.getState().tabs.every((tab) => tab.pinned === false)).toBe(true)
    useActiveEmail.getState().setActive(3, { mode: 'replace' })
    expect(useTabWorkspace.getState().tabs.map((tab) => tab.id)).toEqual(['email:1', 'email:3'])
  })
  test('每封新开：满额按 LRU 挤掉最旧的标签，不拒绝', () => {
    useTabWorkspace.getState().setEmailOpenInNewTab(true)
    for (let i = 1; i <= 9; i++) useActiveEmail.getState().setActive(i)
    const ids = useTabWorkspace.getState().tabs.map((tab) => tab.id)
    expect(ids).toHaveLength(8)
    expect(ids).not.toContain('email:1')
    expect(useActiveEmail.getState().activeInternalId).toBe(9)
  })
  test('标签条激活另一封 → 投影更新且带 navTarget 豁免', () => {
    useActiveEmail.getState().setActive(1, { mode: 'open' })
    useActiveEmail.getState().setActive(2)
    // 模拟标签条点击（Lane U 直接调 store action）
    useTabWorkspace.getState().activateTab('email:1')
    expect(useActiveEmail.getState().activeInternalId).toBe(1)
    expect(useActiveEmail.getState().navTargetId).toBe(1)
  })

  test('离开邮件 → 邮件投影清空', () => {
    useActiveEmail.getState().setActive(1)
    useTabWorkspace.getState().enterDomain('today')
    expect(useActiveEmail.getState().activeInternalId).toBeNull()
  })

  test('关掉激活标签 → 最近用过的邮件标签接管并投影', () => {
    useActiveEmail.getState().setActive(1, { mode: 'open' })
    useActiveEmail.getState().setActive(2)
    useTabWorkspace.getState().closeTab('email:2')
    expect(useActiveEmail.getState().activeInternalId).toBe(1)
  })
})

describe('useActiveEmail — 冷启动恢复', () => {
  test('恢复的激活邮件标签成为初值，且同步进 navTargetId（豁免 active-reset）', async () => {
    memoryStore['mailagent.tabs.v1'] = JSON.stringify({
      v: 1,
      tabs: [
        {
          kind: 'email',
          targetId: 321,
          title: '恢复的邮件',
          lastActiveAt: 5,
          locked: false,
          drawerOpen: false,
          scrollTop: 0
        }
      ],
      active: 'email:321',
      mainPage: 'today',
      maxTabs: 8
    })
    vi.resetModules()
    const fresh = await import('../../src/shared/state/active-email')
    expect(fresh.useActiveEmail.getState().activeInternalId).toBe(321)
    expect(fresh.useActiveEmail.getState().navTargetId).toBe(321)
    // 恢复出来的不是用户点开的：打开的是草稿时不能抢焦点。
    expect(fresh.useActiveEmail.getState().walked).toBe(true)
  })

  test('存档损坏（坏 JSON）→ 回退 null，不抛', async () => {
    memoryStore['mailagent.tabs.v1'] = '{broken'
    vi.resetModules()
    const fresh = await import('../../src/shared/state/active-email')
    expect(fresh.useActiveEmail.getState().activeInternalId).toBeNull()
  })
})

describe('setActive — 被拒回滚（check 波3 续改）', () => {
  test('标签满且全 locked → openTab 被拒：activeInternalId / navTargetId 不落新值', () => {
    useTabWorkspace.setState({ maxTabs: 4 })
    for (let i = 1; i <= 4; i++) useActiveEmail.getState().setActive(i, { mode: 'open' })
    for (const t of useTabWorkspace.getState().tabs) {
      useTabWorkspace.getState().updateTab(t.id, { locked: true })
    }
    expect(useActiveEmail.getState().activeInternalId).toBe(4)
    useActiveEmail.getState().setActive(99, { navTarget: true })
    // 被拒：本地投影回滚 —— 不回滚就是「详情显示 99、标签条高亮 email:4」的劈叉，
    // 且点 email:4 时 activateTab 因 active===id 早退，卡死在错位态。
    expect(useTabWorkspace.getState().tabs.some((t) => t.id === 'email:99')).toBe(false)
    expect(useActiveEmail.getState().activeInternalId).toBe(4)
    expect(useActiveEmail.getState().navTargetId).toBeNull()
  })

  test('replace 模式同样回滚（当前标签 locked → 退 openTab → 满拒）', () => {
    useTabWorkspace.setState({ maxTabs: 4 })
    for (let i = 1; i <= 4; i++) useActiveEmail.getState().setActive(i, { mode: 'open' })
    for (const t of useTabWorkspace.getState().tabs) {
      useTabWorkspace.getState().updateTab(t.id, { locked: true })
    }
    useActiveEmail.getState().setActive(99, { mode: 'replace' })
    expect(useActiveEmail.getState().activeInternalId).toBe(4)
  })

  test('未满时不受影响：setActive 正常落值并开标签', () => {
    useActiveEmail.getState().setActive(7, { title: '正常开' })
    expect(useActiveEmail.getState().activeInternalId).toBe(7)
    expect(useTabWorkspace.getState().tabs.some((t) => t.id === 'email:7')).toBe(true)
  })
})
