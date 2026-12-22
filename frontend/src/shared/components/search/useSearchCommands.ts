// 命令模式里能找到的全部命令：当前页面和对象登记的、对上次搜索结果的、全局的、跳转、
// 已保存的搜索、按标题打开对话和报告、设置项。

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { CalendarPlus } from 'lucide-react'

import { parseQuickEvent } from '@shared/components/calendar/lib/quickEvent'
import {
  commandMatches,
  useGlobalPaletteCommands
} from '@shared/components/command/paletteCommands'
import { useMattersEnabled } from '@shared/components/matters/hooks'
import { openSettingsEntry } from '@shared/components/settings/openSettingsEntry'
import {
  searchSettingsItems,
  settingsEntryTitle
} from '@shared/components/settings/settingsSearchIndex'
import { settingsTabLabelKey } from '@shared/components/settings/settingsTabMeta'
import { useMailApi } from '@shared/hooks/useMailApi'
import { calendarUiEnabled, detectUiPlatform } from '@shared/lib/mailBackend'
import { ARCHIVE_LABEL, viewForMailbox } from '@shared/lib/mailboxSemantics'
import { qk } from '@shared/lib/queryKeys'
import { navigateToNavEntry, navPaletteEntries, navPaletteLabel } from '@shared/navigation/registry'
import { useVisibleNavEntries } from '@shared/navigation/useNavGates'
import {
  isPaletteCommandAvailable,
  selectPaletteGroups,
  useCommandContext,
  type PaletteCommand
} from '@shared/state/command-context'
import { useMailbox } from '@shared/state/mailbox'
import { openNewEvent } from '@shared/state/new-event'
import { useSearchHistory } from '@shared/state/search-history'
import { toastSuccess } from '@shared/state/toast'

import { useSearchBatchActions } from './useSearchBatchActions'

export interface SearchCommand extends PaletteCommand {
  /** 整个列表里唯一。 */
  key: string
  note?: string
  /** 执行后留在搜索里（换成另一次搜索），面板不关。 */
  stay?: boolean
  /** ⌘⌫ 删掉这一条（已保存的搜索）。 */
  remove?(): void
}

export interface SearchCommandGroup {
  id: string
  title: string
  commands: SearchCommand[]
}

export interface SearchCommands {
  /** 符合筛选词的命令，按显示顺序分组。 */
  groups: SearchCommandGroup[]
  /** 名字以输入开头的第一条打开类命令。普通搜索时带在结果最上面。 */
  startingWith(query: string): SearchCommand | undefined
  /** 刚打开时举的三个例子。 */
  examples: string[]
}

/** 举例时优先用的全局命令：当前页面的命令不够三条时补上。 */
const EXAMPLE_IDS: readonly string[] = ['compose', 'newMatter', 'toggleTheme', 'newTab']
const EXAMPLE_COUNT = 3
/** 普通搜索时能带出的全局命令。带出的命令排在第一、回车就执行，所以只放打开和新建，
 *  归档、重启这类会改动东西的只在命令模式里出现。 */
const INLINE_IDS: readonly string[] = ['compose', 'newMatter', 'newTab']

export interface UseSearchCommandsOptions {
  /** 命令模式里 `/` 后面的文字。 */
  filter: string
  /** 最近一次搜索的词，以及它带回来的邮件。 */
  lastSearch: string
  lastMailIds: readonly number[]
  onSearch(query: string): void
}

