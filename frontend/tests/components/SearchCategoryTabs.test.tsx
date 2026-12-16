// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type * as DndCore from '@dnd-kit/core'

const dnd = vi.hoisted(() => ({
  end: (_active: string, _over: string | null): void => {},
  sensorCount: 0
}))

vi.mock('@dnd-kit/core', async (importOriginal) => ({
  ...(await importOriginal<typeof DndCore>()),
  DndContext: ({
    children,
    onDragEnd,
    sensors
  }: {
    children: React.ReactNode
    onDragEnd: (event: unknown) => void
    sensors?: unknown[]
  }) => {
    dnd.sensorCount = Array.isArray(sensors) ? sensors.length : 0
    dnd.end = (active, over) =>
      onDragEnd({ active: { id: active }, over: over ? { id: over } : null })
    return children
  }
}))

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

const gates = vi.hoisted(() => ({
  teams: true,
  matters: true,
  contacts: true
}))

vi.mock('@shared/components/teams/hooks', () => ({
  useTeamsEnabled: () => gates.teams
}))
vi.mock('@shared/components/matters/hooks', () => ({
  useMattersEnabled: () => gates.matters
}))
vi.mock('@shared/components/contacts/hooks', () => ({
  useContactsEnabled: () => ({ enabled: gates.contacts, loading: false })
}))

import i18n from '@shared/i18n'
import { SearchCategoryTabs } from '@shared/components/search/SearchCategoryTabs'
import {
  DEFAULT_SEARCH_TAB_ORDER,
  SEARCH_TAB_ORDER_STORAGE_KEY,
  _resetSearchTabForTest,
  reconcileSearchTabOrder,
  useSearchTabPage
} from '@shared/state/search-tab'

await i18n.changeLanguage('zh-CN')

beforeEach(() => {
  vi.stubGlobal('localStorage', localStorageStub)
  localStorageStub.clear()
  gates.teams = true
  gates.matters = true
  gates.contacts = true
  _resetSearchTabForTest()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('search-tab store & persistence', () => {
  test('默认顺序 email 排第一且默认激活 email；_resetSearchTabForTest 干净复位', () => {
    const state = useSearchTabPage.getState()
    expect(state.tabOrder).toEqual(['email', 'teams', 'library', 'matters', 'contacts'])
    expect(state.activeTab).toBe('email')

    state.setActiveTab('teams')
    state.reorderTabs(['library', 'email', 'teams', 'matters', 'contacts'])
    expect(useSearchTabPage.getState().activeTab).toBe('teams')
    expect(useSearchTabPage.getState().tabOrder[0]).toBe('library')
    expect(JSON.parse(memoryStore[SEARCH_TAB_ORDER_STORAGE_KEY])).toEqual([
      'library',
      'email',
      'teams',
      'matters',
      'contacts'
    ])

    _resetSearchTabForTest()
    expect(useSearchTabPage.getState().activeTab).toBe('email')
    expect(useSearchTabPage.getState().tabOrder).toEqual([...DEFAULT_SEARCH_TAB_ORDER])
  })

  test('reconcileSearchTabOrder 清洗未知 ID、去重并补齐缺失分类', () => {
    expect(reconcileSearchTabOrder(['teams', 'bogus', 'teams', 'library'])).toEqual([
      'teams',
      'library',
      'email',
      'matters',
      'contacts'
    ])
    expect(reconcileSearchTabOrder('not-an-array')).toEqual([...DEFAULT_SEARCH_TAB_ORDER])
  })
})

describe('SearchCategoryTabs', () => {
  test('仅渲染已启用的分类 Tab，展示 loading spinner 与 tabular-nums 计数徽标', () => {
    gates.teams = true
    gates.matters = false
    gates.contacts = true

    render(
      <SearchCategoryTabs
        counts={{ email: 14, teams: 50, library: 0, contacts: 3 }}
        hasMore={{ teams: true }}
        loading={{ teams: true, email: false }}
      />
    )

    expect(screen.getByTestId('search-tab-email').getAttribute('aria-selected')).toBe('true')
    expect(screen.getByTestId('search-tab-teams')).toBeTruthy()
    expect(screen.getByTestId('search-tab-library')).toBeTruthy()
    expect(screen.queryByTestId('search-tab-matters')).toBeNull()
    expect(screen.getByTestId('search-tab-contacts')).toBeTruthy()

    expect(screen.getByTestId('search-tab-loading-teams')).toBeTruthy()
    expect(screen.queryByTestId('search-tab-loading-email')).toBeNull()

    expect(screen.getByTestId('search-tab-count-email').textContent).toBe('14')
    expect(screen.getByTestId('search-tab-count-teams').textContent).toBe('50+')
    expect(screen.getByTestId('search-tab-count-library').textContent).toBe('0')
    expect(screen.getByTestId('search-tab-count-contacts').textContent).toBe('3')
  })

  test('点击 Tab 切换 activeTab；reorderTabs 重排后反映到 DOM 顺序与 localStorage', () => {
    render(<SearchCategoryTabs counts={{ email: 2, teams: 4 }} />)
    fireEvent.click(screen.getByTestId('search-tab-teams'))
    expect(useSearchTabPage.getState().activeTab).toBe('teams')
    expect(screen.getByTestId('search-tab-teams').getAttribute('aria-selected')).toBe('true')

    act(() => {
      useSearchTabPage.getState().reorderTabs(['teams', 'email', 'library', 'matters', 'contacts'])
    })
    const ids = screen
      .getAllByRole('tab')
      .map((el) => el.getAttribute('data-testid')?.replace('search-tab-', ''))
    expect(ids).toEqual(['teams', 'email', 'library', 'matters', 'contacts'])
  })

  test('DndContext onDragEnd 拖拽重排并持久化 tabOrder（隐藏分类不丢失）', () => {
    gates.matters = false
    render(<SearchCategoryTabs counts={{ email: 2, teams: 4 }} />)
    expect(dnd.sensorCount).toBe(2)

    act(() => {
      dnd.end('teams', 'email')
    })

    expect(useSearchTabPage.getState().tabOrder).toEqual([
      'teams',
      'email',
      'library',
      'matters',
      'contacts'
    ])
    expect(JSON.parse(memoryStore[SEARCH_TAB_ORDER_STORAGE_KEY])[0]).toBe('teams')
    const ids = screen
      .getAllByRole('tab')
      .map((el) => el.getAttribute('data-testid')?.replace('search-tab-', ''))
    expect(ids).toEqual(['teams', 'email', 'library', 'contacts'])
  })
})
