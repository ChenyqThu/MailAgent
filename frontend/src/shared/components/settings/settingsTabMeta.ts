// 设置大类和子页的表现层元数据（图标；名称和说明的 i18n key 在 `@shared/lib/settingsPages`）。
// 键域 = SettingsTab 全集 —— 少一个 tab 编译期即红。

import type { ComponentType } from 'react'

import {
  BellIcon,
  BlocksIcon,
  BotMessageSquareIcon,
  BriefcaseBusinessIcon,
  ConnectIcon,
  FlaskConicalIcon,
  SlidersHorizontalIcon,
  SmartphoneIcon,
  UserIcon,
  WifiIcon
} from '@shared/components/icons'
import type { SettingsTab } from '@shared/lib/settingsTabs'

export {
  settingsPageIntroKey,
  settingsPageTitleKey,
  settingsTabLabelKey
} from '@shared/lib/settingsPages'

export type SettingsTabIcon = ComponentType<{
  size?: number
  strokeWidth?: number
  className?: string
}>

export const SETTINGS_TAB_ICON: Record<SettingsTab, SettingsTabIcon> = {
  general: BlocksIcon,
  accounts: UserIcon,
  phone: SmartphoneIcon,
  ai: BotMessageSquareIcon,
  connectors: SlidersHorizontalIcon,
  matters: BriefcaseBusinessIcon,
  notifications: BellIcon,
  integrations: ConnectIcon,
  realtime: WifiIcon,
  labs: FlaskConicalIcon
}
