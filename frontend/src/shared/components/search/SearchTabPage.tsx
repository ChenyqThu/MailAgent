// 「新标签页」搜索页（task 08-27-l4-tab-workspace P2 补批 Lane S + M6 可拖拽分类 Tab）。
//
// 形态：slogo → 大搜索框 → hint chips → 横向可拖拽分类 Tab（SearchCategoryTabs）→
// 仅渲染当前激活 Tab 的结果面板（SearchResultGroups）。所有已启用数据源并行查询，
// 各 Tab 实时展示命中计数与独立的加载 Spinner。
//
// query / activeTab / tabOrder / AI 结果态住在 `state/search-tab.ts`。
// 本组件只留纯视图态（highlight 悬停光标 —— remount 归零无感）。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { AlertTriangle, BookmarkPlus, Search as SearchGlyph, X } from 'lucide-react'

import { getTeamsApi, type TeamsSearchHitDto } from '@shared/api/teams'
import type { SearchHit } from '@shared/api/types'
import type { ContactRowDto } from '@shared/api/types/contact'
import type { Matter } from '@shared/api/types/matter'
import { runGatewaySearchAgent } from '@shared/assistant/searchAgentClient'
import {
  aiSearchErrorCode,
  describeAiSearchError
} from '@shared/components/command/aiSearchError'
import type { PaletteProvider } from '@shared/components/command/commandPaletteTypes'
import { LIBRARY_MAX_HITS, libraryAddressableHits } from '@shared/components/command/paletteLibrary'
import { useContactsApi, useContactsEnabled } from '@shared/components/contacts/hooks'
import { useContactNavigation } from '@shared/components/contacts/navigation'
import { PageFrame } from '@shared/components/layout/PageFrame'
import { navigateToLibraryFile } from '@shared/components/library/deeplink'
import { useLibraryApi } from '@shared/components/library/hooks'
import { useProgressiveLibrarySearch } from '@shared/components/library/useProgressiveLibrarySearch'
import { useMattersApi, useMattersEnabled } from '@shared/components/matters/hooks'
import { useMatterNavigation } from '@shared/components/matters/navigation'
import { useTeamsEnabled } from '@shared/components/teams/hooks'
import { cleanTeamsHumanLabel } from '@shared/components/teams/teamsMessageHelpers'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Kbd } from '@shared/components/ui/Kbd'
import { useDebouncedValue } from '@shared/hooks/useDebouncedValue'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useProgressiveEmailSearch } from '@shared/hooks/useProgressiveEmailSearch'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'
import { hasDslToken, toggleDslToken } from '@shared/lib/dsl_token'
import { usesCommandKey } from '@shared/lib/formatShortcut'
import { extractTerms } from '@shared/lib/highlight_terms'
import { viewForMailbox } from '@shared/lib/mailboxSemantics'
import { qk } from '@shared/lib/queryKeys'
import { desktopMacEnabled } from '@shared/navigation/useNavGates'
import { useActiveEmail } from '@shared/state/active-email'
import { useEmailFilter } from '@shared/state/email-filter'
import { useMailbox } from '@shared/state/mailbox'
import { useDomainCollapsed } from '@shared/state/nav-shell'
import { useSearchHistory } from '@shared/state/search-history'
import {
  isSearchCategoryId,
  type SearchCategoryId,
  useSearchTabPage
} from '@shared/state/search-tab'
import { openObjectTab } from '@shared/state/tab-workspace-bridge'
import { useTeamsWorkspace } from '@shared/state/teams'
import { toastSuccess } from '@shared/state/toast'

import { SearchCategoryTabs } from './SearchCategoryTabs'
import { SearchRecallColumn } from './SearchRecallColumn'
import { SearchRecentOpens } from './SearchRecentOpens'
import { FLAT_BASE, SearchResultGroups } from './SearchResultGroups'
import { useRecentOpens, type RecentEntry } from './useRecentOpens'

function resolveBuildTarget(): string | undefined {
  const metaTarget = (import.meta as unknown as { env?: { VITE_BUILD_TARGET?: string } }).env
    ?.VITE_BUILD_TARGET
  if (metaTarget) return metaTarget
  if (typeof process !== 'undefined') return process.env?.VITE_BUILD_TARGET
  return undefined
}
const IS_WEB = resolveBuildTarget() === 'web'

