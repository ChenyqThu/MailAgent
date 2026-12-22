// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const { navigateMock } = vi.hoisted(() => ({
  navigateMock: vi.fn()
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
  useSearch: () => ({})
}))

vi.mock('@shared/components/connectors/ConnectorsConsolePage', () => ({
  ConnectorsConsolePage: () => (
    <div data-testid="connectors-console-mock">ConnectorsConsoleMock</div>
  )
}))

vi.mock('../../src/shared/components/settings/tabs/McpServiceTab', () => ({
  McpServiceTab: () => <div data-testid="mcp-service-mock">McpServiceMock</div>
}))

import i18n from '@shared/i18n'
import { clampSettingsTab, legacyAnchorForTab } from '@shared/lib/settingsTabs'
import { searchSettingsItems } from '@shared/components/settings/settingsSearchIndex'
import { SettingsSearchBar } from '@shared/components/settings/SettingsSearchBar'
import { ConnectorsTab } from '@shared/components/settings/tabs/ConnectorsTab'

await i18n.changeLanguage('zh-CN')

describe('Phase 2 — Settings tabs legacy redirects', () => {
  test('clampSettingsTab maps legacy tabs and clamps unknown values', () => {
    expect(clampSettingsTab('sync')).toBe('accounts')
    expect(clampSettingsTab('mcp')).toBe('connectors')
    expect(clampSettingsTab('remote')).toBe('realtime')
    expect(clampSettingsTab('island')).toBe('general')
    expect(clampSettingsTab('ai')).toBe('ai')
    expect(clampSettingsTab('integrations')).toBe('integrations')
    expect(clampSettingsTab('bogus')).toBe('general')
    expect(clampSettingsTab(undefined)).toBe('general')
  })

  test('legacyAnchorForTab returns expected section anchor IDs', () => {
    expect(legacyAnchorForTab('sync')).toBe('settings-accounts-sync')
    expect(legacyAnchorForTab('mcp')).toBe('settings-connectors-mcp')
    expect(legacyAnchorForTab('remote')).toBe('settings-realtime-remote')
    expect(legacyAnchorForTab('island')).toBe('settings-general-updates')
    expect(legacyAnchorForTab('ai')).toBeUndefined()
  })
})

