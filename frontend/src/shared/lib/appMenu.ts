// Mac 菜单栏和界面之间的两条消息：界面报状态（'menu:state'），菜单发动作名
// （'mailagent:menu-action'）。主进程和界面都引这个文件。

import type { ThemeMode } from '@shared/state/appearance'

/** 已经占了名字、还没有实现的动作：菜单里不放条目。 */
export type ReservedMenuAction = 'nav.back' | 'nav.forward' | 'view.rail'

export type MenuAction =
  | 'app.checkUpdate'
  | 'app.settings'
  | 'app.accounts'
  | 'mail.compose'
  | 'chat.new'
  | 'matter.new'
  | 'event.new'
  | 'tab.new'
  | 'tab.reopen'
  | 'tab.close'
  | 'edit.undoLast'
  | 'search.open'
  | 'view.list'
  | 'view.ai'
  | 'view.locale'
  | 'theme.system'
  | 'theme.light'
  | 'theme.dark'
  | 'go.decisions'
  | 'help.shortcuts'
  | 'help.feedback'
  | 'help.diagnostics'
  /** 前往某个导航入口，冒号后是 nav registry 的条目 id。 */
  | `go:${string}`
  | ReservedMenuAction

export interface MenuNavItem {
  id: string
  label: string
  /** 与主菜单栏一致的三段，段间画分隔线。 */
  group: 'upper' | 'main' | 'bottom'
}

export interface MenuState {
  locale: string
  theme: ThemeMode
  nav: MenuNavItem[]
  mattersEnabled: boolean
  hasActiveTab: boolean
  hasClosedTab: boolean
  canUndo: boolean
  listShown: boolean
  listToggleable: boolean
}
