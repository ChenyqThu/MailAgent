// @vitest-environment happy-dom
// 设置的左列：大类和子页的展开与选中、搜索、⌘F。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const { location, navigate, gates } = vi.hoisted(() => ({
  location: { pathname: '/settings', search: {} as Record<string, string> },
  navigate: vi.fn(),
  gates: { matters: true, providers: true }
}))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useRouterState: ({ select }: { select(state: unknown): unknown }) => select({ location })
}))
vi.mock('@shared/components/matters/hooks', () => ({ useMattersEnabled: () => gates.matters }))
vi.mock('@shared/hooks/useLlmProviders', () => ({
  useProviderRegistryEnabled: () => gates.providers
}))

import i18n from '@shared/i18n'
import { useFolderDraftStore } from '@shared/components/settings/parts/folderDraft'
import { SettingsNav } from '@shared/components/settings/SettingsNav'
import { useEnvStore } from '@shared/state/env'
import { useNavShell } from '@shared/state/nav-shell'

await i18n.changeLanguage('zh-CN')

const at = (search: Record<string, string>): void => {
  location.search = search
}
const row = (name: string | RegExp): HTMLElement => screen.getByRole('button', { name })
const box = (): HTMLInputElement => screen.getByRole('combobox')
const type = (value: string): void => {
  fireEvent.change(box(), { target: { value } })
}

beforeEach(() => {
  at({})
  navigate.mockReset()
  gates.matters = true
  gates.providers = true
  useEnvStore.setState({ state: { status: 'error', message: 'x' } } as never)
  useNavShell.setState({ mode: 'fixed', domain: 'settings', drawerOpen: false, railHidden: false })
})
afterEach(() => {
  cleanup()
  useFolderDraftStore.getState().setDraft(null)
})

describe('大类和子页', () => {
  test('只展开当前页所在的大类；选中的是子页，大类不算选中', () => {
    at({ tab: 'ai', section: 'rules' })
    render(<SettingsNav peek={false} />)
    expect(row('模型与 AI').getAttribute('aria-expanded')).toBe('true')
    expect(row('账户与同步').getAttribute('aria-expanded')).toBe('false')
    expect(row('审批与规则').getAttribute('aria-current')).toBe('page')
    expect(document.querySelectorAll('[aria-current="page"], .row-selected')).toHaveLength(1)
  })

  test('点大类打开它的第一页，点子页打开那一页', () => {
    at({ tab: 'ai', section: 'rules' })
    render(<SettingsNav peek={false} />)
    fireEvent.click(row('账户与同步'))
    expect(navigate).toHaveBeenLastCalledWith({
      to: '/settings',
      search: { tab: 'accounts', section: 'mail' }
    })
    fireEvent.click(row('技能'))
    expect(navigate).toHaveBeenLastCalledWith({
      to: '/settings',
      search: { tab: 'ai', section: 'skills' }
    })
  })

  test('实验室只有一页：不带箭头，自己就是选中行', () => {
    at({ tab: 'labs' })
    render(<SettingsNav peek={false} />)
    expect(row('实验室').hasAttribute('aria-expanded')).toBe(false)
    expect(row('实验室').getAttribute('aria-current')).toBe('page')
  })

  test('关掉的功能不列出来', () => {
    gates.matters = false
    gates.providers = false
    at({ tab: 'ai' })
    render(<SettingsNav peek={false} />)
    expect(screen.queryByRole('button', { name: '事项' })).toBeNull()
    expect(screen.queryByRole('button', { name: '模型服务商' })).toBeNull()
    expect(row('默认模型')).toBeTruthy()
  })

  test('文件夹有没保存的改动：展开时提醒在子页上，收起时提醒在大类上', () => {
    useFolderDraftStore.getState().setDraft({ base: [], order: ['Projects'] })
    at({ tab: 'accounts', section: 'mail' })
    const { rerender } = render(<SettingsNav peek={false} />)
    const dot = i18n.t('settings.unsavedBar.dot')
    expect(within(row(/^文件夹/)).getByRole('img', { name: dot })).toBeTruthy()
    expect(within(row(/^账户与同步/)).queryByRole('img')).toBeNull()

    at({ tab: 'general' })
    rerender(<SettingsNav peek={false} />)
    expect(within(row(/^账户与同步/)).getByRole('img', { name: dot })).toBeTruthy()
  })

  test('在连接器的几页之间切换时保留选中项，去别的大类就不带', () => {
    at({ tab: 'connectors', section: 'connectors', item: 'connector:notion' })
    render(<SettingsNav peek={false} />)
    fireEvent.click(row('对外 MCP 服务'))
    expect(navigate).toHaveBeenLastCalledWith({
      to: '/settings',
      search: { tab: 'connectors', section: 'mcp', item: 'connector:notion' }
    })
    fireEvent.click(row('实验室'))
    expect(navigate).toHaveBeenLastCalledWith({
      to: '/settings',
      search: { tab: 'labs', section: 'labs' }
    })
  })
})

