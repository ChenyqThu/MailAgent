// 跳到一条设置搜索结果：切到所属页签，等锚点出现后滚过去并聚焦；没有更细的落点就停在分节开头。设置页搜索框与 ⌘K 共用。

import type { useNavigate } from '@tanstack/react-router'

import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'

import { scrollToAnchorWhenReady } from './aiTabAnchors'
import type { SettingsSearchEntry } from './settingsSearchIndex'

export function openSettingsEntry(
  navigate: ReturnType<typeof useNavigate>,
  entry: SettingsSearchEntry
): void {
  void navigate({
    to: '/settings',
    search: {
      tab: entry.tab,
      ...(entry.section ? { section: entry.section } : {}),
      ...(entry.anchorId ? { anchor: entry.anchorId } : {})
    }
  })
  scrollToAnchorWhenReady(entry.anchorId ?? SETTINGS_ANCHORS.page)
}