describe('Phase 2 — Global settings search index & bar', () => {
  beforeEach(() => {
    navigateMock.mockReset()
  })

  afterEach(() => {
    cleanup()
  })

  test('每条设置在两种语言里都有显示名，按英文显示名也能搜到', () => {
    for (const entry of searchSettingsItems('', true)) {
      for (const lng of ['zh-CN', 'en-US']) {
        expect(i18n.exists(entry.titleKey, { lng, fallbackLng: false }), entry.titleKey).toBe(true)
      }
    }
    const en = i18n.getFixedT('en-US')
    expect(searchSettingsItems('context compaction', false, en).map((e) => e.id)).toEqual([
      'ai-cache-title-compact'
    ])
  })

  test.each([
    ['审批', 'ai-approval'],
    ['飞书机器人', 'ai-im-feishu'],
    ['安装技能', 'ai-skill-packs'],
    ['rules', 'ai-standing-docs'],
    ['白名单', 'ai-exec-policy']
  ])('搜「%s」落到自己的区块', (query, id) => {
    const hits = searchSettingsItems(query, false)
    const anchors = hits.map((entry) => entry.anchorId)
    expect(hits.map((entry) => entry.id)).toContain(id)
    expect(new Set(anchors).size).toBe(anchors.length)
  })

  test('searchSettingsItems matches Ollama, Cloudflare, DavMail, MCP and respects includeMatters', () => {
    expect(searchSettingsItems('Ollama', false).some((e) => e.tab === 'ai')).toBe(true)
    expect(
      searchSettingsItems('Cloudflare', false).some(
        (e) => e.tab === 'realtime' && e.anchorId === 'settings-realtime-remote'
      )
    ).toBe(true)
    expect(searchSettingsItems('DavMail', false).some((e) => e.tab === 'accounts')).toBe(true)
    expect(
      searchSettingsItems('MCP', false).some((e) => e.tab === 'connectors' && e.section === 'mcp')
    ).toBe(true)

    expect(searchSettingsItems('matters', false).some((e) => e.tab === 'matters')).toBe(false)
    expect(searchSettingsItems('matters', true).some((e) => e.tab === 'matters')).toBe(true)
  })

  test('输入法组词时的回车不跳转，Esc 不清空搜索词', () => {
    render(<SettingsSearchBar includeMatters={false} />)
    const input = screen.getByRole('combobox') as HTMLInputElement
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'Cloudflare' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true, keyCode: 229 })
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true, keyCode: 229 })
    expect(navigateMock).not.toHaveBeenCalled()
    expect(input.value).toBe('Cloudflare')

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(navigateMock).toHaveBeenCalledTimes(1)
  })

  test('Cmd+F focuses search bar, filters results, navigates and dispatches focus-anchor event', () => {
    const events: CustomEvent<string>[] = []
    const onFocusAnchor = (evt: Event) => events.push(evt as CustomEvent<string>)
    window.addEventListener('mailagent:focus-anchor', onFocusAnchor)

    try {
      render(<SettingsSearchBar includeMatters={false} />)
      const input = screen.getByRole('combobox') as HTMLInputElement

      fireEvent.keyDown(document.body, { key: 'f', metaKey: true })
      expect(document.activeElement).toBe(input)

      fireEvent.change(input, { target: { value: 'Cloudflare' } })
      const option = screen.getByRole('option', { name: /远程访问/ })
      expect(option.textContent).not.toContain('CF_AUDIENCE')
      fireEvent.click(option)

      expect(navigateMock).toHaveBeenCalledWith({
        to: '/settings',
        search: {
          tab: 'realtime',
          anchor: 'settings-realtime-remote'
        }
      })
      expect(events.map((e) => e.detail)).toEqual(['settings-realtime-remote'])
    } finally {
      window.removeEventListener('mailagent:focus-anchor', onFocusAnchor)
    }
  })
})

describe('搜索设置', () => {
  beforeEach(() => navigateMock.mockReset())
  afterEach(cleanup)

  test.each([
    ['签名', 'accounts-signature'],
    ['signature', 'accounts-signature'],
    ['日志', 'realtime-log-level'],
    ['LOG_LEVEL', 'realtime-log-level'],
    ['防休眠', 'realtime-keep-alive'],
    ['自动更新', 'general-auto-download'],
    ['版本', 'general-updates'],
    ['通知', 'notifications-feishu-alerts'],
    ['API Key', 'ai-providers'],
    ['本机 API 服务', 'realtime-remote-cloudflare'],
    ['local API service', 'realtime-remote-cloudflare'],
    ['文件夹', 'accounts-folder-sync'],
    ['历史邮件', 'accounts-history-sync'],
    ['菜单栏', 'notifications-desktop'],
    ['Dock', 'notifications-desktop'],
    ['会议提醒', 'notifications-meeting'],
    ['邮件通知', 'notifications-mail'],
    ['数据位置', 'realtime-data-location'],
    ['OCR', 'integrations-attachment-ocr'],
    ['命令行', 'integrations-cli-key'],
    ['运行统计', 'integrations-stats'],
    ['应用图标', 'general-appearance'],
    ['app icon', 'general-appearance'],
    ['深色', 'general-appearance'],
    ['暗色', 'general-appearance'],
    ['夜间', 'general-appearance'],
    ['dark mode', 'general-appearance'],
    ['字号', 'general-tab-workspace'],
    ['字体大小', 'general-tab-workspace'],
    ['行距', 'general-tab-workspace'],
    ['行间距', 'general-tab-workspace']
  ])('搜「%s」回车就到对应设置', (query, id) => {
    expect(searchSettingsItems(query, false, i18n.t)[0]?.id).toBe(id)
  })

  test('细分的设置项都有落点', () => {
    for (const id of [
      'accounts-folder-sync',
      'accounts-history-sync',
      'notifications-desktop',
      'notifications-mail',
      'notifications-meeting',
      'realtime-data-location',
      'integrations-attachment-ocr',
      'integrations-cli-key',
      'integrations-stats'
    ]) {
      expect(searchSettingsItems('', true).find((e) => e.id === id)?.anchorId).toBeTruthy()
    }
  })

  test('搜「签名」只出签名，不再出邮件账户和 Notion', () => {
    expect(searchSettingsItems('签名', false).map((e) => e.id)).toEqual(['accounts-signature'])
  })

  test('↑↓ 选中的结果报给读屏；没有细落点的结果不带 anchor', () => {
    render(<SettingsSearchBar includeMatters={false} />)
    const input = screen.getByRole('combobox')
    fireEvent.focus(input)
    const options = screen.getAllByRole('option')
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0].id)
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(input.getAttribute('aria-activedescendant')).toBe(options[1].id)
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(navigateMock).toHaveBeenCalledWith({ to: '/settings', search: { tab: 'general' } })
    expect(input.hasAttribute('aria-activedescendant')).toBe(false)
  })
})

