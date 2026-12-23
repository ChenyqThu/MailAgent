// 系统能力里两条交叉引用的落点。

import { AI_TAB_ANCHOR_IDS } from '@shared/lib/settingsTabs'

export const SYSTEM_CAP_SCROLL_TARGETS = {
  exec: AI_TAB_ANCHOR_IDS.execPolicy,
  skillPacks: AI_TAB_ANCHOR_IDS.skillPacks
} as const
