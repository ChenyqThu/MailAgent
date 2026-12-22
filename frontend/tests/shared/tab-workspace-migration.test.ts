// @vitest-environment happy-dom
//
// 旧版标签存档（所有页面共用一条标签）迁到按主菜单分开的新形状，同一个 key 原地覆盖。
// 标签上挂着没发出去的草稿快照，这里钉的是「一份都不丢」。

import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest'

const memory = new Map<string, string>()
let quotaFull = false
vi.stubGlobal('localStorage', {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => {
    if (quotaFull) throw new DOMException('full', 'QuotaExceededError')
    memory.set(k, v)
  },
  removeItem: (k: string) => void memory.delete(k),
  clear: () => memory.clear()
})

afterAll(() => {
  vi.unstubAllGlobals()
})

const KEY = 'mailagent.tabs.v1'

type Raw = Record<string, unknown>

const tab = (kind: string, targetId: number, extra: Raw = {}): Raw => ({
  id: `${kind}:${targetId}`,
  kind,
  targetId,
  title: `${kind}-${targetId}`,
  lastActiveAt: 100 + targetId,
  locked: false,
  pinned: false,
  drawerOpen: false,
  scrollTop: 0,
  ...extra
})

const draft = (text: string): Raw => ({ draft: { dirty: true, bodyHtml: text }, locked: true })

async function boot(old?: unknown) {
  if (old !== undefined) memory.set(KEY, typeof old === 'string' ? old : JSON.stringify(old))
  vi.resetModules()
  const store = await import('@shared/state/tab-workspace')
  return { ...store, s: () => store.useTabWorkspace.getState() }
}

beforeEach(() => {
  memory.clear()
  quotaFull = false
})

describe('任务标签', () => {
  test('没有任务标签的存档照样能读，之后开的任务标签重启后还在，任务页接着停在它上面', async () => {
    const { s } = await boot({
      v: 2,
      tabs: [tab('email', 1), tab('matter', 2)],
      domain: 'tasks',
      selected: { mail: 'email:1' },
      maxTabs: 10
    })
    expect(s().tabs.map((t) => t.id)).toEqual(['email:1', 'matter:2'])
    s().openTab('task', 7, '整理报价')
    s().updateTab('task:7', { locked: true })
    const again = await boot()
    const { useTasksView } = await import('@shared/components/tasks/tasksStore')
    expect(again.s().selected.tasks).toBe('task:7')
    // 没保存的字只在内存里，重启以后不再锁着
    expect(again.s().tabs.at(-1)).toMatchObject({ title: '整理报价', locked: false })
    expect(useTasksView.getState().selected).toBe(7)
  })
})

