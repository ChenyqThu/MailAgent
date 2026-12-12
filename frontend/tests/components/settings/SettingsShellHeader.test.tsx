// @vitest-environment happy-dom
// 设置页外壳：顶部固定区（搜索框、重启横幅、分节锚点条）和「关于与更新」的位置。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const { search, navigate, restart } = vi.hoisted(() => ({
  search: { tab: 'general' } as Record<string, string>,
  navigate: vi.fn(),
  restart: vi.fn()
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate, useSearch: () => search }))
const fakeApi = vi.hoisted(() => ({ services: { restart, status: vi.fn() } }))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => fakeApi }))
vi.mock('@shared/components/matters/hooks', () => ({ useMattersEnabled: () => true }))

vi.mock('@shared/components/settings/tabs/GeneralTab', () => ({ GeneralTab: () => null }))
vi.mock('@shared/components/settings/tabs/AccountsTab', () => ({ AccountsTab: () => null }))
vi.mock('@shared/components/settings/tabs/ConnectorsTab', () => ({
  ConnectorsTab: ({ onSectionChange }: { onSectionChange(section: 'mcp'): void }) => (
    <button onClick={() => onSectionChange('mcp')}>SWITCH_TO_MCP</button>
  )
}))
vi.mock('@shared/components/settings/tabs/MattersTab', () => ({ MattersTab: () => null }))
vi.mock('@shared/components/settings/tabs/NotificationsTab', () => ({
  NotificationsTab: () => null
}))
vi.mock('@shared/components/settings/tabs/IntegrationsTab', () => ({ IntegrationsTab: () => null }))
vi.mock('@shared/components/settings/tabs/RealtimeStorageTab', () => ({
  RealtimeStorageTab: () => null
}))
vi.mock('@shared/components/settings/tabs/RemoteAccessTab', () => ({ RemoteAccessTab: () => null }))
vi.mock('@shared/components/settings/tabs/SyncTab', () => ({ SyncTab: () => null }))
vi.mock('@shared/components/settings/tabs/LabsTab', () => ({ LabsTab: () => null }))
vi.mock('@shared/components/settings/tabs/AiTab', () => ({ AiTab: () => null }))
vi.mock('@shared/components/settings/tabs/UpdatesTab', () => ({
  UpdatesTab: () => <div>UPDATES</div>
}))

import i18n from '@shared/i18n'
import { SettingsShell } from '@shared/components/settings/SettingsShell'
import { useEnvStore } from '@shared/state/env'
import { useRestartStore } from '@shared/state/restart'

await i18n.changeLanguage('zh-CN')

beforeEach(() => {
  search.tab = 'general'
  useEnvStore.setState({ state: { status: 'error', message: 'x' } } as never)
  useRestartStore.setState({ restarting: false })
  useRestartStore.getState().clearRestart()
})
afterEach(cleanup)

const header = (): HTMLElement => screen.getByRole('combobox').closest('.sticky') as HTMLElement

describe('重启横幅', () => {
  test('和搜索框在同一个固定区；「稍后提醒」收成一行，待生效的改动留着', () => {
    render(<SettingsShell />)
    expect(screen.queryByRole('button', { name: '立即重启' })).toBeNull()
    act(() => useRestartStore.getState().markRestartRequired(['LOG_LEVEL', 'SYNC_DATE_MODE']))
    expect(within(header()).getByText('日志级别、同步范围')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '稍后提醒' }))
    expect(screen.queryByText('LOG_LEVEL, SYNC_DATE_MODE')).toBeNull()
    expect(useRestartStore.getState().changedKeys).toHaveLength(2)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '立即重启' }))

    fireEvent.click(screen.getByRole('button', { name: '2 项更改等待重启后生效' }))
    expect(screen.getByText('日志级别、同步范围')).toBeTruthy()
  })

  test('顶部固定区的高度写进变量，供锚点避让', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(87)
    render(<SettingsShell />)
    const content = header().parentElement as HTMLElement
    expect(content.style.getPropertyValue('--settings-header-h')).toBe('87px')
    height.mockRestore()
  })
})

describe('连接器与 MCP 服务', () => {
  test('切换分区时保留连接器页的选中项', () => {
    search.tab = 'connectors'
    search.item = 'connector:notion'
    render(<SettingsShell />)
    fireEvent.click(screen.getByText('SWITCH_TO_MCP'))
    expect(navigate).toHaveBeenLastCalledWith({
      to: '/settings',
      search: { tab: 'connectors', section: 'mcp', item: 'connector:notion' },
      replace: true
    })
    delete search.item
  })
})

describe('关于与更新', () => {
  test('在「通用」页底部，通知页不再有', () => {
    const { unmount } = render(<SettingsShell />)
    expect(screen.getByText('UPDATES').closest('#settings-general-updates')).toBeTruthy()
    unmount()
    search.tab = 'notifications'
    render(<SettingsShell />)
    expect(screen.queryByText('UPDATES')).toBeNull()
  })

  test('旧的 island 链接落到这里并聚焦', async () => {
    search.tab = 'island'
    render(<SettingsShell />)
    await waitFor(() => expect(document.activeElement?.id).toBe('settings-general-updates'))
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
