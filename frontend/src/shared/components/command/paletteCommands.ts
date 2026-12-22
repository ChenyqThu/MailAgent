// ⌘K 命令：页面登记入口、匹配规则，以及与页面无关的全局命令。

import { useEffect, useMemo, useRef } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  Bot,
  Briefcase,
  CheckCheck,
  Keyboard,
  Languages,
  Moon,
  PanelLeft,
  PenSquare,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sun,
  Undo2,
  X
} from 'lucide-react'

import { canRunNow } from '@shared/components/agents/agentRun'
import { useCustomAgentsEnabled, useReportConfig } from '@shared/components/agents/hooks'
import { useAgentsNavigation } from '@shared/components/agents/navigation'
import { useRunAgent } from '@shared/components/agents/useRunNowWithFeedback'
import { useMattersEnabled } from '@shared/components/matters/hooks'
import {
  useMarkAllNotificationsRead,
  useNotificationUnreadCount
} from '@shared/components/notifications/hooks'
import { bellBadgeState } from '@shared/components/notifications/notificationModel'
import { toggleLocale } from '@shared/i18n'
import { useMailApi } from '@shared/hooks/useMailApi'
import { goBack, goForward } from '@shared/navigation/useNavHistory'
import { useAppearance } from '@shared/state/appearance'
import { useCommandContext, type PaletteCommand } from '@shared/state/command-context'
import { openNewCompose } from '@shared/state/compose-new'
import { openKeyboardHelp } from '@shared/state/keyboard-help'
import { canGoBack, canGoForward, useNavHistory } from '@shared/state/nav-history'
import {
  toggleNavPanel,
  toggleNavRail,
  useNavPanelOpen,
  useNavRailHidden,
  useNavShell
} from '@shared/state/nav-shell'
import { openNotificationCenter } from '@shared/state/notification-center'
import { restartBackendServices, useRestartStore } from '@shared/state/restart'
import { closeActiveTab, reopenClosedTab } from '@shared/state/tab-commands'
import { selectActiveTab, selectReopenable, useTabWorkspace } from '@shared/state/tab-workspace'
import { openSearchTab } from '@shared/state/tab-workspace-bridge'
import { toastInfo } from '@shared/state/toast'

import { checkForUpdate, openNewMatter } from './appActions'
import { useOpenObjectCommands } from './useOpenObjectCommands'

export {
  useRegisterPaletteCommands,
  type RegisterPaletteCommandsOptions
} from './registerPaletteCommands'

const ASCII_RE = /^[\x20-\x7e]+$/

/** 每个词都要命中。中文按包含匹配，英文按词首匹配（不让「red」命中「cleared」）。 */
export function matchesPaletteQuery(texts: readonly string[], query: string): boolean {
  const haystack = texts.join(' ').toLowerCase()
  const words = haystack.split(/[^\p{L}\p{N}]+/u)
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .every((token) =>
      ASCII_RE.test(token) ? words.some((word) => word.startsWith(token)) : haystack.includes(token)
    )
}

/** 同一类对象按标题最多列几条，多了会把邮件结果挤到下面去。 */
const MAX_TITLE_HITS = 5

export function commandMatches(command: PaletteCommand, query: string): boolean {
  const { title } = command
  if (title !== undefined) {
    if (!matchesPaletteQuery([title.titles[title.index]], query)) return false
    let ahead = 0
    for (let i = 0; i < title.index; i++) {
      if (matchesPaletteQuery([title.titles[i]], query) && ++ahead === MAX_TITLE_HITS) return false
    }
    return true
  }
  return matchesPaletteQuery([command.label, ...(command.keywords ?? [])], query)
}

