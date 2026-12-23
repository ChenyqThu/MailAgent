// @vitest-environment happy-dom
// settings_search 写的「什么情况下才有这一页」，要和设置页真正的显示条件一致。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'

const { gates } = vi.hoisted(() => ({ gates: { matters: true, providers: true } }))
vi.mock('@shared/components/matters/hooks', () => ({ useMattersEnabled: () => gates.matters }))
vi.mock('@shared/hooks/useLlmProviders', () => ({
  useProviderRegistryEnabled: () => gates.providers
}))

import { useVisibleSettingsPages } from '@shared/components/settings/useSettingsPages'
import { ALL_SETTINGS_PAGES } from '@shared/lib/settingsPages'
import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'
import { useEnvStore } from '@shared/state/env'

import { createSettingsTools } from '../../../src/ai-gateway/tools/settings'
import { runTool } from '../../ai-gateway/tools/_helpers'

function setBackend(backend: string): void {
  useEnvStore.setState({
    state: {
      status: 'ready',
      snapshot: {
        path: '/tmp/.env',
        exists: true,
        values: { MAILAGENT_BACKEND: backend },
        managedKeys: [],
        secretKeys: []
      }
    }
  })
}

const visible = (): ReadonlySet<string> =>
  renderHook(() => useVisibleSettingsPages()).result.current
const hidden = (): string[] => {
  const shown = visible()
  return ALL_SETTINGS_PAGES.filter((page) => !shown.has(page))
}

/** 工具按 ALL_SETTINGS_PAGES 的顺序列出全部页面，这里取写了某个条件的那些页。 */
async function conditional(word: string): Promise<string[]> {
  const { pages } = (await runTool(createSettingsTools().settings_search, {})) as {
    pages: { shown_when?: string }[]
  }
  return ALL_SETTINGS_PAGES.filter((_, i) => pages[i].shown_when?.includes(word))
}

beforeEach(() => {
  gates.matters = true
  gates.providers = true
  setBackend('davmail')
})
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

describe('显示条件和设置页一致', () => {
  test('条件都满足时没有藏起来的页', () => {
    expect(hidden()).toEqual([])
  })

  test('事项关着', async () => {
    gates.matters = false
    expect(hidden()).not.toEqual([])
    expect(await conditional('事项')).toEqual(hidden())
  })

  test('模型服务商关着', async () => {
    gates.providers = false
    expect(hidden()).not.toEqual([])
    expect(await conditional('模型服务商')).toEqual(hidden())
  })

  test('网页版没有手机页', async () => {
    vi.stubEnv('VITE_BUILD_TARGET', 'web')
    expect(hidden()).not.toEqual([])
    expect(await conditional('网页版')).toEqual(hidden())
  })

  test('用 Mail.app 收信：没有文件夹页，有防休眠', async () => {
    expect(visible().has(SETTINGS_ANCHORS.keepAlive)).toBe(false)
    setBackend('applescript')
    expect(hidden()).not.toEqual([])
    expect(await conditional('DavMail')).toEqual(hidden())
    expect(visible().has(SETTINGS_ANCHORS.keepAlive)).toBe(true)

    const { results } = (await runTool(createSettingsTools().settings_search, {
      query: '防休眠'
    })) as { results: { matched_settings: { name: string; shown_when: string }[] }[] }
    expect(results[0].matched_settings[0].shown_when).toContain('Mail.app')
  })
})
