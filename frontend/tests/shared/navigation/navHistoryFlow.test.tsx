// @vitest-environment happy-dom
//
// 前进后退接上真的路由和标签 store 之后：跨主菜单记录、退回去恢复、被拦下时停在原处、快捷键。

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider
} from '@tanstack/react-router'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => ({}) }))

import { GlobalShortcuts } from '@shared/components/keyboard/GlobalShortcuts'
import {
  _resetMatterIdentityForTest,
  registerMatterIdentity
} from '@shared/components/matters/matterTabIdentity'
import { useMatterWorkspace } from '@shared/components/matters/matterWorkspaceStore'
import { resetTasksView, useTasksView } from '@shared/components/tasks/tasksStore'
import { __resetDomainLocations } from '@shared/navigation/domain-location'
import {
  goBack,
  goForward,
  goToHistory,
  useHistoryPage,
  useHistoryRestore,
  useNavHistoryRecorder
} from '@shared/navigation/useNavHistory'
import { useTabRouteSync } from '@shared/navigation/useTabRouteSync'
import { useActiveEmail } from '@shared/state/active-email'
import { useEmailFilter } from '@shared/state/email-filter'
import { __resetNavHistoryForTest, DWELL_MS, useNavHistory } from '@shared/state/nav-history'
import { __resetNavShellForTest } from '@shared/state/nav-shell'
import { openUrlInBuiltInBrowser } from '@shared/state/open-in-browser'
import { BROWSER_TAB_ID, selectActiveId, useTabWorkspace } from '@shared/state/tab-workspace'
import { closeObjectTab, requestCloseTab } from '@shared/state/tab-workspace-bridge'
import { useState } from 'react'

let clock = 1_000_000

function Root(): React.ReactElement {
  useTabRouteSync()
  useNavHistoryRecorder()
  return (
    <>
      <GlobalShortcuts />
      <Outlet />
    </>
  )
}

function MailPage(): null {
  useHistoryRestore('mail', () => true)
  return null
}

let pickContact: (id: number) => void
let typeContactQuery: (q: string) => void
/** 状态在组件里的页面。 */
function ContactsPage(): React.ReactElement {
  const [id, setId] = useState<number | null>(null)
  const [query, setQuery] = useState('')
  pickContact = setId
  typeContactQuery = setQuery
  useHistoryPage('contacts', { item: id, title: `联系人 ${id}`, view: { query } }, (item, view) => {
    setId(item as number | null)
    setQuery(view.query)
  })
  return <div data-testid="contacts">{`${id}/${query}`}</div>
}