// 与 palette 同一截断口径（同 query key 必须同 limit —— 缓存是共享的，limit 不同会让
// 两个消费方拿到彼此的形状）。
const MAX_EMAIL_HITS = 50
const MAX_TEAMS_HITS = 50
const MAX_CONTACT_HITS = 8
const CONTACT_FETCH_LIMIT = 16
/** 发件人示例从往来最多的前几位里挑（排除自己和隐藏的人）。 */
const EXAMPLE_CONTACT_LIMIT = 5
const FROM_PREFIX = 'from:'
const DEBOUNCE_MS = 250

interface FlatEntry {
  /** 重试行：有别的结果时，默认高亮不停在它上面。 */
  retry?: boolean
  /** 上一次查询留下的行，当前查询的结果还没到。 */
  stale?: boolean
  run(): void
  /** ⌘⌫ 删除这一行（最近搜索、已保存的搜索）。 */
  remove?(): void
}

function readTabParamFromLocation(router: unknown): SearchCategoryId | null {
  const loc = (
    router as { state?: { location?: { search?: unknown; searchStr?: string } } } | null
  )?.state?.location
  const searchObj = loc?.search
  if (searchObj && typeof searchObj === 'object' && 'tab' in searchObj) {
    const raw = (searchObj as { tab?: unknown }).tab
    if (isSearchCategoryId(raw)) return raw
  }
  if (typeof loc?.searchStr === 'string' && loc.searchStr) {
    const raw = new URLSearchParams(loc.searchStr).get('tab')
    if (isSearchCategoryId(raw)) return raw
  }
  if (typeof window !== 'undefined' && window.location?.search) {
    const raw = new URLSearchParams(window.location.search).get('tab')
    if (isSearchCategoryId(raw)) return raw
  }
  return null
}

