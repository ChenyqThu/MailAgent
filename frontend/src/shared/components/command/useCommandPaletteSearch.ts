import { useCallback, useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { qk } from '@shared/lib/queryKeys'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useDebouncedValue } from '@shared/hooks/useDebouncedValue'
import { extractTerms } from '@shared/lib/highlight_terms'
import type { MailboxSummary, SearchHit } from '@shared/api/types'
import { getTeamsApi, type TeamsSearchHitDto } from '@shared/api/teams'
import type { Matter, MatterResourceLookupResponse } from '@shared/api/types/matter'
import type { ContactRowDto } from '@shared/api/types/contact'
import type { LibrarySearchHit } from '@shared/api/types/library'
import { useMattersApi, useMattersEnabled } from '@shared/components/matters/hooks'
import { useContactsApi, useContactsEnabled } from '@shared/components/contacts/hooks'
import { useLibraryApi } from '@shared/components/library/hooks'
import { useProgressiveLibrarySearch } from '@shared/components/library/useProgressiveLibrarySearch'
import { useTeamsEnabled } from '@shared/components/teams/hooks'
import {
  type ProgressiveEmailSearchResult,
  useProgressiveEmailSearch
} from '@shared/hooks/useProgressiveEmailSearch'
import { useSearchHistory } from '@shared/state/search-history'
import { LIBRARY_MAX_HITS, libraryAddressableHits } from './paletteLibrary'
import {
  buildPaletteMatterLookupKeys,
  paletteScopeVisibility,
  type PaletteScope,
  type PaletteScopeVisibility
} from './paletteMatters'
import {
  CONTACT_FETCH_LIMIT,
  DEBOUNCE_MS,
  IS_WEB,
  MAX_CONTACT_HITS,
  MAX_EMAIL_HITS,
  MAX_TEAMS_PALETTE_HITS,
  type PaletteProvider
} from './commandPaletteTypes'

export interface UseCommandPaletteSearchOptions {
  open: boolean
  query: string
  scope: PaletteScope
  aiHits: SearchHit[]
  onMeasuredLatency: (latencyMs: number) => void
}

export interface UseCommandPaletteSearchResult {
  teamsEnabled: boolean
  mattersEnabled: boolean
  contactsEnabled: boolean
  debouncedRaw: string
  normalised: string
  queryTerms: string[]
  hasQuery: boolean
  scopeVisibility: PaletteScopeVisibility
  mailboxes: MailboxSummary[]
  searchQ: ProgressiveEmailSearchResult
  hits: SearchHit[]
  dedupedHits: SearchHit[]
  emailProviderCount: number
  totalIndexed: number | null
  parseWarnings: string[]
  formatWarning: (code: string) => string
  isSearching: boolean
  visibleMatterHits: Matter[]
  isSearchingMatters: boolean
  visibleContactHits: ContactRowDto[]
  contactOverflow: number
  isSearchingContacts: boolean
  libraryHits: Array<LibrarySearchHit & { id: number }>
  libraryWarnings: string[]
  isSearchingLibrary: boolean
  teamsHits: TeamsSearchHitDto[]
  teamsWarnings: string[]
  isSearchingTeams: boolean
  /** 哪几路搜索失败了、没有结果可显示。 */
  failed: Readonly<Record<PaletteProvider, boolean>>
  /** 哪几路显示的还是上一次查询的结果。 */
  stale: Readonly<Record<PaletteProvider, boolean>>
  /** 当前查询还有结果没到。 */
  isSettling: boolean
  retryProvider: (provider: PaletteProvider) => void
  matterLookupData: MatterResourceLookupResponse | undefined
}

