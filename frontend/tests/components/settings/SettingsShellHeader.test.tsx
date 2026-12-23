// @vitest-environment happy-dom
// 设置页外壳：打开哪一页、顶部固定区（操作条、重启横幅）、页内跳转换页。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const { search, gates, navigate, restart } = vi.hoisted(() => ({
  search: { tab: 'general' } as Record<string, string>,
  gates: { matters: true, providers: true },
  navigate: vi.fn(),
  restart: vi.fn()
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate, useSearch: () => search }))
const fakeApi = vi.hoisted(() => ({ services: { restart, status: vi.fn() } }))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => fakeApi }))
vi.mock('@shared/components/matters/hooks', () => ({ useMattersEnabled: () => gates.matters }))
vi.mock('@shared/hooks/useLlmProviders', () => ({
  useProviderRegistryEnabled: () => gates.providers
}))

// 每页放什么由各页自己的测试管，这里只看外壳挑中了哪一页。
vi.mock('@shared/components/settings/SettingsPageContent', async () => {
  const { AI_TAB_ANCHOR_IDS, SETTINGS_ANCHORS } = await import('@shared/lib/settingsTabs')
  return {
    SettingsPageContent: ({ page }: { page: string }) => (
      <div data-testid="page">
        {page}
        {page === 'general/about' ? <div id={SETTINGS_ANCHORS.updates} /> : null}
        {page === 'ai/rules' ? <div id={AI_TAB_ANCHOR_IDS.execPolicy} /> : null}
      </div>
    )
  }
})

import i18n from '@shared/i18n'
import { scrollToAnchorWhenReady } from '@shared/components/settings/aiTabAnchors'
import { SettingsShell } from '@shared/components/settings/SettingsShell'
import { usePageDraft, useSettingsDraft } from '@shared/components/settings/parts/pageDraft'
import { AI_TAB_ANCHOR_IDS } from '@shared/lib/settingsTabs'
import { useEnvStore } from '@shared/state/env'
import { useRestartStore } from '@shared/state/restart'

await i18n.changeLanguage('zh-CN')

const at = (next: Record<string, string>): void => {
  for (const key of Object.keys(search)) delete search[key]
  Object.assign(search, next)
}
const shownPage = (): string | null => screen.getByTestId('page').textContent

beforeEach(() => {
  at({ tab: 'general' })
  gates.matters = true
  gates.providers = true
  navigate.mockReset()
  useEnvStore.setState({ state: { status: 'error', message: 'x' } } as never)
  useRestartStore.setState({ restarting: false })
  useRestartStore.getState().clearRestart()
})
afterEach(cleanup)

const header = (): HTMLElement => document.querySelector('[data-settings-bar]') as HTMLElement

describe('重启横幅', () => {
  test('在顶部固定区里；「稍后提醒」收成一行，待生效的改动留着', () => {
    render(<SettingsShell />)
    expect(screen.queryByRole('button', { name: '立即重启' })).toBeNull()
    act(() => useRestartStore.getState().markRestartRequired(['LOG_LEVEL', 'SYNC_DATE_MODE']))
    expect(within(header()).getByText('日志级别、写入 Notion 的范围')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '稍后提醒' }))
    expect(screen.queryByText('LOG_LEVEL, SYNC_DATE_MODE')).toBeNull()
    expect(useRestartStore.getState().changedKeys).toHaveLength(2)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '立即重启' }))

    fireEvent.click(screen.getByRole('button', { name: '2 项更改等待重启后生效' }))
    expect(screen.getByText('日志级别、写入 Notion 的范围')).toBeTruthy()
  })

  test('顶部固定区的高度写进变量，供锚点避让', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(87)
    render(<SettingsShell />)
    const content = header().parentElement as HTMLElement
    expect(content.style.getPropertyValue('--settings-header-h')).toBe('87px')
    height.mockRestore()
  })
})

