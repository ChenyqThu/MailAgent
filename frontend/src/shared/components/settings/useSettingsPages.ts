// 现在能打开哪些设置子页。左列、搜索、⌘K 和外壳共用，不会出现「搜得到、点开却没有」。

import { useMemo } from 'react'

import { useMattersEnabled } from '@shared/components/matters/hooks'
import { useProviderRegistryEnabled } from '@shared/hooks/useLlmProviders'
import { coerceMailBackendForPlatform, detectUiPlatform } from '@shared/lib/mailBackend'
import {
  ALL_SETTINGS_PAGES,
  SETTINGS_PAGES,
  settingsPageId,
  splitSettingsPageId,
  type SettingsPageId
} from '@shared/lib/settingsPages'
import type { SettingsTab } from '@shared/lib/settingsTabs'
import { useEnvStore } from '@shared/state/env'

export type VisibleSettingsPages = ReadonlySet<SettingsPageId>

function pagesOf(tab: SettingsTab): SettingsPageId[] {
  return SETTINGS_PAGES[tab].map((section) => settingsPageId(tab, section))
}

export function useVisibleSettingsPages(): VisibleSettingsPages {
  const mattersEnabled = useMattersEnabled()
  const providerRegistryEnabled = useProviderRegistryEnabled()
  const rawBackend = useEnvStore((s) =>
    s.state.status === 'ready' ? s.state.snapshot.values['MAILAGENT_BACKEND'] : undefined
  )
  // Outlook 自己决定同步哪些文件夹，那一页没有内容。
  const hasFolders = coerceMailBackendForPlatform(rawBackend, detectUiPlatform()) !== 'outlook_com'

  return useMemo(
    () =>
      new Set(
        ALL_SETTINGS_PAGES.filter((page) => {
          if (splitSettingsPageId(page).tab === 'matters') return mattersEnabled
          if (page === 'accounts/folders') return hasFolders
          // 脱敏按服务商开启；走旧网关配置时发送不经过它，列出来会让人误以为在保护。
          if (page === 'ai/providers' || page === 'ai/privacy') return providerRegistryEnabled
          return true
        })
      ),
    [mattersEnabled, providerRegistryEnabled, hasFolders]
  )
}

/** 某个大类下现在能打开的子页。 */
export function visiblePagesOf(visible: VisibleSettingsPages, tab: SettingsTab): SettingsPageId[] {
  return pagesOf(tab).filter((page) => visible.has(page))
}

/** 地址指向不可见的子页时，退到同一大类的第一页；整个大类都不可见（事项关着）时照原样打开。 */
export function reachableSettingsPage(
  visible: VisibleSettingsPages,
  page: SettingsPageId
): SettingsPageId {
  if (visible.has(page)) return page
  return visiblePagesOf(visible, splitSettingsPageId(page).tab)[0] ?? page
}