describe('搜索设置：空结果与焦点', () => {
  beforeEach(() => navigateMock.mockReset())
  afterEach(cleanup)

  test('没有结果时给出常用入口，点了就跳过去', () => {
    render(<SettingsSearchBar includeMatters={false} />)
    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: 'zzzz-没有这个设置' } })
    expect(screen.getByText('未找到匹配的设置项')).toBeTruthy()
    const suggestions = screen.getAllByRole('option').map((o) => o.textContent ?? '')
    expect(suggestions).toHaveLength(3)
    fireEvent.click(screen.getByRole('option', { name: /邮件签名/ }))
    expect(navigateMock).toHaveBeenCalledWith(
      expect.objectContaining({ search: expect.objectContaining({ tab: 'accounts' }) })
    )
  })

  test('按 Tab 把焦点移出搜索框后，结果列表收起', () => {
    render(
      <>
        <SettingsSearchBar includeMatters={false} />
        <button type="button">外面</button>
      </>
    )
    const input = screen.getByRole('combobox')
    fireEvent.focus(input)
    expect(input.getAttribute('aria-expanded')).toBe('true')
    const outside = screen.getByText('外面')
    fireEvent.blur(input, { relatedTarget: outside })
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('listbox')).toBeNull()
  })
})

describe('Phase 2 — ConnectorsTab section switcher', () => {
  afterEach(() => {
    cleanup()
  })

  test('renders ConnectorsConsolePage by default and switches to McpServiceTab', () => {
    const onSectionChange = vi.fn()
    const { rerender } = render(<ConnectorsTab onSectionChange={onSectionChange} />)

    expect(screen.getByTestId('connectors-console-mock')).toBeTruthy()
    expect(screen.queryByTestId('mcp-service-mock')).toBeNull()

    const mcpTab = screen.getByRole('tab', { name: i18n.t('settings.connectorsTab.mcp') })
    fireEvent.mouseDown(mcpTab)
    expect(onSectionChange).toHaveBeenCalledWith('mcp')

    expect(screen.getByTestId('mcp-service-mock')).toBeTruthy()
    expect(document.getElementById('settings-connectors-mcp')).not.toBeNull()

    // Respects prop transitions (e.g. external deep-link / search jump updates initialSection)
    rerender(<ConnectorsTab initialSection="mcp" />)
    expect(screen.getByTestId('mcp-service-mock')).toBeTruthy()

    rerender(<ConnectorsTab initialSection="connectors" />)
    expect(screen.getByTestId('connectors-console-mock')).toBeTruthy()
  })

  test('arrow keys move between the section tabs', async () => {
    render(<ConnectorsTab />)
    const connectors = screen.getByRole('tab', {
      name: i18n.t('settings.connectorsTab.connectors')
    })
    act(() => connectors.focus())
    fireEvent.keyDown(connectors, { key: 'ArrowRight' })
    await waitFor(() => expect(screen.getByTestId('mcp-service-mock')).toBeTruthy())
  })
})
