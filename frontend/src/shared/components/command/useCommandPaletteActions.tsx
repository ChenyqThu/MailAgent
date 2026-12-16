import type React from 'react'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { CalendarPlus, Check, Folder, Loader2, RotateCcw, Sparkles } from 'lucide-react'
import { offerUndo } from '@shared/lib/deferredCommit'
import { toastFailure } from '@shared/lib/toastFailure'
import { calendarUiEnabled, detectUiPlatform } from '@shared/lib/mailBackend'
import { parseQuickEvent } from '@shared/components/calendar/lib/quickEvent'
import { openNewEvent } from '@shared/state/new-event'
import { usesCommandKey } from '@shared/lib/formatShortcut'
import { qk } from '@shared/lib/queryKeys'
import { matchesKeymap, useKeymapPresence } from '@shared/hooks/useKeymapShortcut'
import { useMailApi } from '@shared/hooks/useMailApi'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { useMailbox } from '@shared/state/mailbox'
import { useActiveEmail } from '@shared/state/active-email'
import { ARCHIVE_LABEL, viewForMailbox } from '@shared/lib/mailboxSemantics'
import { useEmailFilter } from '@shared/state/email-filter'
import { runGatewaySearchAgent } from '@shared/assistant/searchAgentClient'
import {
  isPaletteCommandAvailable,
  selectPaletteGroups,
  useCommandContext,
  type PaletteCommand
} from '@shared/state/command-context'
import { closeCommandPalette } from '@shared/state/command-palette'
import { useSearchHistory } from '@shared/state/search-history'
import { toastError, toastSuccess, useToastStore } from '@shared/state/toast'
import { hasDslToken, toggleDslToken } from '@shared/lib/dsl_token'
import type {
  EmailMeta,
  MailboxSummary,
  SearchAgentPhase,
  SearchHit
} from '@shared/api/types'
import type { TeamsSearchHitDto } from '@shared/api/teams'
import type { Matter } from '@shared/api/types/matter'
import type { ContactRowDto } from '@shared/api/types/contact'
import { useMattersEnabled } from '@shared/components/matters/hooks'
import { useMatterNavigation } from '@shared/components/matters/navigation'
import { useContactNavigation } from '@shared/components/contacts/navigation'
import { navigateToLibraryFile } from '@shared/components/library/deeplink'
import { useTeamsEnabled } from '@shared/components/teams/hooks'
import { cleanTeamsHumanLabel } from '@shared/components/teams/teamsMessageHelpers'
import { useSearchTabPage } from '@shared/state/search-tab'
import { useTeamsWorkspace } from '@shared/state/teams'
import type { LibrarySearchHit } from '@shared/api/types/library'
import {
  navigateToNavEntry,
  navPaletteEntries,
  navPaletteLabel,
  type NavEntry
} from '@shared/navigation/registry'
import { useVisibleNavEntries } from '@shared/navigation/useNavGates'
import { openSettingsEntry } from '@shared/components/settings/openSettingsEntry'
import {
  AI_TAB_ANCHOR_IDS,
  scrollToAnchorWhenReady
} from '@shared/components/settings/aiTabAnchors'
import { searchSettingsItems, settingsEntryTitle } from '@shared/components/settings/settingsSearchIndex'
import { settingsTabLabelKey } from '@shared/components/settings/settingsTabMeta'
import type { PaletteScopeVisibility } from './paletteMatters'
import { commandMatches, RESTART_COMMAND_ID, useGlobalPaletteCommands } from './paletteCommands'
import {
  type ActionRow,
  type ContextGroup,
  defaultHighlight,
  FIXED_FACETS,
  type FlatEntry,
  type Group,
  IS_WEB,
  type JumpRow,
  MAX_JUMP_MAILBOXES,
  MAX_SETTINGS_HITS,
  type PaletteProvider,
  type RecallRow,
  type SettingsRow
} from './commandPaletteTypes'
import { aiSearchErrorCode, describeAiSearchError, type AiSearchError } from './aiSearchError'

/** 批量重新分析同时在跑的封数上限。 */
const RERUN_CONCURRENCY = 4