describe('旧标签存档迁移', () => {
  test('标签按种类归到各自主菜单；激活的仍是原来那个；上限和偏好照搬', async () => {
    const { s, selectActiveTab } = await boot({
      v: 1,
      tabs: [
        tab('email', 1, { pinned: true, scrollTop: 240, chatSessionId: 7 }),
        tab('matter', 2),
        tab('chat', 3),
        tab('email', 4, { drawerOpen: true })
      ],
      active: 'email:1',
      mainPage: 'calendar',
      maxTabs: 6,
      emailOpenInNewTab: true
    })
    expect(s().tabs.map((t) => t.id)).toEqual(['email:1', 'matter:2', 'chat:3', 'email:4'])
    expect(s().domain).toBe('mail')
    expect(selectActiveTab(s())).toMatchObject({
      id: 'email:1',
      title: 'email-1',
      pinned: true,
      scrollTop: 240,
      chatSessionId: 7
    })
    // 别的主菜单各自停在最近用过的那个上。
    expect(s().selected).toEqual({ mail: 'email:1', matters: 'matter:2', chats: 'chat:3' })
    expect(s().tabs[3].drawerOpen).toBe(true)
    expect(s().maxTabs).toBe(6)
    expect(s().emailOpenInNewTab).toBe(true)
  })

  test('停在主标签上：回到那个页面，各主菜单记着最近用过的标签', async () => {
    const { s, selectActiveTab } = await boot({
      v: 1,
      tabs: [tab('email', 1), tab('email', 2)],
      active: 'main',
      mainPage: 'calendar',
      maxTabs: 10
    })
    expect(s().domain).toBe('calendar')
    expect(selectActiveTab(s())).toBeNull()
    expect(s().selected).toEqual({ mail: 'email:2' })
  })

  test('🔴 每一份草稿快照原样过来，之后存下去的也还是那些', async () => {
    const { s } = await boot({
      v: 1,
      tabs: [
        tab('email', 1, draft('甲')),
        tab('email', 2),
        tab('chat', 5, { draft: { text: '乙' } })
      ],
      active: 'main',
      mainPage: 'today',
      maxTabs: 10
    })
    expect(s().tabs[0].draft).toEqual({ dirty: true, bodyHtml: '甲' })
    expect(s().tabs[0].locked).toBe(true)
    expect(s().tabs[2].draft).toEqual({ text: '乙' })

    s().openTab('email', 3)
    const again = await boot()
    expect(again.s().tabs[0].draft).toEqual({ dirty: true, bodyHtml: '甲' })
    expect(again.s().tabs[2].draft).toEqual({ text: '乙' })
    expect(again.s().domain).toBe('mail')
  })

  test('🔴 存档写不进去（空间满了）：原来那份不动，下次还能迁', async () => {
    const { s } = await boot({ v: 1, tabs: [tab('email', 1, draft('甲'))], active: 'email:1' })
    const before = memory.get(KEY)
    quotaFull = true
    s().openTab('matter', 2)
    expect(memory.get(KEY)).toBe(before)

    quotaFull = false
    const again = await boot()
    expect(again.s().tabs[0].draft).toEqual({ dirty: true, bodyHtml: '甲' })
  })

  test('🔴 坏数据只丢坏的那几条：其余标签和草稿都留下', async () => {
    const { s } = await boot({
      v: 99,
      tabs: [
        null,
        'x',
        { kind: 'nope', targetId: 1 },
        tab('email', 1.5),
        { kind: 'email', targetId: 8, draft: { dirty: true, bodyHtml: '丙' }, lastActiveAt: 'x' },
        tab('email', 9, { draft: ['不是对象'] })
      ],
      active: 42,
      mainPage: 'nowhere',
      maxTabs: 'many'
    })
    expect(s().tabs.map((t) => t.id)).toEqual(['email:8', 'email:9'])
    expect(s().tabs[0].draft).toEqual({ dirty: true, bodyHtml: '丙' })
    expect(s().tabs[1].draft).toBeUndefined()
    expect(s().domain).toBe('today')
    expect(s().maxTabs).toBe(10)
  })

  test('🔴 同一封重复出现：草稿在哪一条上都留得住', async () => {
    const { s } = await boot({ v: 1, tabs: [tab('email', 1), tab('email', 1, draft('丁'))] })
    expect(s().tabs).toHaveLength(1)
    expect(s().tabs[0].draft).toEqual({ dirty: true, bodyHtml: '丁' })
  })

  test('🔴 超过上限的存档：先丢没有草稿的，有草稿的再旧也留下', async () => {
    const tabs = [
      tab('email', 1, { ...draft('最旧'), lastActiveAt: 1 }),
      ...Array.from({ length: 14 }, (_, i) => tab('email', 10 + i))
    ]
    const { s, MAX_TABS_MAX } = await boot({ v: 1, tabs, active: 'main' })
    expect(s().tabs).toHaveLength(MAX_TABS_MAX)
    expect(s().tabs[0].draft).toEqual({ dirty: true, bodyHtml: '最旧' })
  })

  test('没发过第一条的对话：写了字的重启后还在，空的不恢复', async () => {
    const { s } = await boot({
      v: 1,
      tabs: [tab('chat', -1, { draft: { text: '没发出去的话' } }), tab('chat', -2)],
      active: 'main'
    })
    expect(s().tabs.map((t) => t.id)).toEqual(['chat:-1'])
    expect(s().tabs[0].draft).toEqual({ text: '没发出去的话' })

    // 之后新开的对话不会撞上留下来的这个临时编号。
    const { nextTempChatId } = await import('@shared/state/active-chat')
    expect(nextTempChatId()).toBeLessThan(-1)
  })

  test('搜索页和内置浏览器归到邮件；停在它们上面时还停在它们上面', async () => {
    const { s, selectActiveTab, tabDomain } = await boot({
      v: 1,
      tabs: [tab('email', 1), tab('search', 0), tab('browser', 0)],
      active: 'browser:0',
      mainPage: 'teams'
    })
    expect(s().tabs.map(tabDomain)).toEqual(['mail', 'mail', 'mail'])
    expect(s().domain).toBe('mail')
    expect(selectActiveTab(s())?.kind).toBe('browser')
  })

  test('不是 JSON：从空的开始', async () => {
    const { s } = await boot('{oops')
    expect(s().tabs).toEqual([])
  })
})