/** 任何页面都能用的命令。 */
export function useGlobalPaletteCommands(): PaletteCommand[] {
  const { t } = useTranslation()
  const api = useMailApi()
  const navOpen = useNavPanelOpen()
  const navToggleable = useNavShell((s) => s.mode === 'drawer' || s.domain !== null)
  const railHidden = useNavRailHidden()
  const back = useNavHistory(canGoBack)
  const forward = useNavHistory(canGoForward)
  const hasClosedTab = useTabWorkspace((s) => selectReopenable(s) !== null)
  const hasActiveTab = useTabWorkspace((s) => selectActiveTab(s) !== null)
  const isDark = useAppearance((s) => s.resolvedTheme === 'dark')
  const setThemeMode = useAppearance((s) => s.setThemeMode)
  const navigate = useNavigate()
  const mattersEnabled = useMattersEnabled()
  const restartPending = useRestartStore((s) => s.required && !s.restarting)
  const restartCount = useRestartStore((s) => s.changedKeys.length)
  const { unread } = bellBadgeState(useNotificationUnreadCount().data)
  const markAllRead = useMarkAllNotificationsRead().mutate

  const { agents } = useReportConfig()
  const customAgentsEnabled = useCustomAgentsEnabled()
  const { start: runAgent } = useRunAgent()
  // start 每次渲染都是新函数，直接当依赖会让整份命令表跟着重建。
  const runAgentRef = useRef(runAgent)
  useEffect(() => {
    runAgentRef.current = runAgent
  })
  const openCommands = useOpenObjectCommands()
  const registrations = useCommandContext((s) => s.registrations)

  const agentCommands = useMemo((): PaletteCommand[] => {
    // 当前页面已经登记过的那位，不再按名字重复列一条。
    const registered = new Set(registrations.flatMap((r) => r.commands.map((c) => c.id)))
    return [
      {
        id: 'newAgent',
        label: t('agents.custom.newTileTitle'),
        keywords: ['new create agent', '新建 Agent 团队'],
        icon: Bot,
        enabled: customAgentsEnabled,
        run: () => {
          // 先请求再跳转：团队页挂载时读到请求就打开新建。
          useAgentsNavigation.getState().openCreate()
          void navigate({ to: '/agents' })
        }
      },
      ...agents.flatMap((agent): PaletteCommand[] => {
        const name = agent.title.trim() || agent.id
        return [
          {
            id: `agentRun:${agent.id}`,
            label: t('palette.commands.agentRunNamed', { name }),
            keywords: ['run now agent', '运行'],
            icon: Play,
            enabled: canRunNow(agent) && !registered.has(`agentRun:${agent.id}`),
            run: () => runAgentRef.current(agent)
          },
          {
            id: `agentSettings:${agent.id}`,
            label: t('palette.commands.agentOpenSettings', { name }),
            keywords: ['open agent settings', '设置 配置'],
            icon: SlidersHorizontal,
            run: () => {
              useAgentsNavigation.getState().openConfig(agent.id)
              void navigate({ to: '/agents' })
            }
          }
        ]
      })
    ]
  }, [t, agents, customAgentsEnabled, navigate, registrations])

  return useMemo(
    () => [
      {
        id: RESTART_COMMAND_ID,
        label: t('palette.commands.restartBackend', { count: restartCount }),
        keywords: ['restart backend service', '重启后端'],
        icon: RotateCcw,
        enabled: restartPending,
        run: async () => {
          toastInfo(t('settings.restart.restarting'))
          await restartBackendServices(api, t)
        }
      },
      {
        id: 'compose',
        label: t('palette.commands.compose'),
        keywords: ['compose new mail email write', '写新邮件 新建邮件'],
        icon: PenSquare,
        shortcut: 'composeNew',
        run: () => openNewCompose()
      },
      {
        id: 'newMatter',
        label: t('matters.create.title'),
        keywords: ['new create matter', '新建事项'],
        icon: Briefcase,
        shortcut: 'mattersNew',
        enabled: mattersEnabled,
        run: () => openNewMatter(navigate)
      },
      {
        id: 'newTab',
        label: t('palette.commands.newTab'),
        keywords: ['new tab', '新标签页'],
        icon: Plus,
        shortcut: 'tabNew',
        run: () => openSearchTab()
      },
      {
        id: 'reopenTab',
        label: t('palette.commands.reopenTab'),
        keywords: ['reopen closed tab', '恢复标签'],
        icon: Undo2,
        shortcut: 'tabReopen',
        enabled: hasClosedTab,
        run: () => void reopenClosedTab()
      },
      {
        id: 'closeTab',
        label: t('palette.keymap.tabClose'),
        keywords: ['close tab', '关闭标签'],
        icon: X,
        shortcut: 'tabClose',
        // 没停在标签上时没有可关的。
        enabled: hasActiveTab,
        run: () => void closeActiveTab()
      },
      {
        id: 'toggleNav',
        label: navOpen ? t('palette.commands.collapseNav') : t('palette.commands.expandNav'),
        keywords: ['toggle collapse expand navigation panel sidebar', '侧栏 导航栏'],
        icon: PanelLeft,
        shortcut: 'navToggle',
        enabled: navToggleable,
        run: toggleNavPanel
      },
      {
        id: 'toggleRail',
        label: railHidden ? t('nav.railShow') : t('nav.railHide'),
        keywords: ['toggle hide show main menu rail', '主菜单 导轨'],
        icon: PanelLeft,
        run: toggleNavRail
      },
      {
        id: 'navBack',
        label: t('nav.back'),
        keywords: ['go back previous history', '后退 返回 上一页'],
        icon: ArrowLeft,
        shortcut: 'navBack',
        enabled: back,
        run: goBack
      },
      {
        id: 'navForward',
        label: t('nav.forward'),
        keywords: ['go forward next history', '前进 下一页'],
        icon: ArrowRight,
        shortcut: 'navForward',
        enabled: forward,
        run: goForward
      },
      {
        id: 'toggleTheme',
        label: isDark ? t('palette.commands.themeLight') : t('palette.commands.themeDark'),
        keywords: ['switch theme dark light mode', '主题 外观 深色 浅色'],
        icon: isDark ? Sun : Moon,
        run: () => setThemeMode(isDark ? 'light' : 'dark')
      },
      {
        id: 'toggleLocale',
        label: t('palette.commands.toggleLocale'),
        keywords: ['switch language english chinese', '切换语言 中文 英文'],
        icon: Languages,
        shortcut: 'toggleLocale',
        run: toggleLocale
      },
      {
        id: 'openNotifications',
        label: t('palette.commands.openNotifications'),
        keywords: ['open notifications notification center bell', '通知中心 通知 提醒'],
        icon: Bell,
        shortcut: 'notifications',
        run: openNotificationCenter
      },
      {
        id: 'markAllNotificationsRead',
        label: t('palette.commands.markAllNotificationsRead'),
        keywords: ['mark all notifications read clear unread', '通知 全部已读 标为已读'],
        icon: CheckCheck,
        // 计数没读到时不出：看不出有没有未读，就不给一个按了可能没反应的命令。
        enabled: unread !== null && unread > 0,
        run: () => markAllRead(undefined)
      },
      {
        id: 'shortcutHelp',
        label: t('palette.commands.shortcutHelp'),
        keywords: ['keyboard shortcuts help keys', '键盘快捷键 帮助 键位'],
        icon: Keyboard,
        shortcut: 'shortcutHelp',
        run: openKeyboardHelp
      },
      {
        id: 'checkUpdate',
        label: t('settings.update.checkNow'),
        keywords: ['check for updates version', '检查更新 版本'],
        icon: RefreshCw,
        requires: 'updater',
        run: () => checkForUpdate(api, t)
      },
      ...agentCommands,
      ...openCommands
    ],
    [
      t,
      agentCommands,
      openCommands,
      api,
      navigate,
      mattersEnabled,
      navOpen,
      navToggleable,
      railHidden,
      back,
      forward,
      hasClosedTab,
      hasActiveTab,
      isDark,
      setThemeMode,
      restartPending,
      restartCount,
      unread,
      markAllRead
    ]
  )
}

/** 有改动等着重启时，这条命令不输入也列出来。 */
export const RESTART_COMMAND_ID = 'restartBackend'