export function useSearchCommands({
  filter,
  lastSearch,
  lastMailIds,
  onSearch
}: UseSearchCommandsOptions): SearchCommands {
  const { t } = useTranslation()
  const api = useMailApi()
  const navigate = useNavigate()
  const registrations = useCommandContext((s) => s.registrations)
  const globalCommands = useGlobalPaletteCommands()
  const navEntries = useVisibleNavEntries()
  const mattersEnabled = useMattersEnabled()
  const saved = useSearchHistory((s) => s.saved)
  const history = useSearchHistory((s) => s.history)
  const { markAllRead, reRunAi } = useSearchBatchActions()
  const { data: mailboxes } = useQuery({
    queryKey: qk.mailboxes(),
    queryFn: () => api.email.listMailboxes(),
    staleTime: 30_000,
    meta: { optional: '只用来列出跳转到邮箱的命令，没读到就少几条' }
  })

  const all = useMemo((): SearchCommandGroup[] => {
    const group = (
      id: string,
      title: string,
      commands: ReadonlyArray<Omit<SearchCommand, 'key'>>
    ): SearchCommandGroup => ({
      id,
      title,
      commands: commands
        .filter(isPaletteCommandAvailable)
        .map((command) => ({ ...command, key: `c:${id}:${command.id}` }))
    })
    const context = selectPaletteGroups(registrations)
    const ids = [...lastMailIds]
    const searchHistory = useSearchHistory.getState()
    return [
      ...(['object', 'page'] as const).flatMap((level) =>
        context
          .filter((registration) => registration.level === level)
          .map(({ key, title, commands }) => group(key, title, commands))
      ),
      group(
        'last-search',
        t('search.command.lastSearch', { query: lastSearch }),
        lastSearch === ''
          ? []
          : [
              {
                id: 'markAllRead',
                label: t('palette.actions.markAllRead'),
                note: t('search.command.mailCount', { n: ids.length }),
                keywords: ['mark all read', '标为已读'],
                enabled: ids.length > 0,
                run: () => markAllRead(ids)
              },
              {
                id: 'reRunAi',
                label: t('palette.actions.reRunAi'),
                note: t('search.command.mailCount', { n: ids.length }),
                keywords: ['re-run ai analysis', '重新分析'],
                enabled: ids.length > 0,
                run: () => reRunAi(ids)
              },
              {
                id: 'save',
                label: t('palette.saved.save'),
                keywords: ['save search', '保存搜索'],
                enabled: !saved.some((one) => one.query === lastSearch),
                stay: true,
                run: () => {
                  searchHistory.addSaved(lastSearch, lastSearch)
                  toastSuccess(t('palette.saved.savedToast'))
                  onSearch(lastSearch)
                }
              }
            ]
      ),
      group('global', t('search.command.global'), [
        ...globalCommands.filter((command) => command.title === undefined),
        {
          id: 'clearHistory',
          label: t('search.command.clearHistory'),
          keywords: ['clear recent searches history', '清空最近搜索 搜索历史'],
          enabled: history.length > 0,
          stay: true,
          run: () => {
            searchHistory.clearHistory()
            onSearch('')
          }
        }
      ]),
      group('jump', t('palette.groups.jump'), [
        ...navPaletteEntries(navEntries).map((entry) => ({
          id: entry.id,
          label: navPaletteLabel(entry, t),
          note: t(entry.palette?.metaI18nKey ?? ''),
          keywords: ['go to open', '前往 打开'],
          run: () => navigateToNavEntry(navigate, entry)
        })),
        ...(mailboxes ?? [])
          .filter((m) => viewForMailbox(m.mailbox) !== 'all' || m.mailbox === ARCHIVE_LABEL)
          .map((m) => ({
            id: `mailbox:${m.mailbox}`,
            label: m.mailbox,
            note: t('palette.mailbox.hint', { unread: m.unread, total: m.total }),
            keywords: ['go to mailbox', '前往 邮箱'],
            run: () => {
              useMailbox.getState().setActive(m.mailbox)
              void navigate({ to: '/' })
            }
          }))
      ]),
      group(
        'saved',
        t('palette.saved.title'),
        saved.map((one) => ({
          id: one.id,
          label: one.name,
          keywords: ['saved search', '已保存的搜索'],
          stay: true,
          run: () => onSearch(one.query),
          remove: () => searchHistory.removeSaved(one.id)
        }))
      ),
      group(
        'titled',
        t('search.command.titled'),
        globalCommands.filter((command) => command.title !== undefined)
      ),
      group(
        'settings',
        t('palette.settings.title'),
        searchSettingsItems('', mattersEnabled, t).map((entry) => ({
          id: entry.id,
          label: settingsEntryTitle(entry, t),
          note: t(settingsTabLabelKey(entry.tab)),
          run: () => openSettingsEntry(navigate, entry)
        }))
      )
    ]
  }, [
    registrations,
    globalCommands,
    navEntries,
    mattersEnabled,
    mailboxes,
    saved,
    history,
    lastSearch,
    lastMailIds,
    markAllRead,
    reRunAi,
    onSearch,
    navigate,
    t
  ])

  const groups = useMemo((): SearchCommandGroup[] => {
    // 设置项有自己的搜索规则（显示名命中的在前，关键词也能搜到）。
    const settings = new Map(
      searchSettingsItems(filter, mattersEnabled, t).map((entry, i) => [entry.id, i])
    )
    const quick = quickEvent(filter, t)
    return all
      .map((group) => {
        if (group.id === 'settings') {
          const commands = group.commands
            .filter((c) => settings.has(c.id))
            .sort((a, b) => (settings.get(a.id) ?? 0) - (settings.get(b.id) ?? 0))
          return { ...group, commands }
        }
        const commands = group.commands.filter((c) => commandMatches(c, filter))
        return {
          ...group,
          commands: group.id === 'global' && quick ? [quick, ...commands] : commands
        }
      })
      .filter((group) => group.commands.length > 0)
  }, [all, filter, mattersEnabled, t])

  return useMemo(
    () => ({
      groups,
      startingWith: (query) => {
        const head = query.trim().toLowerCase()
        return all
          .flatMap((group) =>
            group.id === 'jump'
              ? group.commands
              : group.id === 'global'
                ? group.commands.filter((command) => INLINE_IDS.includes(command.id))
                : []
          )
          .find((command) => command.label.toLowerCase().startsWith(head))
      },
      examples: exampleLabels(all)
    }),
    [all, groups]
  )
}

function exampleLabels(all: readonly SearchCommandGroup[]): string[] {
  const global = all.find((group) => group.id === 'global')?.commands ?? []
  const context = all.slice(
    0,
    all.findIndex((group) => group.id === 'last-search')
  )
  return [
    ...new Set([
      ...context.slice(0, 1).flatMap((group) => group.commands.slice(0, 1).map((c) => c.label)),
      ...EXAMPLE_IDS.flatMap((id) => global.find((c) => c.id === id)?.label ?? [])
    ])
  ].slice(0, EXAMPLE_COUNT)
}

/** 「/新建日程 明天 15:00 评审」：拆出时间和标题，打开新建表单，由用户确认后保存。 */
function quickEvent(
  filter: string,
  t: ReturnType<typeof useTranslation>['t']
): SearchCommand | null {
  const parsed = calendarUiEnabled(detectUiPlatform()) ? parseQuickEvent(filter, new Date()) : null
  if (!parsed) return null
  const { start } = parsed
  const pad = (n: number): string => String(n).padStart(2, '0')
  const when =
    start &&
    `${start.getMonth() + 1}/${start.getDate()} ${pad(start.getHours())}:${pad(start.getMinutes())}`
  return {
    key: 'c:global:quick-event',
    id: 'quick-event',
    label: [
      t('calendar.palette.quickEvent', '新建日程「{title}」', {
        title: parsed.summary || t('calendar.shared.untitled', '未命名日程')
      }),
      when
    ]
      .filter(Boolean)
      .join(' · '),
    icon: CalendarPlus,
    run: () => openNewEvent(parsed)
  }
}