async function mount() {
  const rootRoute = createRootRoute({ component: Root })
  const pages = { '/': MailPage, '/contacts': ContactsPage } as Record<
    string,
    () => React.ReactElement | null
  >
  const router = createRouter({
    routeTree: rootRoute.addChildren(
      [
        '/',
        '/today',
        '/tasks',
        '/matters',
        '/contacts',
        '/settings',
        '/admin/calendar',
        '/search',
        '/browser'
      ].map((path) =>
        createRoute({
          getParentRoute: () => rootRoute,
          path,
          component: pages[path] ?? (() => null)
        })
      )
    ),
    history: createMemoryHistory({ initialEntries: ['/today'] })
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>
  )
  const go = async (to: string, search: Record<string, unknown> = {}): Promise<void> => {
    clock += DWELL_MS * 2
    await act(async () => {
      await router.navigate({ to, search } as never)
    })
  }
  const step = async (run: () => void): Promise<void> => {
    clock += DWELL_MS * 2
    await act(async () => run())
  }
  await waitFor(() => expect(useNavHistory.getState().entries).toHaveLength(1))
  return { router, go, step, path: () => router.state.location.pathname }
}

const trail = (): string[] =>
  useNavHistory.getState().entries.map(({ place, item }) => `${place}:${item ?? ''}`)

beforeEach(() => {
  vi.spyOn(Date, 'now').mockImplementation(() => clock)
  ;(window as unknown as { electron?: unknown }).electron = { process: { platform: 'darwin' } }
  __resetDomainLocations()
  __resetNavHistoryForTest()
  __resetNavShellForTest()
  useTabWorkspace.setState({
    tabs: [],
    domain: 'today',
    selected: {},
    maxTabs: 8,
    closedStack: []
  })
  useActiveEmail.setState({ activeInternalId: null, navTargetId: null })
  useEmailFilter.setState({ view: 'inbox', customMailbox: null })
  useMatterWorkspace.setState(useMatterWorkspace.getInitialState(), true)
  _resetMatterIdentityForTest()
  resetTasksView()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  delete (window as unknown as { electron?: unknown }).electron
})

describe('前进后退', () => {
  test('跨主菜单记到具体条目；后退、前进都回到那一条，历史不变长', async () => {
    const { go, step, path } = await mount()
    await go('/', { view: 'inbox' })
    await step(() => useActiveEmail.getState().setActive(1, { title: '甲' }))
    await step(() => useActiveEmail.getState().setActive(2, { title: '乙' }))
    await go('/settings', { tab: 'accounts' })
    const full = trail()
    expect(full.slice(-3)).toEqual(['mail:1', 'mail:2', 'settings:accounts'])

    await step(goBack)
    await waitFor(() => expect(path()).toBe('/'))
    expect(useActiveEmail.getState().activeInternalId).toBe(2)
    await step(goBack)
    expect(useActiveEmail.getState().activeInternalId).toBe(1)
    await step(goForward)
    await step(goForward)
    await waitFor(() => expect(path()).toBe('/settings'))
    expect(trail()).toEqual(full)
    expect(useNavHistory.getState().index).toBe(full.length - 1)
  })

  test('状态在组件里的页面：条目和搜索词都回到离开时的样子', async () => {
    const { go, step, path } = await mount()
    await go('/contacts')
    await step(() => pickContact(5))
    await step(() => typeContactQuery('李'))
    await go('/today')
    await step(goBack)
    await waitFor(() => expect(path()).toBe('/contacts'))
    await waitFor(() =>
      expect(document.querySelector('[data-testid="contacts"]')?.textContent).toBe('5/李')
    )
    expect(trail().at(-2)).toBe('contacts:5')
    expect(useNavHistory.getState().index).toBe(trail().length - 2)
  })

  test('回到事项：还是那一件，搜索词也在', async () => {
    registerMatterIdentity(7, 'mt_7')
    const { go, step, path } = await mount()
    await go('/matters')
    await step(() => {
      useMatterWorkspace.getState().markInitialSelectionApplied()
      useMatterWorkspace.getState().selectMatter('mt_7', { title: '续约' })
      useMatterWorkspace.getState().setSearch('续')
    })
    await go('/today')
    act(() => {
      useMatterWorkspace.getState().setSearch('')
      useMatterWorkspace.setState({ selectedId: null })
    })
    await step(goBack)
    await waitFor(() => expect(path()).toBe('/matters'))
    expect(useMatterWorkspace.getState()).toMatchObject({ selectedId: 'mt_7', search: '续' })
    expect(useNavHistory.getState().replay).toBeNull()
  })

  test('回到任务页看过的那一条，筛选也是当时的；页面自己选的不多记一步', async () => {
    const { go, step, path } = await mount()
    const tasks = useTasksView.getState()
    await go('/tasks', { item: 3 })
    await step(() => tasks.select(1, { auto: true }))
    await step(() => tasks.select(2))
    await step(() => tasks.setFilter('mine'))
    await step(() => tasks.select('later:31'))
    expect(trail()).toEqual(['today:', 'tasks:1', 'tasks:2', 'tasks:later:31'])
    await go('/today')
    act(() => tasks.setFilter('all'))
    await step(goBack)
    await waitFor(() => expect(path()).toBe('/tasks'))
    expect(useTasksView.getState()).toMatchObject({ selected: 'later:31', filter: 'mine' })
    await step(goBack)
    expect(useTasksView.getState().selected).toBe(2)
  })

  test('任务在同一个标签里换过之后再后退：标签跟着回到上一条', async () => {
    const { go, step, path } = await mount()
    const tasks = useTasksView.getState()
    const strip = (): string[] => useTabWorkspace.getState().tabs.map((tab) => tab.id)
    await go('/tasks')
    await step(() => tasks.open(1, { title: '甲' }))
    await step(() => tasks.open(2, { title: '乙' }))
    expect(strip()).toEqual(['task:2'])
    await go('/today')
    await step(goBack)
    await waitFor(() => expect(path()).toBe('/tasks'))
    expect(useTasksView.getState().selected).toBe(2)
    await step(goBack)
    expect(useTasksView.getState().selected).toBe(1)
    expect(strip()).toEqual(['task:1'])
    await step(goForward)
    expect(strip()).toEqual(['task:2'])
  })

  test('回到还没选事项的那一步：选中和标签高亮一起清掉，标签留着', async () => {
    registerMatterIdentity(7, 'mt_7')
    const { go, step } = await mount()
    await go('/matters')
    await step(() => useMatterWorkspace.getState().markInitialSelectionApplied())
    await step(() => useMatterWorkspace.getState().selectMatter('mt_7', { title: '续约' }))
    await step(goBack)
    expect(useMatterWorkspace.getState().selectedId).toBeNull()
    expect(selectActiveId(useTabWorkspace.getState())).toBeNull()
    expect(useTabWorkspace.getState().tabs.map((tab) => tab.id)).toEqual(['matter:7'])
    await step(goForward)
    expect(useMatterWorkspace.getState().selectedId).toBe('mt_7')
    expect(selectActiveId(useTabWorkspace.getState())).toBe('matter:7')
  })

  test('标签满了又都锁着，那封邮件打不开：停在原处，位置不动', async () => {
    const { go, step, path } = await mount()
    await go('/', { view: 'inbox' })
    await step(() => useActiveEmail.getState().setActive(1))
    await go('/today')
    const { index } = useNavHistory.getState()
    await step(() => {
      useTabWorkspace.getState().openTab('email', 9, '写到一半')
      useTabWorkspace.setState((s) => ({
        tabs: s.tabs.filter((tab) => tab.targetId === 9).map((tab) => ({ ...tab, locked: true })),
        domain: 'today',
        maxTabs: 1
      }))
    })
    await step(() => goToHistory(index - 1))
    expect(path()).toBe('/today')
    expect(useNavHistory.getState().index).toBe(index)
    expect(useNavHistory.getState().replay).toBeNull()
  })

  test('那封邮件已经被删：它的记录随标签一起去掉，后退不会撞上它', async () => {
    const { go, step } = await mount()
    await go('/', { view: 'inbox' })
    await step(() => useActiveEmail.getState().setActive(1))
    await step(() => useActiveEmail.getState().setActive(2))
    await go('/today')
    await step(() => closeObjectTab('email', 2))
    expect(trail()).not.toContain('mail:2')
    await step(goBack)
    expect(useActiveEmail.getState().activeInternalId).toBe(1)
  })

  test('⌘[ ⌘] 走一步；输入法选词、对话框里都不算', async () => {
    const { go, path } = await mount()
    await go('/settings', { tab: 'general' })
    const press = async (init: KeyboardEventInit, target: Element = document.body) =>
      act(async () => void fireEvent.keyDown(target, init))

    await press({ key: '[', metaKey: true, isComposing: true })
    const dialog = document.createElement('div')
    dialog.setAttribute('aria-modal', 'true')
    document.body.appendChild(dialog)
    await press({ key: '[', metaKey: true }, dialog)
    dialog.remove()
    expect(path()).toBe('/settings')

    await press({ key: '[', metaKey: true })
    await waitFor(() => expect(path()).toBe('/today'))
    await press({ key: ']', metaKey: true })
    await waitFor(() => expect(path()).toBe('/settings'))
  })

  test('没有标签的主菜单里点链接：整页打开内置浏览器，关掉后回到来的那一页', async () => {
    const { go, step, path } = await mount()
    await go('/', { view: 'inbox' })
    await go('/contacts')
    await step(() => pickContact(5))
    await step(() => void openUrlInBuiltInBrowser('https://example.com'))
    await waitFor(() => expect(path()).toBe('/browser'))
    expect(useTabWorkspace.getState().domain).toBe('contacts')

    await step(() => void requestCloseTab(BROWSER_TAB_ID))
    await waitFor(() => expect(path()).toBe('/contacts'))
    await waitFor(() =>
      expect(document.querySelector('[data-testid="contacts"]')?.textContent).toBe('5/')
    )
    expect(useTabWorkspace.getState().tabs).toEqual([])
  })

  test('在邮件里打开内置浏览器：归邮件的标签条，关掉后停到邮件剩下的标签，不离开邮件', async () => {
    const { go, step, path } = await mount()
    await go('/contacts')
    await go('/', { view: 'inbox' })
    await step(() => useActiveEmail.getState().setActive(1))
    await step(() => void openUrlInBuiltInBrowser('https://example.com'))
    await waitFor(() => expect(path()).toBe('/browser'))
    expect(useTabWorkspace.getState().domain).toBe('mail')

    await step(() => void requestCloseTab(BROWSER_TAB_ID))
    await waitFor(() => expect(path()).toBe('/'))
    expect(selectActiveId(useTabWorkspace.getState())).toBe('email:1')
  })

  test('切走再回来还是原来那个标签，历史里不多出一条', async () => {
    const { go, step, path } = await mount()
    await go('/', { view: 'inbox' })
    await step(() => void useTabWorkspace.getState().openTab('email', 1))
    await step(() => void useTabWorkspace.getState().openTab('email', 2))
    await step(() => useTabWorkspace.getState().activateTab('email:1'))
    await go('/contacts')
    const { length } = trail()
    await step(goBack)
    await waitFor(() => expect(path()).toBe('/'))
    expect(selectActiveId(useTabWorkspace.getState())).toBe('email:1')
    expect(trail()).toHaveLength(length)
  })
})
