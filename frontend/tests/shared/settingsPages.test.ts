import { describe, expect, it } from 'vitest'

import {
  resolveSettingsLocation,
  SETTINGS_ANCHOR_PAGE,
  SETTINGS_PAGES,
  splitSettingsPageId
} from '@shared/lib/settingsPages'
import { AI_TAB_ANCHOR_IDS, SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'

describe('resolveSettingsLocation', () => {
  it('只有大类时打开它的第一页', () => {
    expect(resolveSettingsLocation({ tab: 'ai' })).toEqual({ tab: 'ai', section: 'models' })
    expect(resolveSettingsLocation({})).toEqual({ tab: 'general', section: 'appearance' })
  })

  it('认得子页；不属于这个大类的子页退回第一页', () => {
    expect(resolveSettingsLocation({ tab: 'ai', section: 'rules' }).section).toBe('rules')
    expect(resolveSettingsLocation({ tab: 'ai', section: 'mcp' }).section).toBe('models')
  })

  it('带锚点的旧链接打开锚点所在的页', () => {
    expect(resolveSettingsLocation({ tab: 'ai', anchor: AI_TAB_ANCHOR_IDS.execPolicy })).toEqual({
      tab: 'ai',
      section: 'rules',
      anchor: AI_TAB_ANCHOR_IDS.execPolicy
    })
  })

  it('锚点和子页对不上时以锚点为准', () => {
    expect(
      resolveSettingsLocation({
        tab: 'accounts',
        section: 'mail',
        anchor: SETTINGS_ANCHORS.signature
      }).section
    ).toBe('signature')
  })

  it('单个服务商的锚点落在模型服务商页', () => {
    expect(
      resolveSettingsLocation({ tab: 'ai', anchor: 'settings-ai-llm-provider-relay' }).section
    ).toBe('providers')
  })

  it('不认识的锚点不影响选页，原样留给滚动逻辑', () => {
    expect(resolveSettingsLocation({ tab: 'ai', section: 'skills', anchor: 'nope' })).toEqual({
      tab: 'ai',
      section: 'skills',
      anchor: 'nope'
    })
  })

  it('已合并的旧大类仍然能打开', () => {
    expect(resolveSettingsLocation({ tab: 'sync' })).toMatchObject({
      tab: 'accounts',
      section: 'sync'
    })
    expect(resolveSettingsLocation({ tab: 'mcp' })).toMatchObject({
      tab: 'connectors',
      section: 'mcp'
    })
    expect(resolveSettingsLocation({ tab: 'remote' })).toMatchObject({
      tab: 'realtime',
      section: 'remote'
    })
    expect(resolveSettingsLocation({ tab: 'island' })).toMatchObject({
      tab: 'general',
      section: 'about'
    })
  })

  it('原来写着分区的链接照常打开那一页', () => {
    expect(resolveSettingsLocation({ tab: 'connectors', section: 'mcp' })).toEqual({
      tab: 'connectors',
      section: 'mcp'
    })
  })

  it('只写了大类和锚点的旧链接，每一个都落到锚点所在的页', () => {
    for (const [anchor, page] of Object.entries(SETTINGS_ANCHOR_PAGE)) {
      const { tab, section } = splitSettingsPageId(page)
      expect(resolveSettingsLocation({ tab, anchor }), anchor).toEqual({ tab, section, anchor })
    }
  })

  it('连接器链接里的内置工具组打开内置工具页', () => {
    expect(resolveSettingsLocation({ tab: 'connectors', item: 'builtin:mail_ops' }).section).toBe(
      'tools'
    )
    expect(resolveSettingsLocation({ tab: 'connectors', item: 'connector:notion' }).section).toBe(
      'connectors'
    )
  })
})

it('每个锚点指向的页都存在', () => {
  for (const id of Object.values(SETTINGS_ANCHOR_PAGE)) {
    const { tab, section } = splitSettingsPageId(id)
    expect(SETTINGS_PAGES[tab] as readonly string[]).toContain(section)
  }
})
