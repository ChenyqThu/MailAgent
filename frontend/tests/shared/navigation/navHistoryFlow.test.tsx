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
import { MAIN_SLOT, useTabWorkspace } from '@shared/state/tab-workspace'
import { closeObjectTab } from '@shared/state/tab-workspace-bridge'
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
        '/matters',
        '/contacts',
        '/settings',
        '/admin/calendar',
        '/search'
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
    active: MAIN_SLOT,
    mainPage: 'today',
    maxTabs: 8,
    closedStack: []
  })
  useActiveEmail.setState({ activeInternalId: null, navTargetId: null })
  useEmailFilter.setState({ view: 'inbox', customMailbox: null })
  useMatterWorkspace.setState(useMatterWorkspace.getInitialState(), true)
  _resetMatterIdentityForTest()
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

  test('标签满了又都锁着，那封邮件打不开：停在原处，位置不动', async () => {
    const { go, step, path } = await mount()
    await go('/', { view: 'inbox' })
    await step(() => useActiveEmail.getState().setActive(1))
    await go('/today')
    const { index } = useNavHistory.getState()
    await step(() => {
      useTabWorkspace.setState({ tabs: [], maxTabs: 1 })
      useTabWorkspace.getState().openTab('matter', 9, '事项')
      useTabWorkspace.setState((s) => ({
        tabs: s.tabs.map((tab) => ({ ...tab, locked: true, preview: false })),
        active: MAIN_SLOT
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
})