describe('搜索', () => {
  test('结果替换大类列表，分「页面」「设置项」，第二行写在哪里；清空后回到列表', () => {
    render(<SettingsNav peek={false} />)
    type('通知')
    expect(screen.queryByRole('button', { name: '实验室' })).toBeNull()
    const pages = screen.getByRole('group', { name: '页面' })
    expect(within(pages).getAllByRole('option')[0].textContent).toBe('系统通知与菜单栏通知与常驻')
    const items = screen.getByRole('group', { name: '设置项' })
    expect(within(items).getByRole('option', { name: /邮件通知/ }).textContent).toBe(
      '邮件通知通知与常驻 · 分场景渠道'
    )

    fireEvent.click(row(i18n.t('settings.clear')))
    expect(box().value).toBe('')
    expect(document.activeElement).toBe(box())
    expect(row('实验室')).toBeTruthy()
  })

  test('只有设置项的名字命中时，设置项排在页面前面，回车打开的就是它', () => {
    render(<SettingsNav peek={false} />)
    type('日志')
    expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual([
      '设置项',
      '页面'
    ])
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(navigate).toHaveBeenCalledWith({
      to: '/settings',
      search: { tab: 'realtime', section: 'live', anchor: 'settings-realtime-log-level' }
    })
  })

  test('↑↓ 首尾相接，选中的结果报给读屏；选定后清空搜索词，并通知页面滚到那一节', () => {
    const anchors: string[] = []
    const onFocusAnchor = (event: Event): void => {
      anchors.push((event as CustomEvent<string>).detail)
    }
    window.addEventListener('mailagent:focus-anchor', onFocusAnchor)
    render(<SettingsNav peek={false} />)
    type('通知')
    const options = screen.getAllByRole('option')
    expect(box().getAttribute('aria-activedescendant')).toBe(options[0].id)
    fireEvent.keyDown(box(), { key: 'ArrowUp' })
    expect(box().getAttribute('aria-activedescendant')).toBe(options.at(-1)?.id)
    fireEvent.keyDown(box(), { key: 'ArrowDown' })
    fireEvent.keyDown(box(), { key: 'ArrowDown' })
    expect(options[1].getAttribute('aria-selected')).toBe('true')

    fireEvent.click(screen.getByRole('option', { name: /^邮件通知/ }))
    window.removeEventListener('mailagent:focus-anchor', onFocusAnchor)
    expect(anchors).toEqual(['settings-notifications-mail'])
    expect(box().value).toBe('')
    expect(box().hasAttribute('aria-activedescendant')).toBe(false)
  })

  test('输入法组词时的回车不跳转，Esc 不清空搜索词', () => {
    render(<SettingsNav peek={false} />)
    type('Cloudflare')
    fireEvent.keyDown(box(), { key: 'Enter', isComposing: true, keyCode: 229 })
    fireEvent.keyDown(box(), { key: 'Escape', isComposing: true, keyCode: 229 })
    expect(navigate).not.toHaveBeenCalled()
    expect(box().value).toBe('Cloudflare')

    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(navigate).toHaveBeenCalledTimes(1)
  })

  test('Esc 先清空搜索词，不连带关掉抽屉；再按一次才交给外层', () => {
    const outer = vi.fn()
    document.addEventListener('keydown', outer)
    render(<SettingsNav peek={false} />)
    act(() => box().focus())
    type('签名')
    fireEvent.keyDown(box(), { key: 'Escape' })
    expect(box().value).toBe('')
    expect(outer).not.toHaveBeenCalled()

    fireEvent.keyDown(box(), { key: 'Escape' })
    document.removeEventListener('keydown', outer)
    expect(outer).toHaveBeenCalledTimes(1)
    expect(document.activeElement).not.toBe(box())
  })

  test('没有结果时给出常用入口，方向键和回车照常可用', () => {
    render(<SettingsNav peek={false} />)
    type('zzzz-没有这个设置')
    expect(screen.getByText('未找到匹配的设置项')).toBeTruthy()
    expect(screen.getAllByRole('option')).toHaveLength(3)
    fireEvent.keyDown(box(), { key: 'ArrowDown' })
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(navigate).toHaveBeenCalledWith({
      to: '/settings',
      search: { tab: 'accounts', section: 'signature' }
    })
  })

  test('窄屏抽屉里选定结果后，抽屉收起', () => {
    useNavShell.setState({ mode: 'drawer', drawerOpen: true })
    render(<SettingsNav peek={false} />)
    type('签名')
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(useNavShell.getState().drawerOpen).toBe(false)
  })
})

describe('⌘F', () => {
  const pressFind = (): boolean => fireEvent.keyDown(document.body, { key: 'f', metaKey: true })

  test('左列收着时先展开，再聚焦并选中原有文字', async () => {
    render(<SettingsNav peek={false} />)
    type('签名')
    act(() => useNavShell.getState().setCollapsed('settings', true))
    act(() => void pressFind())
    expect(useNavShell.getState().prefs.settings?.collapsed).toBe(false)
    await waitFor(() => expect(document.activeElement).toBe(box()))
    expect([box().selectionStart, box().selectionEnd]).toEqual([0, 2])
  })

  test('悬停浮出的那一份不接这个快捷键', () => {
    render(<SettingsNav peek />)
    pressFind()
    expect(document.activeElement).not.toBe(box())
  })
})
