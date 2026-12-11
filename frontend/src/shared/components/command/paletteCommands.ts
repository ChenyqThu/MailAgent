// ⌘K 命令：页面登记入口、匹配规则，以及与页面无关的全局命令。

import { useEffect, useId, useMemo, useRef } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import {
  Bot,
  Briefcase,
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
  Undo2
} from 'lucide-react'

import { canRunNow } from '@shared/components/agents/agentRun'
import { useCustomAgentsEnabled, useReportConfig } from '@shared/components/agents/hooks'
import { useAgentsNavigation } from '@shared/components/agents/navigation'
import { useRunAgent } from '@shared/components/agents/useRunNowWithFeedback'
import { useMattersEnabled } from '@shared/components/matters/hooks'
import { useMatterWorkspace } from '@shared/components/matters/matterWorkspaceStore'
import { navigateToDomain } from '@shared/navigation/domain-location'
import { toggleLocale } from '@shared/i18n'
import { useMailApi } from '@shared/hooks/useMailApi'
import { describeError } from '@shared/lib/describeError'
import { useAppearance } from '@shared/state/appearance'
import {
  useCommandContext,
  type PaletteCommand,
  type PaletteCommandLevel
} from '@shared/state/command-context'
import { openNewCompose } from '@shared/state/compose-new'
import { toggleNavPanel, useNavPanelOpen } from '@shared/state/nav-shell'
import { restartBackendServices, useRestartStore } from '@shared/state/restart'
import { openSearchTab, reopenClosedTab } from '@shared/state/tab-commands'
import { useTabWorkspace } from '@shared/state/tab-workspace'
import { toastError, toastInfo, toastSuccess } from '@shared/state/toast'
import { setUpdaterStatus, updaterStateLabelKey } from '@shared/state/updater'

import { IS_WEB } from './commandPaletteTypes'
import { useOpenObjectCommands } from './useOpenObjectCommands'

export interface RegisterPaletteCommandsOptions {
  /** 组标题，已翻译。对象级写清是哪个对象，如「这封邮件 · 主题」。 */
  title: string
  /** 默认 'object'。 */
  level?: PaletteCommandLevel
  /** 对象还没加载好、或显示的还是上一个对象时传 false，命令整组不出现。 */
  enabled?: boolean
}

/**
 * 把当前对象或页面的命令登记到 ⌘K，卸载时自动撤下。
 *
 *   useRegisterPaletteCommands('email', commands, { title: t('palette.context.email', { subject }) })
 *
 * - `commands` 可以每次渲染新建，不用 memo；执行的总是最近一次渲染给的 `run`。
 * - 必须写在组件提前 return 之前。
 * - 面板会先关闭再调 `run`；`run` 里自己提示失败。
 */
export function useRegisterPaletteCommands(
  scope: string,
  commands: readonly PaletteCommand[],
  { title, level = 'object', enabled = true }: RegisterPaletteCommandsOptions
): void {
  const key = `${scope}:${useId()}`
  const latest = useRef(commands)
  useEffect(() => {
    latest.current = commands
  })

  const signature = JSON.stringify(
    commands.map((c) => [c.id, c.label, c.keywords, c.shortcut, c.enabled])
  )
  useEffect(() => {
    const visible = enabled ? latest.current.filter((c) => c.enabled !== false) : []
    const { register, unregister } = useCommandContext.getState()
    if (visible.length === 0) {
      unregister(key)
      return
    }
    register({
      key,
      level,
      title,
      commands: visible.map((command) => ({
        ...command,
        run: () => latest.current.find((c) => c.id === command.id)?.run()
      }))
    })
  }, [key, level, title, enabled, signature])

  useEffect(() => () => useCommandContext.getState().unregister(key), [key])
}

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
      ASCII_RE.test(token)
        ? words.some((word) => word.startsWith(token))
        : haystack.includes(token)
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
  const hasClosedTab = useTabWorkspace((s) => s.closedStack.length > 0)
  const isDark = useAppearance((s) => s.resolvedTheme === 'dark')
  const setThemeMode = useAppearance((s) => s.setThemeMode)
  const navigate = useNavigate()
  const mattersEnabled = useMattersEnabled()
  const restartPending = useRestartStore((s) => s.required && !s.restarting)
  const restartCount = useRestartStore((s) => s.changedKeys.length)

  const { agents } = useReportConfig()
  const customAgentsEnabled = useCustomAgentsEnabled()
  const { start: runAgent } = useRunAgent()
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
            run: () => runAgent(agent)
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
  }, [t, agents, customAgentsEnabled, navigate, registrations, runAgent])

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
        run: () => {
          // 先请求弹窗再跳转：事项页挂载时读到请求就打开它。
          useMatterWorkspace.getState().openCreate()
          navigateToDomain(navigate, 'matters')
        }
      },
      {
        id: 'newTab',
        label: t('palette.commands.newTab'),
        keywords: ['new tab', '新标签页'],
        icon: Plus,
        shortcut: 'tabNew',
        run: () => void openSearchTab()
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
        id: 'toggleNav',
        label: navOpen ? t('palette.commands.collapseNav') : t('palette.commands.expandNav'),
        keywords: ['toggle collapse expand navigation panel sidebar', '侧栏 导航栏'],
        icon: PanelLeft,
        shortcut: 'navToggle',
        run: toggleNavPanel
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
        id: 'checkUpdate',
        label: t('settings.update.checkNow'),
        keywords: ['check for updates version', '检查更新 版本'],
        icon: RefreshCw,
        enabled: !IS_WEB,
        run: async () => {
          toastInfo(t('settings.update.checking'))
          try {
            const status = await api.updater.check()
            setUpdaterStatus(status)
            if (status.state === 'error') throw new Error(status.message ?? '')
            const notify = status.state === 'not-available' ? toastSuccess : toastInfo
            notify(
              t(updaterStateLabelKey(status.state), {
                version: status.latestVersion ?? '',
                percent: Math.round(status.downloadPercent ?? 0)
              })
            )
          } catch (err) {
            toastError(t('palette.commands.checkUpdateFailed'), describeError(err, t).message)
          }
        }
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
      hasClosedTab,
      isDark,
      setThemeMode,
      restartPending,
      restartCount
    ]
  )
}

/** 有改动等着重启时，这条命令不输入也列出来。 */
export const RESTART_COMMAND_ID = 'restartBackend'
