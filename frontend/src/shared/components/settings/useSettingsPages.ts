// 现在能打开哪些设置子页。左列、搜索、⌘K 和外壳共用，不会出现「搜得到、点开却没有」。

import { useMemo } from 'react'

import { useMattersEnabled } from '@shared/components/matters/hooks'
import { useProviderRegistryEnabled } from '@shared/hooks/useLlmProviders'
import { caps } from '@shared/lib/caps'
import { coerceMailBackendForPlatform, detectUiPlatform } from '@shared/lib/mailBackend'
import {
  ALL_SETTINGS_PAGES,
  SETTINGS_PAGES,
  settingsPageId,
  splitSettingsPageId,
  type SettingsPageId
} from '@shared/lib/settingsPages'
import { SETTINGS_ANCHORS, type SettingsTab } from '@shared/lib/settingsTabs'
import { useEnvStore } from '@shared/state/env'

/** 能打开的子页。防休眠只在用 Mail.app 收信时才有，那时把它的锚点也列进来。 */
export type VisibleSettingsPages = ReadonlySet<SettingsPageId | typeof SETTINGS_ANCHORS.keepAlive>

function pagesOf(tab: SettingsTab): SettingsPageId[] {
  return SETTINGS_PAGES[tab].map((section) => settingsPageId(tab, section))
}

export function useVisibleSettingsPages(): VisibleSettingsPages {
  const mattersEnabled = useMattersEnabled()
  const providerRegistryEnabled = useProviderRegistryEnabled()
  // 没读到配置时按平台默认，不先藏文件夹页，免得直接打开它时闪到别的页。
  const backend = useEnvStore((s) =>
    s.state.status === 'ready'
      ? coerceMailBackendForPlatform(
          s.state.snapshot.values['MAILAGENT_BACKEND'],
          detectUiPlatform()
        )
      : null
  )

  return useMemo(
    () =>
      new Set([
        ...ALL_SETTINGS_PAGES.filter((page) => {
          if (splitSettingsPageId(page).tab === 'matters') return mattersEnabled
          if (page === 'phone/phone') return caps.phonePairing
          if (page === 'accounts/folders') return backend === null || backend === 'davmail'
          // 脱敏按服务商开启；走旧网关配置时发送不经过它，列出来会让人误以为在保护。
          if (page === 'ai/providers' || page === 'ai/privacy') return providerRegistryEnabled
          return true
        }),
        ...(backend === 'applescript' ? [SETTINGS_ANCHORS.keepAlive] : [])
      ]),
    [mattersEnabled, providerRegistryEnabled, backend]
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
