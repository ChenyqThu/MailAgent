// Mac 菜单栏在界面这一侧：执行菜单发来的动作，并把菜单要显示的状态报给主进程。
// 只挂在主界面（RootLayout）。

import { useEffect, useMemo, useRef } from 'react'
import { useNavigate } from '@tanstack/react-router'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'

import { toggleAskAi } from '@shared/assistant/modal/askAi'
import { useMattersEnabled } from '@shared/components/matters/hooks'
import { useMailApi } from '@shared/hooks/useMailApi'
import { toggleLocale } from '@shared/i18n'
import { onIpcEvent, sendIpc } from '@shared/ipc/client'
import type { MenuAction, MenuState } from '@shared/lib/appMenu'
import { navigateToDomain } from '@shared/navigation/domain-location'
import {
  NAV_ENTRIES,
  NAV_RAIL_UPPER_DOMAINS,
  navDomainLabel,
  navEntry,
  navigateToNavEntry,
  navigateToSettingsTab,
  navRailEntries
} from '@shared/navigation/registry'
import { useNavDomainLabel } from '@shared/navigation/useNavDomainLabel'
import { useVisibleNavEntries } from '@shared/navigation/useNavGates'
import { goBack, goForward } from '@shared/navigation/useNavHistory'
import { openNewChatTab } from '@shared/state/active-chat'
import { useAppearance } from '@shared/state/appearance'
import { useCommandPalette } from '@shared/state/command-palette'
import { openNewCompose } from '@shared/state/compose-new'
import { useFeedbackStore } from '@shared/state/feedback'
import { openKeyboardHelp } from '@shared/state/keyboard-help'
import { canGoBack, canGoForward, useNavHistory } from '@shared/state/nav-history'
import {
  toggleNavList,
  toggleNavRail,
  useNavPanelOpen,
  useNavRailHidden,
  useNavShell
} from '@shared/state/nav-shell'
import { openNewEvent } from '@shared/state/new-event'
import { closeActiveTab, openNewTab, reopenClosedTab } from '@shared/state/tab-commands'
import { selectActiveTab, selectReopenable, useTabWorkspace } from '@shared/state/tab-workspace'
import { undoLatestToast, useToastStore } from '@shared/state/toast'
import { useTodaySection } from '@shared/state/today-section'

import { checkForUpdate, exportDiagnostics, openNewMatter } from './appActions'

interface MenuActionContext {
  navigate: ReturnType<typeof useNavigate>
  api: ReturnType<typeof useMailApi>
  t: TFunction
}

type HandledAction = Exclude<MenuAction, `go:${string}`>

export const MENU_ACTION_HANDLERS: Record<HandledAction, (ctx: MenuActionContext) => void> = {
  'app.checkUpdate': ({ api, t }) => void checkForUpdate(api, t),
  'app.settings': ({ navigate }) => navigateToNavEntry(navigate, navEntry('settings')),
  'app.accounts': ({ navigate }) => navigateToSettingsTab(navigate, 'accounts'),
  'mail.compose': () => openNewCompose(),
  // 同 ⌘O：进对话页并开一个新会话标签。
  'chat.new': ({ navigate }) => {
    navigateToNavEntry(navigate, navEntry('sessions'))
    openNewChatTab()
  },
  'matter.new': ({ navigate }) => openNewMatter(navigate),
  'event.new': () => openNewEvent(),
  'tab.new': () => openNewTab(),
  'tab.reopen': () => void reopenClosedTab(),
  'tab.close': () => void closeActiveTab(),
  'edit.undoLast': () => void undoLatestToast(),
  'search.open': () => useCommandPalette.getState().toggle(),
  'nav.back': () => goBack(),
  'nav.forward': () => goForward(),
  'view.list': () => toggleNavList(),
  'view.rail': () => toggleNavRail(),
  'view.ai': () => toggleAskAi(),
  'view.locale': () => toggleLocale(),
  'theme.system': () => useAppearance.getState().setThemeMode('system'),
  'theme.light': () => useAppearance.getState().setThemeMode('light'),
  'theme.dark': () => useAppearance.getState().setThemeMode('dark'),
  'go.decisions': ({ navigate }) => {
    useTodaySection.getState().setSection('decide')
    navigateToNavEntry(navigate, navEntry('today'))
  },
  'help.shortcuts': () => openKeyboardHelp(),
  'help.feedback': () => useFeedbackStore.getState().openDialog(),
  'help.diagnostics': ({ api, t }) => void exportDiagnostics(api, t)
}

export function runMenuAction(action: MenuAction, ctx: MenuActionContext): void {
  if (action.startsWith('go:')) {
    const entry = NAV_ENTRIES.find((e) => `go:${e.id}` === action)
    // 同点主菜单图标：回该页上次停的位置。
    if (entry) navigateToDomain(ctx.navigate, entry.domain)
    return
  }
  MENU_ACTION_HANDLERS[action as HandledAction]?.(ctx)
}

export function useAppMenu(): void {
  const navigate = useNavigate()
  const api = useMailApi()
  const { t, i18n } = useTranslation()
  const entries = useVisibleNavEntries()
  const chatsLabel = useNavDomainLabel('chats')
  const locale = i18n.resolvedLanguage ?? i18n.language
  const theme = useAppearance((s) => s.themeMode)
  const mattersEnabled = useMattersEnabled()
  const hasActiveTab = useTabWorkspace((s) => selectActiveTab(s) !== null)
  const hasClosedTab = useTabWorkspace((s) => selectReopenable(s) !== null)
  const canUndo = useToastStore((s) => s.items.some((item) => item.action?.kind === 'undo'))
  // 没有列表的页面这一项是灰的，也不打勾。
  const listToggleable = useNavShell((s) => s.domain !== null)
  const listShown = useNavPanelOpen() && listToggleable
  const railShown = !useNavRailHidden()
  const canBack = useNavHistory(canGoBack)
  const canForward = useNavHistory(canGoForward)

  const context = useRef<MenuActionContext>({ navigate, api, t })
  useEffect(() => {
    context.current = { navigate, api, t }
  })

  // 顺序要紧：先挂监听，再报状态。主进程收到状态才会补发排队的动作。
  useEffect(
    () => onIpcEvent('mailagent:menu-action', (action) => runMenuAction(action, context.current)),
    []
  )

  const state = useMemo(
    (): MenuState => ({
      locale,
      theme,
      nav: navRailEntries(entries).map((entry) => ({
        id: entry.id,
        label: entry.domain === 'chats' ? chatsLabel : navDomainLabel(entry.domain, t),
        group: NAV_RAIL_UPPER_DOMAINS.includes(entry.domain)
          ? 'upper'
          : entry.domain === 'ops' || entry.domain === 'settings'
            ? 'bottom'
            : 'main'
      })),
      mattersEnabled,
      hasActiveTab,
      hasClosedTab,
      canUndo,
      listShown,
      listToggleable,
      railShown,
      canBack,
      canForward
    }),
    [
      locale,
      theme,
      entries,
      chatsLabel,
      t,
      mattersEnabled,
      hasActiveTab,
      hasClosedTab,
      canUndo,
      listShown,
      listToggleable,
      railShown,
      canBack,
      canForward
    ]
  )

  useEffect(() => {
    sendIpc('menu:state', state)
  }, [state])
}