export interface PaletteAiState {
  aiSearching: boolean
  setAiSearching: React.Dispatch<React.SetStateAction<boolean>>
  aiHits: SearchHit[]
  setAiHits: React.Dispatch<React.SetStateAction<SearchHit[]>>
  aiSummary: string | null
  setAiSummary: React.Dispatch<React.SetStateAction<string | null>>
  aiError: AiSearchError | null
  setAiError: React.Dispatch<React.SetStateAction<AiSearchError | null>>
  aiCompleted: boolean
  setAiCompleted: React.Dispatch<React.SetStateAction<boolean>>
  aiPhase: SearchAgentPhase
  setAiPhase: React.Dispatch<React.SetStateAction<SearchAgentPhase>>
  aiPhaseDetail: string | null
  setAiPhaseDetail: React.Dispatch<React.SetStateAction<string | null>>
  aiAbortRef: React.RefObject<AbortController | null>
}

export interface UseCommandPaletteActionsOptions {
  open: boolean
  query: string
  setQuery: React.Dispatch<React.SetStateAction<string>>
  debouncedRaw: string
  /** 用户用方向键或鼠标选中的行；null = 没选过，高亮停在默认行。 */
  selectedId: string | null
  setSelectedId: (id: string | null) => void
  /** 执行完命令或跳转后调用：下次打开不再带出这次的查询，免得 ⌘K 加回车把同一个动作再做一遍。 */
  dropQuery: () => void
  focusInput: () => void
  dialogRef: React.RefObject<HTMLDivElement | null>
  handleTab: (e: React.KeyboardEvent<HTMLDivElement>) => void
  mailboxes: MailboxSummary[]
  hits: SearchHit[]
  dedupedHits: SearchHit[]
  visibleMatterHits: Matter[]
  visibleContactHits: ContactRowDto[]
  libraryHits: Array<LibrarySearchHit & { id: number }>
  teamsHits: TeamsSearchHitDto[]
  scopeVisibility: PaletteScopeVisibility
  failed: Readonly<Record<PaletteProvider, boolean>>
  stale: Readonly<Record<PaletteProvider, boolean>>
  isSettling: boolean
  retryProvider: (provider: PaletteProvider) => void
  ai: PaletteAiState
}

export interface UseCommandPaletteActionsResult {
  activateHit: (hit: SearchHit) => void
  activateTeamsHit: (hit: TeamsSearchHitDto) => void
  openTeamsInSearchPage: () => void
  activateMatter: (matter: Matter) => void
  activateContact: (contact: ContactRowDto) => void
  activateLibraryFile: (fileId: number) => void
  runAiSearch: () => Promise<void>
  openAiModelSettings: () => void
  switchToPlainSearch: () => void
  toggleFacet: (token: string) => void
  saveCurrentSearch: () => void
  retry: (provider: PaletteProvider) => void
  contextGroups: ContextGroup[]
  jumpItems: JumpRow[]
  recallItems: RecallRow[]
  commandItems: PaletteCommand[]
  settingsItems: SettingsRow[]
  facetChips: ReadonlyArray<{ token: string; label: string; active: boolean }>
  actionItems: ActionRow[]
  flat: FlatEntry[]
  highlight: number
  /** 选中第几行（鼠标移过来时用）。 */
  moveTo: (index: number) => void
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void
}

/** 已加载的邮件列表里，这些邮件中确定还没读的。没加载过的不知道原来的状态，不算在内。 */
function knownUnreadIds(client: QueryClient, ids: readonly number[]): number[] {
  const wanted = new Set(ids)
  const unread = new Set<number>()
  for (const [, rows] of client.getQueriesData<unknown>({ queryKey: qk.emails.all() })) {
    if (!Array.isArray(rows)) continue
    for (const row of rows as EmailMeta[]) {
      if (row.is_read === false && wanted.has(row.internal_id)) unread.add(row.internal_id)
    }
  }
  return [...unread]
}