export function SearchTabPage(): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  // 深链走 `router.history.push`（`/library` 还不是已注册路由，见 deeplink.ts 头注）。
  const router = useRouter()
  const mailApi = useMailApi()
  const teamsEnabled = useTeamsEnabled()
  const mattersApi = useMattersApi()
  const mattersEnabled = useMattersEnabled()
  const contactsApi = useContactsApi()
  const { enabled: contactsEnabled } = useContactsEnabled()
  const libraryApi = useLibraryApi()
  const openMatter = useMatterNavigation((state) => state.open)
  const openContact = useContactNavigation((state) => state.open)
  const setActiveMailbox = useMailbox((s) => s.setActive)
  const setActiveEmail = useActiveEmail((s) => s.setActive)
  const setView = useEmailFilter((s) => s.setView)
  const pushHistory = useSearchHistory((s) => s.pushHistory)
  const history = useSearchHistory((s) => s.history)
  const savedSearches = useSearchHistory((s) => s.saved)
  const removeHistory = useSearchHistory((s) => s.removeHistory)
  const addSaved = useSearchHistory((s) => s.addSaved)
  const removeSaved = useSearchHistory((s) => s.removeSaved)
  const recents = useRecentOpens()
  // /search 左列跟随邮件域的折叠记忆（Sidebar 在 /search 上回落 mail 域）。
  const recallHidden = useDomainCollapsed('mail')
  const chipTextClass = useCjkMonoSwap('font-mono text-micro', 'text-meta')

  const query = useSearchTabPage((s) => s.query)
  const activeTab = useSearchTabPage((s) => s.activeTab)
  const tabOrder = useSearchTabPage((s) => s.tabOrder)
  const aiSearching = useSearchTabPage((s) => s.aiSearching)
  const aiHits = useSearchTabPage((s) => s.aiHits)
  const aiError = useSearchTabPage((s) => s.aiError)
  const setQuery = useSearchTabPage((s) => s.setQuery)
  const setActiveTab = useSearchTabPage((s) => s.setActiveTab)
  const dismissAiError = useSearchTabPage((s) => s.dismissAiError)

  const visibleTabs = useMemo(
    () =>
      tabOrder.filter((id) => {
        if (id === 'teams') return teamsEnabled
        if (id === 'library') return !IS_WEB
        if (id === 'matters') return mattersEnabled
        if (id === 'contacts') return contactsEnabled
        return true
      }),
    [tabOrder, teamsEnabled, mattersEnabled, contactsEnabled]
  )

  const urlTabParam = readTabParamFromLocation(router)
  const lastAppliedUrlTabRef = useRef<SearchCategoryId | null>(null)
  useEffect(() => {
    if (urlTabParam === null) {
      lastAppliedUrlTabRef.current = null
      return
    }
    if (urlTabParam === lastAppliedUrlTabRef.current) return
    if (!visibleTabs.includes(urlTabParam)) return
    lastAppliedUrlTabRef.current = urlTabParam
    setActiveTab(urlTabParam)
  }, [urlTabParam, visibleTabs, setActiveTab])

  const effectiveActiveTab: SearchCategoryId = visibleTabs.includes(activeTab)
    ? activeTab
    : (visibleTabs[0] ?? 'email')

  // 用户用方向键或鼠标选中的行；null = 没选过。换了查询或切换 Tab 就重新算。
  const [picked, setPicked] = useState<number | null>(null)
  const [prevQuery, setPrevQuery] = useState(query)
  if (prevQuery !== query) {
    setPrevQuery(query)
    setPicked(null)
  }
  const [prevActiveTab, setPrevActiveTab] = useState(effectiveActiveTab)
  if (prevActiveTab !== effectiveActiveTab) {
    setPrevActiveTab(effectiveActiveTab)
    setPicked(null)
  }

  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    inputRef.current?.focus()
  }, [])
  const focusInput = useCallback((): void => {
    inputRef.current?.focus()
  }, [])

  const debouncedRaw = useDebouncedValue(query, DEBOUNCE_MS)
  const liveQuery = query.trim()
  // 清空输入立刻回到空态，不等防抖。
  const normalised = liveQuery === '' ? '' : debouncedRaw.trim()
  const isSaved = savedSearches.some((saved) => saved.query === liveQuery)
  const queryTerms = useMemo(() => extractTerms(debouncedRaw), [debouncedRaw])
  const hasQuery = normalised.length > 0

  const activeMailbox = useMailbox((s) => s.active)

  // agentic 搜索（palette F3/G-A7 的同一状态机；状态与在途 controller 在 store）：
  // 切走**不 abort**，run 离场续跑，回来看结果；新输入 / 新 run 才掐旧的。
  const runAiSearch = useCallback(async (): Promise<void> => {
    const store = useSearchTabPage.getState()
    const nl = store.query.trim()
    if (nl.length === 0) return
    const ac = store.beginAiRun()
    if (ac === null) return
    try {
      const res = await runGatewaySearchAgent(mailApi, {
        query: nl,
        mailbox: activeMailbox || undefined,
        signal: ac.signal,
        onPhase: (p, detail) => {
          if (!ac.signal.aborted) useSearchTabPage.getState().setAiPhase(p, detail)
        }
      })
      if (ac.signal.aborted) return
      if (res.ok) {
        useSearchTabPage.getState().resolveAiRun(res.hits, res.summary)
        return
      }
      if (res.fallbackDsl) {
        useSearchTabPage.getState().setQuery(res.fallbackDsl)
        toastSuccess(t('palette.ai.fellBack'))
        return
      }
      const code = res.error?.code ?? ''
      if (code === 'E_ABORTED') return
      useSearchTabPage.getState().failAiRun(describeAiSearchError(code, t).text)
    } catch (err) {
      if (ac.signal.aborted) return
      useSearchTabPage
        .getState()
        .failAiRun(describeAiSearchError(aiSearchErrorCode(err), t).text)
    } finally {
      if (!ac.signal.aborted) useSearchTabPage.getState().endAiRun()
    }
  }, [mailApi, activeMailbox, t])

  // ── 五路并行检索（所有启用分类一起请求，Tab 计数与 Spinner 实时同步）─────────

  const searchQ = useProgressiveEmailSearch({
    mailApi,
    query: normalised,
    limit: MAX_EMAIL_HITS,
    enabled: hasQuery
  })
  const hits: SearchHit[] = useMemo(() => searchQ.data?.items ?? [], [searchQ.data?.items])
  const isSearching = (searchQ.isFetching || searchQ.isEnhancing) && hasQuery

  // settled 成功搜索推一次进历史 —— 左列「最近搜索」由页内搜索与 ⌘K 共同喂。
  useEffect(() => {
    if (normalised.length === 0) return
    if (!searchQ.isSuccess || searchQ.isPlaceholderData) return
    pushHistory(normalised)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalised, searchQ.isSuccess, searchQ.isPlaceholderData])

  const teamsQ = useQuery({
    queryKey: qk.teams.search(normalised, null, false),
    queryFn: () => getTeamsApi().search({ q: normalised, limit: MAX_TEAMS_HITS }),
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    enabled: teamsEnabled && hasQuery
  })
  const teamsHits: TeamsSearchHitDto[] = useMemo(
    () => (teamsEnabled ? (teamsQ.data?.items ?? []) : []),
    [teamsEnabled, teamsQ.data?.items]
  )
  const teamsWarnings: string[] =
    !teamsEnabled || teamsQ.isPlaceholderData ? [] : (teamsQ.data?.warnings ?? [])
  const teamsHasMore = teamsEnabled && Boolean(teamsQ.data?.has_more)

  const mattersQ = useQuery({
    queryKey: qk.matters.paletteSearch(normalised),
    queryFn: () => mattersApi.list({ q: normalised, limit: 8 }),
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    enabled: mattersEnabled && hasQuery
  })
  const matterHits: Matter[] = useMemo(() => mattersQ.data?.items ?? [], [mattersQ.data?.items])
  const visibleMatterHits = useMemo(
    () => (mattersEnabled ? matterHits : []),
    [mattersEnabled, matterHits]
  )

  const contactsQ = useQuery({
    queryKey: qk.contacts.paletteSearch(normalised),
    queryFn: () =>
      contactsApi.list({ view: 'all', q: normalised, sort: 'density', limit: CONTACT_FETCH_LIMIT }),
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    enabled: contactsEnabled && hasQuery
  })
  const contactHits: ContactRowDto[] = useMemo(
    () =>
      (contactsQ.data?.items ?? [])
        .filter((row) => row.hidden_at === null)
        .slice(0, MAX_CONTACT_HITS),
    [contactsQ.data?.items]
  )
  const visibleContactHits = useMemo(
    () => (contactsEnabled ? contactHits : []),
    [contactsEnabled, contactHits]
  )
  const topContactsQ = useQuery({
    queryKey: [...qk.contacts.list('known', '', 'density'), EXAMPLE_CONTACT_LIMIT],
    queryFn: () => contactsApi.list({ view: 'known', sort: 'density', limit: EXAMPLE_CONTACT_LIMIT }),
    staleTime: 5 * 60_000,
    enabled: contactsEnabled
  })
  const exampleSender = contactsEnabled
    ? topContactsQ.data?.items.find(
        (row) => !row.is_self && row.hidden_at === null && row.primary_email
      )?.primary_email
    : undefined
  const contactOverflow = Math.max(0, (contactsQ.data?.total ?? 0) - visibleContactHits.length)

  const libraryQ = useProgressiveLibrarySearch({
    api: libraryApi,
    query: normalised,
    limit: LIBRARY_MAX_HITS,
    enabled: !IS_WEB && hasQuery,
    staleTime: 30_000,
    queryKeyPrefix: ['library', 'palette-search']
  })
  const libraryHits = useMemo(
    () => libraryAddressableHits(libraryQ.data?.hits ?? []),
    [libraryQ.data?.hits]
  )
  const libraryWarnings: string[] =
    libraryQ.isPlaceholderData || IS_WEB ? [] : (libraryQ.data?.warnings ?? [])

  // AI 命中已显示的邮件不在 EMAIL 组重复（palette G-A7 ⑤ 同规则）。
  const dedupedHits: SearchHit[] = useMemo(() => {
    if (aiHits.length === 0) return hits
    const aiIds = new Set(aiHits.map((h) => h.internal_id))
    return hits.filter((h) => !aiIds.has(h.internal_id))
  }, [hits, aiHits])

  // ── 激活 ─────────────────────────────────────────────────────────────────────

  const activateHit = useCallback(
    (hit: SearchHit): void => {
      const targetView = viewForMailbox(hit.mailbox)
      setView(targetView)
      if (hit.mailbox) setActiveMailbox(hit.mailbox)
      setActiveEmail(hit.internal_id, { navTarget: true })
      void navigate({ to: '/', search: { view: targetView } })
    },
    [setView, setActiveMailbox, setActiveEmail, navigate]
  )

  const activateTeamsHit = useCallback(
    (hit: TeamsSearchHitDto): void => {
      const safeTitle =
        cleanTeamsHumanLabel(hit.conversationDisplayName) || t('palette.teams.unknownConversation')
      useTeamsWorkspace.getState().selectConversation(hit.conversationId, {
        title: safeTitle,
        focusMessageId: hit.messageId
      })
      void navigate({ to: '/teams' })
    },
    [navigate, t]
  )

  const activateMatter = useCallback(
    (matter: Matter): void => {
      openMatter(matter.public_id)
      void navigate({ to: '/matters' })
    },
    [navigate, openMatter]
  )

  const activateContact = useCallback(
    (contact: ContactRowDto): void => {
      openContact(contact.id)
      void navigate({ to: '/contacts' })
    },
    [navigate, openContact]
  )

  const activateLibraryFile = useCallback(
    (fileId: number): void => {
      navigateToLibraryFile(router, fileId)
    },
    [router]
  )

  // ── 键盘：↑↓ 严格走当前激活 Tab 的命中列表 ──────────────────────────────────

  const { refetch: refetchEmail } = searchQ
  const { refetch: refetchTeams } = teamsQ
  const { refetch: refetchMatters } = mattersQ
  const { refetch: refetchContacts } = contactsQ
  const { refetch: refetchLibrary } = libraryQ
  const retry = useCallback(
    (provider: PaletteProvider): void => {
      const refetch = {
        email: refetchEmail,
        teams: refetchTeams,
        matter: refetchMatters,
        contact: refetchContacts,
        library: refetchLibrary
      }[provider]
      void refetch()
    },
    [refetchEmail, refetchTeams, refetchMatters, refetchContacts, refetchLibrary]
  )

  const emailFailed = hasQuery && searchQ.isError
  const teamsFailed = hasQuery && teamsEnabled && teamsQ.isError && teamsQ.data === undefined
  const mattersFailed =
    hasQuery && mattersEnabled && mattersQ.isError && mattersQ.data === undefined
  const contactsFailed =
    hasQuery && contactsEnabled && contactsQ.isError && contactsQ.data === undefined
  const libraryFailed = hasQuery && !IS_WEB && libraryQ.isError && libraryQ.data === undefined
  const failed = useMemo(
    () => ({
      email: emailFailed,
      teams: teamsFailed,
      matter: mattersFailed,
      contact: contactsFailed,
      library: libraryFailed
    }),
    [emailFailed, teamsFailed, mattersFailed, contactsFailed, libraryFailed]
  )

  const behind = liveQuery !== normalised
  const stale = useMemo(
    () => ({
      email: behind || searchQ.isPlaceholderData,
      teams: behind || teamsQ.isPlaceholderData,
      matter: behind || mattersQ.isPlaceholderData,
      contact: behind || contactsQ.isPlaceholderData,
      library: behind || libraryQ.isPlaceholderData
    }),
    [
      behind,
      searchQ.isPlaceholderData,
      teamsQ.isPlaceholderData,
      mattersQ.isPlaceholderData,
      contactsQ.isPlaceholderData,
      libraryQ.isPlaceholderData
    ]
  )

  const activeQueryObj = {
    email: searchQ,
    teams: teamsQ,
    library: libraryQ,
    matters: mattersQ,
    contacts: contactsQ
  }[effectiveActiveTab]
  const isSettling =
    liveQuery !== '' &&
    (behind ||
      (activeQueryObj.isFetching &&
        (activeQueryObj.data === undefined || activeQueryObj.isPlaceholderData)))

  const recentRows = useMemo(() => [...recents.closed, ...recents.open], [recents])
  const openRecent = useCallback((entry: RecentEntry): void => {
    openObjectTab(entry.kind, entry.targetId, entry.title)
  }, [])

  const flat: FlatEntry[] = useMemo(() => {
    const out: FlatEntry[] = []
    if (!hasQuery) {
      for (const entry of recentRows) out.push({ run: () => openRecent(entry) })
      if (recallHidden) return out
      for (const q of history) {
        out.push({ run: () => setQuery(q), remove: () => removeHistory(q) })
      }
      for (const saved of savedSearches) {
        out.push({ run: () => setQuery(saved.query), remove: () => removeSaved(saved.id) })
      }
      return out
    }
    if (effectiveActiveTab === 'email') {
      for (const h of aiHits) out.push({ run: () => activateHit(h) })
      if (failed.email) out.push({ retry: true, run: () => retry('email') })
      for (const h of dedupedHits) out.push({ stale: stale.email, run: () => activateHit(h) })
      return out
    }
    if (effectiveActiveTab === 'teams') {
      if (failed.teams) out.push({ retry: true, run: () => retry('teams') })
      for (const hit of teamsHits) {
        out.push({ stale: stale.teams, run: () => activateTeamsHit(hit) })
      }
      return out
    }
    if (effectiveActiveTab === 'library') {
      if (failed.library) out.push({ retry: true, run: () => retry('library') })
      for (const file of libraryHits) {
        out.push({ stale: stale.library, run: () => activateLibraryFile(file.id) })
      }
      return out
    }
    if (effectiveActiveTab === 'matters') {
      if (failed.matter) out.push({ retry: true, run: () => retry('matter') })
      for (const matter of visibleMatterHits) {
        out.push({ stale: stale.matter, run: () => activateMatter(matter) })
      }
      return out
    }
    if (failed.contact) out.push({ retry: true, run: () => retry('contact') })
    for (const contact of visibleContactHits) {
      out.push({ stale: stale.contact, run: () => activateContact(contact) })
    }
    return out
  }, [
    hasQuery,
    effectiveActiveTab,
    recentRows,
    recallHidden,
    history,
    savedSearches,
    openRecent,
    setQuery,
    removeHistory,
    removeSaved,
    failed,
    stale,
    retry,
    aiHits,
    dedupedHits,
    teamsHits,
    libraryHits,
    visibleMatterHits,
    visibleContactHits,
    activateHit,
    activateTeamsHit,
    activateLibraryFile,
    activateMatter,
    activateContact
  ])

  const firstResult = hasQuery
    ? Math.max(
        flat.findIndex((entry) => !entry.retry),
        Math.min(0, flat.length - 1)
      )
    : -1
  const highlight = picked === null ? firstResult : Math.min(picked, flat.length - 1)

  const setHighlightFromRow = useCallback((flatIdx: number): void => {
    setPicked(flatIdx - FLAT_BASE)
  }, [])

  const pendingEnterRef = useRef<string | null>(null)
  const highlighted: FlatEntry | undefined = flat[highlight]
  const awaitingResults =
    isSettling &&
    picked === null &&
    (!highlighted || highlighted.stale === true || highlighted.retry === true)

  useEffect(() => {
    if (pendingEnterRef.current === null) return
    if (pendingEnterRef.current !== query || picked !== null) {
      pendingEnterRef.current = null
      return
    }
    if (awaitingResults) return
    pendingEnterRef.current = null
    if (highlighted && !highlighted.retry) highlighted.run()
  }, [query, picked, awaitingResults, highlighted])

  const onInputKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>): void => {
      if (e.nativeEvent.isComposing) return
      pendingEnterRef.current = null
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        if (flat.length > 0) setPicked((highlight + 1) % flat.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        if (flat.length > 0) setPicked(highlight <= 0 ? flat.length - 1 : highlight - 1)
        return
      }
      const mod = usesCommandKey() ? e.metaKey : e.ctrlKey
      const remove = highlighted?.remove
      if (e.key === 'Backspace' && mod && query === '' && remove) {
        e.preventDefault()
        remove()
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        if (mod && !IS_WEB && query.trim().length > 0) {
          void runAiSearch()
          return
        }
        if (awaitingResults) {
          pendingEnterRef.current = query
          return
        }
        highlighted?.run()
      }
    },
    [flat, highlight, highlighted, awaitingResults, query, runAiSearch]
  )

  const onInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>): void => {
      setQuery(e.target.value)
    },
    [setQuery]
  )

  const applyToken = useCallback(
    (token: string): void => {
      setQuery(toggleDslToken(useSearchTabPage.getState().query, token))
      inputRef.current?.focus()
    },
    [setQuery]
  )

  const saveSearch = useCallback((): void => {
    addSaved(liveQuery, liveQuery)
    toastSuccess(t('palette.saved.savedToast'))
    inputRef.current?.focus()
  }, [addSaved, liveQuery, t])

  const insertFromPrefix = useCallback((): void => {
    const current = useSearchTabPage.getState().query
    const next = hasDslToken(current, FROM_PREFIX)
      ? current
      : toggleDslToken(current, FROM_PREFIX)
    setQuery(next)
    const caret = next.lastIndexOf(FROM_PREFIX) + FROM_PREFIX.length
    requestAnimationFrame(() => {
      const el = inputRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(caret, caret)
    })
  }, [setQuery])

  const onAiChip = useCallback((): void => {
    if (query.trim().length === 0) {
      inputRef.current?.focus()
      return
    }
    void runAiSearch()
  }, [query, runAiSearch])

  const fromToken = exampleSender ? `${FROM_PREFIX}${exampleSender}` : null
  const hintChips: ReadonlyArray<{ label: string; token?: string; ai?: boolean }> = [
    { label: fromToken ?? FROM_PREFIX, token: fromToken ?? undefined },
    { label: 'has:attachment', token: 'has:attachment' },
    ...(IS_WEB ? [] : [{ label: t('searchTab.hintAi'), ai: true }])
  ]

  const tabCounts: Record<SearchCategoryId, number> = {
    email: aiHits.length + dedupedHits.length,
    teams: teamsHits.length,
    library: libraryHits.length,
    matters: visibleMatterHits.length,
    contacts: visibleContactHits.length
  }

  const tabLoading: Record<SearchCategoryId, boolean> = {
    email: isSearching || aiSearching,
    teams: teamsEnabled && teamsQ.isFetching && hasQuery,
    library: !IS_WEB && (libraryQ.isFetching || libraryQ.isEnhancing) && hasQuery,
    matters: mattersEnabled && mattersQ.isFetching && hasQuery,
    contacts: contactsEnabled && contactsQ.isFetching && hasQuery
  }

  return (
    <PageFrame labelKey="tabs.searchTitle" mainClassName="flex-1 flex overflow-hidden min-w-0">
      <SearchRecallColumn
        onRunQuery={(q) => {
          setQuery(q)
          focusInput()
        }}
        highlight={
          hasQuery || highlight < recentRows.length ? -1 : highlight - recentRows.length
        }
        onRemoved={focusInput}
        hidden={recallHidden}
      />

      <section className="min-w-0 flex-1 overflow-y-auto scrollbar-thin">
        <div
          className={cn(
            'mx-auto flex w-[560px] max-w-[calc(100%-48px)] flex-col pb-16',
            hasQuery ? 'mt-7' : 'mt-[110px]'
          )}
        >
          <div className="mb-6 flex items-center justify-center gap-2.5 text-aux text-ink-fg-2">
            <SearchGlyph size={16} strokeWidth={1.7} aria-hidden />
            <span>
              {t(desktopMacEnabled() ? 'searchTab.slogan' : 'searchTab.sloganNoLibrary')}
            </span>
          </div>

          <div className="flex h-12 items-center gap-3 rounded-xl border border-ink-fg/[0.16] bg-ink-fg/[0.05] px-4 focus-within:border-ink-fg/25">
            <SearchGlyph
              size={17}
              strokeWidth={1.8}
              className="shrink-0 text-ink-fg-2"
              aria-hidden
            />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={onInputChange}
              onKeyDown={onInputKeyDown}
              onBlur={() => {
                pendingEnterRef.current = null
              }}
              placeholder={t('searchTab.placeholder')}
              autoComplete="off"
              spellCheck={false}
              aria-label={t('tabs.searchTitle')}
              className="min-w-0 flex-1 bg-transparent text-[15px] text-ink-fg outline-none placeholder:text-ink-fg-2"
            />
            {liveQuery !== '' &&
              (isSaved ? (
                <span className="shrink-0 text-aux text-ink-fg-2">{t('palette.saved.saved')}</span>
              ) : (
                <button
                  type="button"
                  onClick={saveSearch}
                  className="flex shrink-0 items-center gap-1 text-aux text-ink-fg-2 transition hover:text-ink-fg"
                >
                  <BookmarkPlus size={13} strokeWidth={2} className="shrink-0" aria-hidden />
                  {t('palette.saved.save')}
                </button>
              ))}
            <Kbd
              shortcut="commandPalette"
              className="flex h-[22px] shrink-0 items-center rounded-[5px] border border-ink-border px-1.5 font-mono text-micro text-ink-fg-2"
            />
          </div>

          <div className="mt-3 flex justify-center gap-2">
            {hintChips.map((chip) => (
              <button
                key={chip.label}
                type="button"
                onClick={() =>
                  chip.ai ? onAiChip() : chip.token ? applyToken(chip.token) : insertFromPrefix()
                }
                className={cn(
                  'flex h-6 max-w-[240px] items-center rounded-md border border-ink-border-soft bg-ink-fg/[0.05] px-2.5 text-ink-fg-2 transition hover:text-ink-fg',
                  chip.ai ? chipTextClass : 'font-mono text-micro'
                )}
              >
                <span className="truncate">{chip.label}</span>
              </button>
            ))}
          </div>

          <SearchCategoryTabs
            counts={tabCounts}
            hasMore={{ teams: teamsHasMore }}
            loading={tabLoading}
            showCounts={hasQuery}
            onSelectTab={(id) => {
              setActiveTab(id)
              setPicked(null)
              focusInput()
            }}
          />

          {aiError && (
            <div className="mt-3 flex items-start gap-1.5 text-micro text-ink-fg-2">
              <AlertTriangle size={12} strokeWidth={2} className="mt-px shrink-0 text-warn" />
              <span className="min-w-0 flex-1 leading-snug">{aiError}</span>
              <HoverTip asChild text={t('palette.ai.dismiss')}>
                <button
                  type="button"
                  onClick={dismissAiError}
                  aria-label={t('palette.ai.dismiss')}
                  className="shrink-0 rounded p-0.5 text-ink-fg-2 transition hover:bg-ink-fg/[0.08] hover:text-ink-fg"
                >
                  <X size={12} strokeWidth={2} />
                </button>
              </HoverTip>
            </div>
          )}

          {!hasQuery && (
            <SearchRecentOpens recents={recents} highlight={highlight} onOpen={openRecent} />
          )}

          {hasQuery && (
            <SearchResultGroups
              activeTab={effectiveActiveTab}
              queryTerms={queryTerms}
              highlight={highlight}
              onRowHighlight={setHighlightFromRow}
              matterHits={visibleMatterHits}
              mattersBusy={mattersQ.isFetching && hasQuery}
              contactHits={visibleContactHits}
              contactsBusy={contactsQ.isFetching && hasQuery}
              contactOverflow={contactOverflow}
              libraryHits={libraryHits}
              libraryBusy={(libraryQ.isFetching || libraryQ.isEnhancing) && hasQuery}
              libraryWarnings={libraryWarnings}
              teamsHits={teamsHits}
              teamsBusy={teamsEnabled && teamsQ.isFetching && hasQuery}
              teamsWarnings={teamsWarnings}
              aiHits={aiHits}
              dedupedHits={dedupedHits}
              emailBusy={isSearching}
              failed={failed}
              onRetry={(provider) => {
                retry(provider)
                focusInput()
              }}
              onActivateHit={activateHit}
              onActivateTeamsHit={activateTeamsHit}
              onActivateMatter={activateMatter}
              onActivateContact={activateContact}
              onActivateLibraryFile={activateLibraryFile}
            />
          )}
        </div>
      </section>
    </PageFrame>
  )
}