describe('打开哪一页', () => {
  test('一次只显示一页：页标题、一句说明，固定条写着所在的大类', () => {
    at({ tab: 'ai', section: 'rules' })
    render(<SettingsShell />)
    expect(shownPage()).toBe('ai/rules')
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual([
      '审批与规则'
    ])
    expect(screen.getByText(i18n.t('settings.pages.ai.rules.intro'))).toBeTruthy()
    expect(within(header()).getByText('模型与 AI')).toBeTruthy()
  })

  test('旧链接只写了大类：打开第一页；内置工具组的链接打开内置工具页', () => {
    at({ tab: 'accounts' })
    const { unmount } = render(<SettingsShell />)
    expect(shownPage()).toBe('accounts/mail')
    unmount()
    at({ tab: 'connectors', item: 'builtin:mail_ops' })
    render(<SettingsShell />)
    expect(shownPage()).toBe('connectors/tools')
  })

  test('模型服务商没开放时，指向它的链接退到同一大类的第一页', () => {
    gates.providers = false
    at({ tab: 'ai', section: 'providers' })
    render(<SettingsShell />)
    expect(shownPage()).toBe('ai/models')
  })

  test('旧的 island 链接落到「关于与更新」并聚焦', async () => {
    at({ tab: 'island' })
    render(<SettingsShell />)
    expect(shownPage()).toBe('general/about')
    await waitFor(() => expect(document.activeElement?.id).toBe('settings-general-updates'))
  })

  test('页内跳转的目标在别的页：先换页；就在这一页时不导航', () => {
    at({ tab: 'ai', section: 'capabilities' })
    const { unmount } = render(<SettingsShell />)
    act(() => scrollToAnchorWhenReady(AI_TAB_ANCHOR_IDS.execPolicy))
    expect(navigate).toHaveBeenCalledWith({
      to: '/settings',
      search: { tab: 'ai', section: 'rules', anchor: AI_TAB_ANCHOR_IDS.execPolicy },
      replace: true
    })
    unmount()

    navigate.mockReset()
    at({ tab: 'ai', section: 'rules' })
    render(<SettingsShell />)
    act(() => scrollToAnchorWhenReady(AI_TAB_ANCHOR_IDS.execPolicy))
    expect(navigate).not.toHaveBeenCalled()
  })
})

describe('没保存的内容', () => {
  function Drafts(): React.ReactElement {
    const [kept, setKept] = usePageDraft('test-kept', '')
    const [scoped, setScoped] = useSettingsDraft('test-scoped', '')
    return (
      <>
        <input aria-label="kept" value={kept} onChange={(e) => setKept(e.target.value)} />
        <input aria-label="scoped" value={scoped} onChange={(e) => setScoped(e.target.value)} />
      </>
    )
  }
  const values = (): string[] =>
    ['kept', 'scoped'].map((label) => (screen.getByLabelText(label) as HTMLInputElement).value)

  test('换子页时都留着，离开设置后清掉只留到离开设置的那一类', () => {
    const shell = render(<SettingsShell />)
    const drafts = render(<Drafts />)
    for (const label of ['kept', 'scoped']) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: label } })
    }
    at({ tab: 'ai', section: 'rules' })
    shell.rerender(<SettingsShell />)
    expect(shownPage()).toBe('ai/rules')
    expect(values()).toEqual(['kept', 'scoped'])
    shell.unmount()
    drafts.rerender(<Drafts />)
    expect(values()).toEqual(['kept', ''])
  })
})

describe('.env 没读出来', () => {
  test('页面顶部统一说明，并能重新加载', () => {
    const refresh = vi.fn(async () => {})
    useEnvStore.setState({
      state: {
        status: 'error',
        error: 'EACCES',
        cause: Object.assign(new Error('EACCES'), { code: 'E_INTERNAL' })
      },
      refresh
    })
    render(<SettingsShell />)
    expect(screen.getByText('设置没读出来，暂时不能修改')).toBeTruthy()
    expect(screen.getByRole('button', { name: '复制详情' })).toBeTruthy()
    const before = refresh.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(refresh.mock.calls.length).toBe(before + 1)
  })
})