export function useCommandPaletteSearch({
  open,
  query,
  scope,
  aiHits,
  onMeasuredLatency
}: UseCommandPaletteSearchOptions): UseCommandPaletteSearchResult {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const teamsEnabled = useTeamsEnabled()
  const mattersApi = useMattersApi()
  const mattersEnabled = useMattersEnabled()
  const contactsApi = useContactsApi()
  const { enabled: contactsEnabled } = useContactsEnabled()
  const libraryApi = useLibraryApi()
  const pushHistory = useSearchHistory((s) => s.pushHistory)

  const debouncedRaw = useDebouncedValue(query, DEBOUNCE_MS)
  // T3: CJK transform 统一到后端 smart 模式，前端只 trim。
  // 清空输入立刻生效，不等防抖：空查询的那些行（命令、最近搜索）要和输入框同时出现。
  const liveQuery = query.trim()
  const normalised = liveQuery === '' ? '' : debouncedRaw.trim()
  const queryTerms = useMemo(() => extractTerms(debouncedRaw), [debouncedRaw])
  const hasQuery = normalised.length > 0
  // 没有查询词时范围按钮不显示，范围也就不该继续生效。
  const effectiveScope = liveQuery === '' ? 'all' : scope
  const scopeVisibility = useMemo(() => paletteScopeVisibility(effectiveScope), [effectiveScope])

  const mailboxesQ = useQuery({
    queryKey: qk.mailboxes(),
    queryFn: () => mailApi.email.listMailboxes(),
    staleTime: 30_000,
    enabled: open
  })
  const mailboxes: MailboxSummary[] = useMemo(() => mailboxesQ.data ?? [], [mailboxesQ.data])

  const searchQ = useProgressiveEmailSearch({
    mailApi,
    query: normalised,
    limit: MAX_EMAIL_HITS,
    enabled: open,
    allowEmpty: true,
    onMeasuredLatency
  })

  // 各路查询停用后仍保留上一次的数据，没有查询词时不能把它们当成结果。
  const hits: SearchHit[] = useMemo(
    () => (hasQuery ? (searchQ.data?.items ?? []) : []),
    [hasQuery, searchQ.data?.items]
  )
  const totalIndexed = searchQ.data?.total_indexed ?? null
  const parseWarnings: string[] = searchQ.isPlaceholderData
    ? []
    : (searchQ.data?.parse_warnings ?? [])

  const formatWarning = useCallback(
    (code: string): string => {
      const [head, a, b] = code.split(':')
      switch (head) {
        case 'empty_value':
          return t('palette.warn.emptyValue', { field: a ?? '' })
        case 'unknown_value':
          return t('palette.warn.unknownValue', { field: a ?? '', value: b ?? '' })
        case 'invalid_date':
        case 'invalid_relative_date':
          return t('palette.warn.invalidDate', { field: a ?? '', value: b ?? '' })
        case 'unsupported_or':
          return a === 'negated' ? t('palette.warn.negatedOr') : t('palette.warn.crossClassOr')
        case 'unclosed_quote':
          return t('palette.warn.unclosedQuote')
        case 'dangling_or':
          return t('palette.warn.danglingOr')
        case 'empty_text':
          return t('palette.warn.emptyText')
        case 'parse_error':
          return t('palette.warn.parseError')
        default:
          return t('palette.warn.generic')
      }
    },
    [t]
  )
  const isSearching = (searchQ.isFetching || searchQ.isEnhancing) && normalised.length > 0

  const mattersQ = useQuery({
    queryKey: qk.matters.paletteSearch(normalised),
    queryFn: () => mattersApi.list({ q: normalised, limit: 8 }),
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    enabled: open && mattersEnabled && hasQuery
  })
  const matterHits: Matter[] = useMemo(() => mattersQ.data?.items ?? [], [mattersQ.data?.items])
  const visibleMatterHits = useMemo(
    () => (mattersEnabled && hasQuery ? matterHits : []),
    [mattersEnabled, hasQuery, matterHits]
  )
  const isSearchingMatters = mattersQ.isFetching && hasQuery

  const contactsQ = useQuery({
    queryKey: qk.contacts.paletteSearch(normalised),
    queryFn: () =>
      contactsApi.list({
        view: 'all',
        q: normalised,
        sort: 'density',
        limit: CONTACT_FETCH_LIMIT
      }),
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    enabled: open && contactsEnabled && hasQuery
  })
  const contactHits: ContactRowDto[] = useMemo(
    () =>
      (contactsQ.data?.items ?? [])
        .filter((row) => row.hidden_at === null)
        .slice(0, MAX_CONTACT_HITS),
    [contactsQ.data?.items]
  )
  const visibleContactHits = useMemo(
    () => (contactsEnabled && hasQuery ? contactHits : []),
    [contactsEnabled, hasQuery, contactHits]
  )
  const contactOverflow = Math.max(0, (contactsQ.data?.total ?? 0) - visibleContactHits.length)
  const isSearchingContacts = contactsQ.isFetching && hasQuery

  const libraryQ = useProgressiveLibrarySearch({
    api: libraryApi,
    query: normalised,
    limit: LIBRARY_MAX_HITS,
    enabled: open && !IS_WEB && hasQuery,
    staleTime: 30_000,
    queryKeyPrefix: ['library', 'palette-search']
  })
  const libraryHits = useMemo(
    () => (hasQuery ? libraryAddressableHits(libraryQ.data?.hits ?? []) : []),
    [hasQuery, libraryQ.data?.hits]
  )
  const libraryWarnings: string[] =
    libraryQ.isPlaceholderData || IS_WEB ? [] : (libraryQ.data?.warnings ?? [])
  const isSearchingLibrary = (libraryQ.isFetching || libraryQ.isEnhancing) && hasQuery

  const teamsQ = useQuery({
    queryKey: [...qk.teams.search(normalised, null, false), 'palette'] as const,
    queryFn: () => getTeamsApi().search({ q: normalised, limit: MAX_TEAMS_PALETTE_HITS }),
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    enabled: open && teamsEnabled && hasQuery
  })
  const teamsHits: TeamsSearchHitDto[] = useMemo(
    () =>
      teamsEnabled && hasQuery
        ? (teamsQ.data?.items ?? []).slice(0, MAX_TEAMS_PALETTE_HITS)
        : [],
    [teamsEnabled, hasQuery, teamsQ.data?.items]
  )
  const teamsWarnings: string[] =
    !teamsEnabled || teamsQ.isPlaceholderData ? [] : (teamsQ.data?.warnings ?? [])
  const isSearchingTeams = teamsEnabled && teamsQ.isFetching && hasQuery

  const { refetch: refetchEmail } = searchQ
  const { refetch: refetchTeams } = teamsQ
  const { refetch: refetchMatters } = mattersQ
  const { refetch: refetchContacts } = contactsQ
  const { refetch: refetchLibrary } = libraryQ
  const retryProvider = useCallback(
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
  const libraryFailed =
    hasQuery && !IS_WEB && libraryQ.isError && libraryQ.data === undefined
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
  const emailStale = behind || searchQ.isPlaceholderData
  const teamsStale = behind || teamsQ.isPlaceholderData
  const mattersStale = behind || mattersQ.isPlaceholderData
  const contactsStale = behind || contactsQ.isPlaceholderData
  const libraryStale = behind || libraryQ.isPlaceholderData
  const stale = useMemo(
    () => ({
      email: emailStale,
      teams: teamsStale,
      matter: mattersStale,
      contact: contactsStale,
      library: libraryStale
    }),
    [emailStale, teamsStale, mattersStale, contactsStale, libraryStale]
  )
  const isSettling =
    liveQuery !== '' &&
    (behind ||
      [searchQ, teamsQ, mattersQ, contactsQ, libraryQ].some(
        (q) => q.isFetching && (q.data === undefined || q.isPlaceholderData)
      ))

  // G-B3 — record history on a settled successful search.
  useEffect(() => {
    if (!open) return
    if (normalised.length === 0) return
    if (!searchQ.isSuccess || searchQ.isPlaceholderData) return
    pushHistory(normalised)
  }, [open, normalised, searchQ.isSuccess, searchQ.isPlaceholderData, pushHistory])

  // G-A7 ⑤ — AI/FTS 双组去重
  const dedupedHits: SearchHit[] = useMemo(() => {
    if (aiHits.length === 0) return hits
    const aiIds = new Set(aiHits.map((h) => h.internal_id))
    return hits.filter((h) => !aiIds.has(h.internal_id))
  }, [hits, aiHits])

  const emailProviderHits = useMemo(() => [...aiHits, ...dedupedHits], [aiHits, dedupedHits])
  const emailProviderCount = useMemo(
    () => new Set(emailProviderHits.map((hit) => hit.internal_id)).size,
    [emailProviderHits]
  )
  const lookupKeys = useMemo(
    () =>
      buildPaletteMatterLookupKeys(
        scopeVisibility.showEmail ? emailProviderHits : [],
        open && mattersEnabled && hasQuery
      ),
    [emailProviderHits, hasQuery, mattersEnabled, open, scopeVisibility.showEmail]
  )
  const matterLookupQ = useQuery({
    queryKey: qk.matters.resourceLookup('mailagent', lookupKeys),
    queryFn: () => mattersApi.lookupResourceLinks('mailagent', lookupKeys),
    enabled: open && mattersEnabled && hasQuery && lookupKeys.length > 0,
    staleTime: 10_000
  })

  return {
    teamsEnabled,
    mattersEnabled,
    contactsEnabled,
    debouncedRaw,
    normalised,
    queryTerms,
    hasQuery,
    scopeVisibility,
    mailboxes,
    searchQ,
    hits,
    dedupedHits,
    emailProviderCount,
    totalIndexed,
    parseWarnings,
    formatWarning,
    isSearching,
    visibleMatterHits,
    isSearchingMatters,
    visibleContactHits,
    contactOverflow,
    isSearchingContacts,
    libraryHits,
    libraryWarnings,
    isSearchingLibrary,
    teamsHits,
    teamsWarnings,
    isSearchingTeams,
    failed,
    stale,
    isSettling,
    retryProvider,
    matterLookupData: matterLookupQ.data
  }
}
