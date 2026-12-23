// 设置的旧地址与搜索索引。搜索框本身的操作在 settings/SettingsNav.test.tsx。

import { describe, expect, test } from 'vitest'

import i18n from '@shared/i18n'
import { clampSettingsTab, legacyAnchorForTab, SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'
import {
  searchSettingsItems,
  SETTINGS_SEARCH_ITEMS,
  settingsEntryPlace,
  type SettingsSearchEntry
} from '@shared/components/settings/settingsSearchIndex'
import type { VisibleSettingsPages } from '@shared/components/settings/useSettingsPages'
import {
  ALL_SETTINGS_PAGES,
  SETTINGS_ANCHOR_PAGE,
  splitSettingsPageId,
  type SettingsPageId
} from '@shared/lib/settingsPages'

await i18n.changeLanguage('zh-CN')

const ALL: VisibleSettingsPages = new Set([...ALL_SETTINGS_PAGES, SETTINGS_ANCHORS.keepAlive])
const WITHOUT_MATTERS = new Set(
  ALL_SETTINGS_PAGES.filter((page) => splitSettingsPageId(page).tab !== 'matters')
)
const find = (query: string, visible: VisibleSettingsPages = ALL): SettingsSearchEntry[] =>
  searchSettingsItems(query, visible, i18n.t)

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

describe('设置搜索的索引', () => {
  test('每个子页有且只有一条页面条目，id 不重复', () => {
    const pages = SETTINGS_SEARCH_ITEMS.filter((entry) => entry.kind === 'page')
    expect(pages.map((entry) => entry.page)).toEqual(ALL_SETTINGS_PAGES)
    const ids = SETTINGS_SEARCH_ITEMS.map((entry) => entry.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  test('每条设置在两种语言里都有显示名，按英文显示名也能搜到', () => {
    for (const entry of SETTINGS_SEARCH_ITEMS) {
      for (const lng of ['zh-CN', 'en-US']) {
        expect(i18n.exists(entry.titleKey, { lng, fallbackLng: false }), entry.titleKey).toBe(true)
      }
    }
    const en = i18n.getFixedT('en-US')
    expect(searchSettingsItems('context compaction', ALL, en).map((e) => e.id)).toEqual([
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
    const hits = find(query)
    const anchors = hits.flatMap((entry) => entry.anchorId ?? [])
    expect(hits.map((entry) => entry.id)).toContain(id)
    expect(new Set(anchors).size).toBe(anchors.length)
  })

  test('Ollama、Cloudflare、DavMail、MCP 落到各自的页；看不见的页搜不到', () => {
    const pagesFor = (query: string): SettingsPageId[] => find(query).map((entry) => entry.page)
    expect(pagesFor('Ollama')).toContain('ai/providers')
    expect(pagesFor('Cloudflare')).toContain('realtime/remote')
    expect(pagesFor('DavMail')).toContain('accounts/mail')
    expect(pagesFor('MCP')).toContain('connectors/mcp')
    expect(pagesFor('matters')).toContain('matters/shared')
    expect(find('matters', WITHOUT_MATTERS)).toEqual([])
    expect(find('服务商', new Set(['ai/models']))).toEqual([])
    expect(find('防休眠', new Set(ALL_SETTINGS_PAGES))).toEqual([])
  })

  test('第二行：页面写大类，设置项写「大类 · 子页」', () => {
    const place = (id: string): string =>
      settingsEntryPlace(
        SETTINGS_SEARCH_ITEMS.find((entry) => entry.id === id) as SettingsSearchEntry,
        i18n.t
      )
    expect(place('ai/rules')).toBe('模型与 AI')
    expect(place('ai-exec-policy')).toBe('模型与 AI · 审批与规则')
  })
})

describe('搜索设置', () => {
  test.each([
    ['签名', 'accounts-signature'],
    ['signature', 'accounts-signature'],
    ['日志', 'realtime-log-level'],
    ['LOG_LEVEL', 'realtime-log-level'],
    ['防休眠', 'realtime-keep-alive'],
    ['自动更新', 'general-auto-download'],
    ['版本', 'general-updates'],
    ['通知', 'notifications-desktop'],
    ['API Key', 'ai-providers'],
    ['本机 API 服务', 'realtime-remote-cloudflare'],
    ['local API service', 'realtime-remote-cloudflare'],
    ['文件夹', 'accounts/folders'],
    ['自定义文件夹', 'accounts-folder-sync'],
    ['历史邮件', 'accounts-history-sync'],
    ['菜单栏', 'notifications-desktop'],
    ['Dock', 'notifications-desktop'],
    ['会议提醒', 'notifications-meeting'],
    ['邮件通知', 'notifications-mail'],
    ['数据位置', 'realtime-data-location'],
    ['扫码', 'phone/phone'],
    ['iPhone', 'phone/phone'],
    ['中继服务器', 'phone-relay'],
    ['OCR', 'integrations/attachments'],
    ['命令行', 'integrations/attachments'],
    ['应用图标', 'general-appearance'],
    ['app icon', 'general-appearance'],
    ['深色', 'general-appearance'],
    ['暗色', 'general-appearance'],
    ['夜间', 'general-appearance'],
    ['dark mode', 'general-appearance'],
    ['字号', 'general/body'],
    ['字体大小', 'general/body'],
    ['行距', 'general/body'],
    ['行间距', 'general/body'],
    ['字太小', 'general/body'],
    ['老是问我', 'ai/rules'],
    ['漏邮件', 'accounts-sync-window'],
    ['回溯天数', 'accounts-notion'],
    ['免打扰', 'matters/proactive']
  ])('搜「%s」回车就到对应设置', (query, id) => {
    expect(find(query)[0]?.id).toBe(id)
  })

  test('每条设置项都有落点，所在的页与锚点归属一致', () => {
    for (const entry of SETTINGS_SEARCH_ITEMS.filter((e) => e.kind === 'item')) {
      expect(entry.anchorId && SETTINGS_ANCHOR_PAGE[entry.anchorId], entry.id).toBe(entry.page)
    }
  })

  test('搜「签名」只出签名，不再出邮件账户和 Notion', () => {
    expect(find('签名').map((e) => e.id)).toEqual(['accounts-signature'])
  })
})
