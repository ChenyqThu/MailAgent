// 跳到一条设置搜索结果：打开所在的子页，等锚点出现后滚过去并聚焦；没有更细的落点就停在页首。
// 左列的搜索框与 ⌘K 共用。

import type { useNavigate } from '@tanstack/react-router'

import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'
import { openSettingsPage } from '@shared/navigation/registry'

import { scrollToAnchorWhenReady } from './aiTabAnchors'
import type { SettingsSearchEntry } from './settingsSearchIndex'

export function openSettingsEntry(
  navigate: ReturnType<typeof useNavigate>,
  entry: SettingsSearchEntry
): void {
  openSettingsPage(navigate, entry.page, { anchor: entry.anchorId })
  scrollToAnchorWhenReady(entry.anchorId ?? SETTINGS_ANCHORS.page)
}