export function useCommandPaletteActions({
  open,
  query,
  setQuery,
  debouncedRaw,
  selectedId,
  setSelectedId,
  dropQuery,
  focusInput,
  handleTab,
  mailboxes,
  hits,
  dedupedHits,
  visibleMatterHits,
  visibleContactHits,
  libraryHits,
  teamsHits,
  scopeVisibility,
  failed,
  stale,
  isSettling,
  retryProvider,
  ai
}: UseCommandPaletteActionsOptions): UseCommandPaletteActionsResult {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const navigate = useNavigate()
  const router = useRouter()
  const queryClient = useQueryClient()
  const openMatter = useMatterNavigation((state) => state.open)
  const openContact = useContactNavigation((state) => state.open)
  const activeMailbox = useMailbox((s) => s.active)
  const setActiveMailbox = useMailbox((s) => s.setActive)
  const setActiveEmail = useActiveEmail((s) => s.setActive)
  const setView = useEmailFilter((s) => s.setView)
  const addSaved = useSearchHistory((s) => s.addSaved)
  const history = useSearchHistory((s) => s.history)
  const savedSearches = useSearchHistory((s) => s.saved)
  const removeHistory = useSearchHistory((s) => s.removeHistory)
  const removeSaved = useSearchHistory((s) => s.removeSaved)
  const registrations = useCommandContext((s) => s.registrations)
  const globalCommands = useGlobalPaletteCommands()
  useKeymapPresence(
    [
      'paletteNavigate',
      'paletteNextGroup',
      'paletteRun',
      'paletteAiSearch',
      'paletteRemoveRecent',
      'paletteDismiss'
    ],
    open
  )
  const mattersEnabled = useMattersEnabled()
  const teamsEnabled = useTeamsEnabled()
  const liveQuery = query.trim()

  const visibleNavEntries = useVisibleNavEntries()
  const paletteNavEntries: readonly NavEntry[] = useMemo(
    () => navPaletteEntries(visibleNavEntries),
    [visibleNavEntries]
  )

  const activateHit = useCallback(
    (hit: SearchHit): void => {
      const targetView = viewForMailbox(hit.mailbox)
      closeCommandPalette()
      setView(targetView)
      if (hit.mailbox) setActiveMailbox(hit.mailbox)
      setActiveEmail(hit.internal_id, { navTarget: true })
      void navigate({ to: '/', search: { view: targetView } })
    },
    [setView, setActiveMailbox, setActiveEmail, navigate]
  )

  const activateMatter = useCallback(
    (matter: Matter): void => {
      closeCommandPalette()
      openMatter(matter.public_id)
      void navigate({ to: '/matters' })
    },
    [navigate, openMatter]
  )

  const activateContact = useCallback(
    (contact: ContactRowDto): void => {
      closeCommandPalette()
      openContact(contact.id)
      void navigate({ to: '/contacts' })
    },
    [navigate, openContact]
  )

  const activateLibraryFile = useCallback(
    (fileId: number): void => {
      closeCommandPalette()
      navigateToLibraryFile(router, fileId)
    },
    [router]
  )

  const activateTeamsHit = useCallback(
    (hit: TeamsSearchHitDto): void => {
      const safeTitle =
        cleanTeamsHumanLabel(hit.conversationDisplayName) || t('palette.teams.unknownConversation')
      closeCommandPalette()
      useTeamsWorkspace.getState().selectConversation(hit.conversationId, {
        title: safeTitle,
        focusMessageId: hit.messageId
      })
      void navigate({ to: '/teams' })
    },
    [navigate, t]
  )

  const openTeamsInSearchPage = useCallback((): void => {
    const q = query.trim()
    closeCommandPalette()
    if (q.length > 0) useSearchTabPage.getState().setQuery(q)
    useSearchTabPage.getState().setActiveTab('teams')
    void navigate({ to: '/search' })
  }, [navigate, query])

  const {
    aiSearching,
    setAiSearching,
    aiHits,
    setAiHits,
    setAiSummary,
    setAiError,
    setAiCompleted,
    setAiPhase,
    setAiPhaseDetail,
    aiAbortRef
  } = ai

  const runAiSearch = useCallback(async (): Promise<void> => {
    const nl = query.trim()
    if (nl.length === 0 || aiSearching) return
    const ac = new AbortController()
    aiAbortRef.current = ac
    setAiSearching(true)
    setAiHits([])
    setAiSummary(null)
    setAiError(null)
    setAiCompleted(false)
    setAiPhase('searching')
    setAiPhaseDetail(null)
    try {
      const res = await runGatewaySearchAgent(mailApi, {
        query: nl,
        mailbox: activeMailbox || undefined,
        signal: ac.signal,
        onPhase: (p, detail) => {
          if (!ac.signal.aborted) {
            setAiPhase(p)
            setAiPhaseDetail((prev) => (detail !== undefined ? detail : prev))
          }
        }
      })
      if (ac.signal.aborted) return
      if (res.ok) {
        setAiHits(res.hits)
        setAiSummary(res.summary)
        setAiCompleted(true)
        setSelectedId(null)
        return
      }
      if (res.fallbackDsl) {
        setQuery(res.fallbackDsl)
        toastSuccess(t('palette.ai.fellBack'))
        return
      }
      const code = res.error?.code ?? ''
      if (code === 'E_ABORTED') return
      setAiError(describeAiSearchError(code, t))
    } catch (err) {
      if (ac.signal.aborted) return
      setAiError(describeAiSearchError(aiSearchErrorCode(err), t))
    } finally {
      if (!ac.signal.aborted) setAiSearching(false)
    }
  }, [
    query,
    aiSearching,
    aiAbortRef,
    setAiSearching,
    setAiHits,
    setAiSummary,
    setAiError,
    setAiCompleted,
    setAiPhase,
    setAiPhaseDetail,
    setSelectedId,
    mailApi,
    activeMailbox,
    setQuery,
    t
  ])

  /** AI 检索报「还没设置模型」时的去处：关掉面板，打开设置的 AI 页并滚到模型那一节。 */
  const openAiModelSettings = useCallback((): void => {
    closeCommandPalette()
    void navigate({
      to: '/settings',
      search: { tab: 'ai', anchor: AI_TAB_ANCHOR_IDS.modelServices }
    })
    scrollToAnchorWhenReady(AI_TAB_ANCHOR_IDS.modelServices, AI_TAB_ANCHOR_IDS.gateway)
  }, [navigate])

  const switchToPlainSearch = useCallback((): void => {
    if (aiAbortRef.current) {
      aiAbortRef.current.abort()
      aiAbortRef.current = null
    }
    setAiSearching(false)
    setAiHits([])
    setAiSummary(null)
    setAiError(null)
    setAiCompleted(false)
    setAiPhase('searching')
    setAiPhaseDetail(null)
    setSelectedId(null)
    focusInput()
  }, [
    aiAbortRef,
    setAiSearching,
    setAiHits,
    setAiSummary,
    setAiError,
    setAiCompleted,
    setAiPhase,
    setAiPhaseDetail,
    setSelectedId,
    focusInput
  ])

  const toggleFacet = useCallback(
    (token: string): void => {
      setQuery((q) => toggleDslToken(q, token))
      focusInput()
    },
    [setQuery, focusInput]
  )

  const saveCurrentSearch = useCallback((): void => {
    const q = query.trim()
    if (q.length === 0) return
    addSaved(q, q)
    toastSuccess(t('palette.saved.savedToast'))
  }, [query, addSaved, t])

  const runStoredQuery = useCallback(
    (q: string): void => {
      switchToPlainSearch()
      setQuery(q)
    },
    [switchToPlainSearch, setQuery]
  )

  const retry = useCallback(
    (provider: PaletteProvider): void => {
      retryProvider(provider)
      focusInput()
    },
    [retryProvider, focusInput]
  )

  /** 先关面板再执行：命令常常会打开弹窗或换页，焦点要交给它们。 */
  const runAndClose = useCallback(
    (command: PaletteCommand): PaletteCommand => ({
      ...command,
      run: () => {
        dropQuery()
        closeCommandPalette()
        return command.run()
      }
    }),
    [dropQuery]
  )

  const contextGroups: ContextGroup[] = useMemo(
    () =>
      (['object', 'page'] as const).flatMap((level) =>
        // open 进依赖：区域看不看得见在每次打开面板时重新判断。
        (open ? selectPaletteGroups(registrations) : [])
          .filter((registration) => registration.level === level)
          .map(({ key, title, commands }) => ({
            group: `context:${key}` as const,
            title,
            commands: commands
              .filter((command) => liveQuery === '' || commandMatches(command, liveQuery))
              .map(runAndClose)
          }))
          .filter(({ commands }) => commands.length > 0)
      ),
    [open, registrations, liveQuery, runAndClose]
  )

  // 「新建日程 明天 15:00 评审」：拆出时间和标题，打开新建表单，由用户确认后保存。
  const quickEventCommand: PaletteCommand | null = useMemo(() => {
    const parsed = calendarUiEnabled(detectUiPlatform())
      ? parseQuickEvent(liveQuery, new Date())
      : null
    if (!parsed) return null
    const { start } = parsed
    const when = start
      ? `${start.getMonth() + 1}/${start.getDate()} ${String(start.getHours()).padStart(2, '0')}:${String(start.getMinutes()).padStart(2, '0')}`
      : ''
    return {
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
  }, [liveQuery, t])

  const commandItems: PaletteCommand[] = useMemo(
    () =>
      [
        ...(quickEventCommand ? [quickEventCommand] : []),
        ...globalCommands.filter(
          (command) =>
            isPaletteCommandAvailable(command) &&
            (liveQuery === ''
              ? command.id === RESTART_COMMAND_ID
              : commandMatches(command, liveQuery))
        )
      ].map(runAndClose),
    [globalCommands, liveQuery, runAndClose, quickEventCommand]
  )

  const settingsItems: SettingsRow[] = useMemo(
    () =>
      liveQuery === ''
        ? []
        : searchSettingsItems(liveQuery, mattersEnabled, t)
            .slice(0, MAX_SETTINGS_HITS)
            .map((entry) => ({
              id: entry.id,
              label: settingsEntryTitle(entry, t),
              tabLabel: t(settingsTabLabelKey(entry.tab)),
              run: () => {
                dropQuery()
                closeCommandPalette()
                openSettingsEntry(navigate, entry)
              }
            })),
    [liveQuery, mattersEnabled, t, dropQuery, navigate]
  )

  const recallItems: RecallRow[] = useMemo(
    () =>
      liveQuery !== ''
        ? []
        : [
            ...history.map((q) => ({
              id: `history:${q}`,
              kind: 'history' as const,
              label: q,
              run: () => runStoredQuery(q),
              remove: () => removeHistory(q)
            })),
            ...savedSearches.map((saved) => ({
              id: `saved:${saved.id}`,
              kind: 'saved' as const,
              label: saved.name,
              run: () => runStoredQuery(saved.query),
              remove: () => removeSaved(saved.id)
            }))
          ],
    [liveQuery, history, savedSearches, runStoredQuery, removeHistory, removeSaved]
  )

  // Note: AI entry click uses `runAiSearch` directly in JSX rather than capturing
  // `aiAbortRef`-touching callbacks inside this render-time `useMemo`.
  const jumpItems: JumpRow[] = useMemo(() => {
    const out: JumpRow[] = []
    // 用输入框里的当前内容匹配，不等防抖：输入后马上回车，执行的不能是上一次查询留下的行。
    const q = liveQuery

    if (liveQuery.length > 0 && !IS_WEB) {
      out.push({
        id: 'ai:understand',
        isAiEntry: true,
        icon: aiSearching ? (
          <Loader2
            size={14}
            strokeWidth={1.75}
            className="animate-spin motion-reduce:animate-none"
            aria-hidden
          />
        ) : (
          <Sparkles size={14} strokeWidth={1.75} />
        ),
        label: (
          <span className="text-body flex-1 truncate">
            <span className="text-ink-fg font-medium">
              {t('palette.ai.understand', { query: liveQuery })}
            </span>
            {!aiSearching && (
              <>
                <span className="text-ink-fg-3 mx-1">·</span>
                <span className="text-ink-fg-2">{t('palette.ai.understandHint')}</span>
              </>
            )}
          </span>
        ),
        run: () => {}
      })
    }

    const builtinMailboxes = mailboxes.filter(
      (m) => viewForMailbox(m.mailbox) !== 'all' || m.mailbox === ARCHIVE_LABEL
    )
    const baseList =
      q.length === 0
        ? builtinMailboxes.slice(0, MAX_JUMP_MAILBOXES)
        : builtinMailboxes
            .filter((m) => m.mailbox.toLowerCase().includes(q.toLowerCase()))
            .slice(0, MAX_JUMP_MAILBOXES)

    for (const mb of baseList) {
      const matchedCount = hits.filter((h) => h.mailbox === mb.mailbox).length
      const showMatch = matchedCount > 0 && q === debouncedRaw.trim()
      const trailing = showMatch
        ? t('palette.mailbox.matchedSuffix', { query: q, n: matchedCount })
        : t('palette.mailbox.hint', { unread: mb.unread, total: mb.total })
      out.push({
        id: `mailbox:${mb.mailbox}`,
        icon: <Folder size={14} strokeWidth={1.75} />,
        label: (
          <span className="text-body flex-1 truncate">
            <span className="text-ink-fg font-medium">{mb.mailbox}</span>
            <span className="text-ink-fg-3 mx-1">·</span>
            <span className="text-ink-fg-2">{trailing}</span>
          </span>
        ),
        run: () => {
          dropQuery()
          closeCommandPalette()
          setActiveMailbox(mb.mailbox)
          void navigate({ to: '/' })
        }
      })
    }

    const needle = q.toLowerCase()
    for (const entry of paletteNavEntries) {
      const label = navPaletteLabel(entry, t)
      const hidden =
        needle === '' ? entry.palette?.searchOnly === true : !label.toLowerCase().includes(needle)
      if (hidden) continue
      out.push({
        id: `jump:${entry.id}`,
        icon: entry.icon(),
        label: (
          <span className="text-body flex-1 truncate">
            <span className="text-ink-fg font-medium">{label}</span>
            <span className="text-ink-fg-3 mx-1">·</span>
            <span className="text-ink-fg-2">{t(entry.palette?.metaI18nKey ?? '')}</span>
          </span>
        ),
        run: () => {
          dropQuery()
          closeCommandPalette()
          navigateToNavEntry(navigate, entry)
        }
      })
    }
    return out
  }, [
    debouncedRaw,
    liveQuery,
    dropQuery,
    aiSearching,
    hits,
    mailboxes,
    navigate,
    setActiveMailbox,
    paletteNavEntries,
    t
  ])

  const facetChips: ReadonlyArray<{ token: string; label: string; active: boolean }> = useMemo(
    () =>
      FIXED_FACETS.map((f) => ({
        token: f.token,
        label: t(f.labelKey),
        active: hasDslToken(query, f.token)
      })),
    [query, t]
  )

  const markAllRead = useOptimisticMutation({
    mutationFn: async ({ ids }: { ids: number[]; unreadIds: number[] }) =>
      (await mailApi.email.flag(null, { ids, isRead: true, allowConcurrent: true })) as
        | { not_found?: number[] }
        | undefined,
    optimistic: ({ ids }) => {
      const marked = new Set(ids)
      return [
        // 这个前缀下还有计数之类的缓存，只改写邮件行的数组。
        patchCache<unknown>(qk.emails.all(), (rows) =>
          Array.isArray(rows)
            ? (rows as EmailMeta[]).map((row) =>
                marked.has(row.internal_id) ? { ...row, is_read: true } : row
              )
            : rows
        ),
        // 这个前缀下还有 AI 字段等缓存，只改写带已读状态的详情。
        ...ids.map((id) =>
          patchCache<unknown>(qk.email.detail(id), (detail) =>
            typeof detail === 'object' && detail !== null && 'is_read' in detail
              ? { ...detail, is_read: true }
              : detail
          )
        )
      ]
    },
    errorTitle: t('palette.actions.errToast'),
    onSuccess: (result, { ids, unreadIds }, { undo }) => {
      // 搜索索引里可能还有已经删掉的邮件，后端把它们列在 not_found 里，整批仍算成功。
      const failedCount = result?.not_found?.length ?? 0
      const failedTitle = t('palette.actions.partialFail', { failed: failedCount })
      if (failedCount === ids.length) {
        toastError(failedTitle)
        return
      }
      const title = t('palette.actions.markedReadToast', { n: ids.length - failedCount })
      const detail = failedCount > 0 ? failedTitle : undefined
      if (unreadIds.length === 0) {
        toastSuccess(title, detail)
        return
      }
      offerUndo({
        title,
        detail,
        undo: () =>
          undo(() =>
            mailApi.email.flag(null, { ids: unreadIds, isRead: false, allowConcurrent: true })
          )
      })
    }
  })
  const { mutate: mutateMarkAllRead } = markAllRead

  const reRunAi = useCallback(
    async (ids: readonly number[]): Promise<void> => {
      const run = async (batch: readonly number[]): Promise<void> => {
        const toasts = useToastStore.getState()
        let stopped = false
        let settledCount = 0
        const progressId = toasts.push({
          variant: 'info',
          title: t('palette.actions.reRunProgress', { n: batch.length }),
          progress: 0,
          // 只停还没发出的；已经在跑的照常跑完。
          action: { label: t('palette.actions.reRunStop'), onClick: () => (stopped = true) }
        })
        const failedIds: number[] = []
        const errors: unknown[] = []
        let next = 0
        // 一次全发会打满模型服务的额度，限并发。
        const worker = async (): Promise<void> => {
          while (!stopped && next < batch.length) {
            const id = batch[next++]
            try {
              await mailApi.llm.run(id, { force: true })
            } catch (err) {
              failedIds.push(id)
              errors.push(err)
            }
            settledCount += 1
            useToastStore.getState().setProgress(progressId, settledCount / batch.length)
          }
        }
        await Promise.all(
          Array.from({ length: Math.min(RERUN_CONCURRENCY, batch.length) }, worker)
        )
        useToastStore.getState().dismiss(progressId)
        const notStarted = batch.length - settledCount
        const done = settledCount - failedIds.length
        if (failedIds.length > 0) {
          console.error('[palette] re-run AI failed', errors)
          const retryIds = [...failedIds]
          toastFailure({
            title: t('palette.actions.partialFail', { failed: retryIds.length }),
            error: errors[0],
            t,
            detail:
              notStarted > 0 ? t('palette.actions.reRunNotStarted', { n: notStarted }) : undefined,
            action: {
              label: t('palette.actions.reRunRetryFailed', { n: retryIds.length }),
              onClick: () => void run(retryIds)
            }
          })
        } else if (notStarted > 0) {
          toastSuccess(t('palette.actions.reRunStoppedToast', { n: done, rest: notStarted }))
        } else {
          toastSuccess(t('palette.actions.reRunDoneToast', { n: done }))
        }
        await queryClient.invalidateQueries({ queryKey: qk.emails.all() })
      }
      await run(ids)
    },
    [mailApi, queryClient, t]
  )

  const actionItems: ActionRow[] = useMemo(() => {
    if (dedupedHits.length === 0) return []
    const ids = dedupedHits.map((h) => h.internal_id)
    return [
      {
        id: 'action:markAllRead',
        iconTone: 'ok',
        icon: <Check size={14} strokeWidth={1.75} />,
        label: t('palette.actions.markAllRead'),
        meta: t('palette.actions.markAllReadMeta', { n: ids.length }),
        run: () => {
          dropQuery()
          closeCommandPalette()
          mutateMarkAllRead({ ids, unreadIds: knownUnreadIds(queryClient, ids) })
        }
      },
      {
        id: 'action:reRunAi',
        iconTone: 'info',
        icon: <RotateCcw size={14} strokeWidth={1.75} />,
        label: t('palette.actions.reRunAi'),
        meta: t('palette.actions.reRunAiMeta', { n: ids.length }),
        run: () => {
          dropQuery()
          closeCommandPalette()
          void reRunAi(ids)
        }
      }
    ]
  }, [dedupedHits, queryClient, mutateMarkAllRead, reRunAi, dropQuery, t])

  // 这里的顺序就是面板的顺序：CommandPaletteList 按同样的组序渲染，行号从 flat 里查。
  const flat: FlatEntry[] = useMemo(() => {
    const out: FlatEntry[] = []
    const pushHits = <T,>(
      group: PaletteProvider,
      visible: boolean,
      rows: readonly T[],
      toEntry: (row: T) => Pick<FlatEntry, 'id' | 'run'>
    ): void => {
      if (!visible) return
      if (failed[group]) {
        out.push({ id: `${group}:retry`, group, lowPriority: true, run: () => retry(group) })
      }
      for (const row of rows) out.push({ ...toEntry(row), group, stale: stale[group] })
    }
    if (scopeVisibility.showNonProviderGroups) {
      for (const { group, commands } of contextGroups) {
        for (const c of commands) out.push({ id: `${group}:${c.id}`, group, run: c.run })
      }
      for (const j of jumpItems) {
        out.push({ id: j.id, group: 'jump', isAiEntry: j.isAiEntry, run: j.run })
      }
      for (const c of commandItems) {
        // 按标题找到的对话、群聊、报告常和邮件主题重名，默认高亮让给真正的搜索结果。
        out.push({ id: `command:${c.id}`, group: 'command', lowPriority: !!c.title, run: c.run })
      }
      for (const { id, run, remove } of recallItems) {
        out.push({ id, group: 'recall', run, remove })
      }
      // 设置项的搜索词很宽（token、email 都会命中），默认高亮让给真正的搜索结果。
      for (const { id, run } of settingsItems) {
        out.push({ id: `settings:${id}`, group: 'settings', lowPriority: true, run })
      }
    }
    pushHits('matter', scopeVisibility.showMatter, visibleMatterHits, (matter) => ({
      id: `matter:${matter.public_id}`,
      run: () => activateMatter(matter)
    }))
    pushHits('contact', scopeVisibility.showContact, visibleContactHits, (contact) => ({
      id: `contact:${contact.id}`,
      run: () => activateContact(contact)
    }))
    pushHits('library', scopeVisibility.showLibrary, libraryHits, (file) => ({
      id: `library:${file.id}`,
      run: () => activateLibraryFile(file.id)
    }))
    pushHits('teams', scopeVisibility.showTeams && teamsEnabled, teamsHits, (hit) => ({
      id: `teams:${hit.conversationId}:${hit.messageId}`,
      run: () => activateTeamsHit(hit)
    }))
    if (scopeVisibility.showEmail) {
      for (const h of aiHits) {
        out.push({ id: `ai:${h.internal_id}`, group: 'ai', run: () => activateHit(h) })
      }
    }
    pushHits('email', scopeVisibility.showEmail, dedupedHits, (h) => ({
      id: `email:${h.internal_id}`,
      run: () => activateHit(h)
    }))
    if (scopeVisibility.showNonProviderGroups) {
      for (const { id, run } of actionItems) out.push({ id, group: 'actions', run })
    }
    return out
  }, [
    contextGroups,
    jumpItems,
    commandItems,
    recallItems,
    settingsItems,
    visibleMatterHits,
    visibleContactHits,
    libraryHits,
    teamsHits,
    teamsEnabled,
    aiHits,
    dedupedHits,
    actionItems,
    scopeVisibility,
    failed,
    stale,
    retry,
    activateMatter,
    activateContact,
    activateLibraryFile,
    activateTeamsHit,
    activateHit
  ])

  const selectedIndex = selectedId === null ? -1 : flat.findIndex((f) => f.id === selectedId)
  const highlight = selectedIndex >= 0 ? selectedIndex : defaultHighlight(flat)

  const moveTo = useCallback(
    (index: number): void => setSelectedId(flat[index]?.id ?? null),
    [flat, setSelectedId]
  )

  const jumpToGroupBoundary = useCallback(
    (forward: boolean) => {
      const groups: Group[] = [...new Set(flat.map((f) => f.group))]
      if (groups.length <= 1) return
      const current = groups.indexOf(flat[highlight].group)
      const next = groups[(current + (forward ? 1 : -1) + groups.length) % groups.length]
      moveTo(flat.findIndex((f) => f.group === next))
    },
    [flat, highlight, moveTo]
  )

  // 输入后马上回车时，当前查询的结果可能还没到，高亮的是上一次的行或备选行。先记下这次回车，
  // 等结果到了再执行；期间改了输入、动了方向键或关了面板就作废。
  const pendingEnterRef = useRef<string | null>(null)
  const highlighted: FlatEntry | undefined = flat[highlight]
  const awaitingResults =
    isSettling &&
    selectedIndex < 0 &&
    (!highlighted || !!highlighted.stale || !!highlighted.isAiEntry || !!highlighted.lowPriority)

  useEffect(() => {
    if (pendingEnterRef.current === null) return
    if (!open || pendingEnterRef.current !== query || selectedIndex >= 0) {
      pendingEnterRef.current = null
      return
    }
    if (awaitingResults) return
    pendingEnterRef.current = null
    // 只有 AI 搜索可选时不自动启动，它要花时间和额度，得用户看着它再按一次。
    if (highlighted && !highlighted.isAiEntry) void highlighted.run()
  }, [open, query, selectedIndex, awaitingResults, highlighted])

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      // 输入法选词时的回车和方向键归输入法。
      if (e.nativeEvent.isComposing) return
      pendingEnterRef.current = null
      const mod = usesCommandKey() ? e.metaKey : e.ctrlKey
      if (e.key === 'Escape') {
        e.preventDefault()
        closeCommandPalette()
        return
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        if (flat.length === 0) return
        moveTo((highlight + (e.key === 'ArrowDown' ? 1 : -1) + flat.length) % flat.length)
        return
      }
      if (matchesKeymap(e, 'paletteRemoveRecent') && query === '' && highlighted?.remove) {
        e.preventDefault()
        // 删掉后高亮留在原处：下一条顶上来，没有下一条就停在上一条。
        const next = flat[highlight + 1]?.remove ? highlight + 1 : highlight - 1
        moveTo(next)
        highlighted.remove()
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        if (mod && !IS_WEB && liveQuery !== '') {
          void runAiSearch()
          return
        }
        if (awaitingResults) {
          pendingEnterRef.current = query
          return
        }
        if (!highlighted) return
        if (highlighted.isAiEntry) void runAiSearch()
        else void highlighted.run()
        return
      }
      if (e.key === 'Tab') {
        if (flat.length === 0) {
          handleTab(e)
          return
        }
        e.preventDefault()
        jumpToGroupBoundary(!e.shiftKey)
      }
    },
    [
      flat,
      highlight,
      highlighted,
      awaitingResults,
      moveTo,
      handleTab,
      jumpToGroupBoundary,
      query,
      liveQuery,
      runAiSearch
    ]
  )

  return {
    activateHit,
    activateTeamsHit,
    openTeamsInSearchPage,
    activateMatter,
    activateContact,
    activateLibraryFile,
    runAiSearch,
    openAiModelSettings,
    switchToPlainSearch,
    toggleFacet,
    saveCurrentSearch,
    retry,
    contextGroups,
    jumpItems,
    recallItems,
    commandItems,
    settingsItems,
    facetChips,
    actionItems,
    flat,
    highlight,
    moveTo,
    onKeyDown
  }
}
