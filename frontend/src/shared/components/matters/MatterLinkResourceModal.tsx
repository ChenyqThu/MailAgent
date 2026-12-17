// G-14 —— ContextTab 的「关联资料」入口（设计 §2.9 / §2.22 的 660px 三 tab 模态）。
//
// 与批次 2b 的 `MatterLinkPopover` 是**两个 surface**：那个长在邮件侧，回答「这封信属于哪个
// 事项」；这个长在事项侧，回答「这个事项还要挂哪些资料」。方向相反、候选池不同，故不合并。
//
// 三个 tab 的数据来源（全部是真数据，无 mock）：
//   ① 邮件与会话 —— 推荐候选走 `GET /{id}/resource-candidates`（与 Agent 建议同一个候选引擎，
//      但零写入）；搜索走既有 FTS5 邮件搜索 `email.search`（桌面与远程 web 同一条 serve-api）。
//   ② 链接粘贴 —— provider 由域名本地识别（`matterLinkProviders.ts`），连接态取自真实的 MCP
//      connector 行；闸关 / 还没取到 / 这家没有 connector 时说中性话，**不谎报「已连接」**。
//   ③ 附件 —— Q5 裁定只做「本事项已关联邮件的附件」引用，**无本地上传区**；一次批量取
//      （`GET /{id}/resource-attachments`），不按封扇出。
//   ④ 资料库 —— P2-L10（design §9.2 三条入口里的「人」这一条）。走 `GET /library/search`
//      （⌘K 第五 lane / agent `library_search` 同一个服务端内核），纯关键词、无字段语法。
//      落库形状与 ③ 同为 `kind='file'`，靠 `library:` 前缀与附件的 `attachment:` 互斥。

import { useMemo, useState } from 'react'
import { useIsFetching, useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import {
  FolderTree,
  Link2,
  Loader2,
  Mail,
  MessageSquare,
  Paperclip,
  Search,
  Sparkles
} from 'lucide-react'

import { createLibraryApi } from '@shared/api/library'
import {
  getTeamsApi,
  type TeamsConversationSummaryDto,
  type TeamsSearchHitDto
} from '@shared/api/teams'
import type { LibrarySearchHit } from '@shared/api/types/library'
import type {
  Matter,
  MatterMutationResult,
  MatterResourceLinkInput,
  MatterResourceAttachment,
  MatterResourceCandidate,
  MatterResourceListItem
} from '@shared/api/types/matter'
import {
  libraryAddressableHits,
  libraryWarningLabelKey,
  LIBRARY_MAX_HITS,
  parseLibrarySnippet
} from '@shared/components/command/paletteLibrary'
import { displayPath } from '@shared/components/library/fileMeta'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { fetchConnectorToolsEnabled, resolveApiBaseUrl } from '@shared/components/settings/custom-ai/shared'
import { Checkbox } from '@shared/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { useConnectorQuickRows } from '@shared/hooks/useConnectorQuickRows'
import { useDebouncedValue } from '@shared/hooks/useDebouncedValue'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useTeamsEnabled } from '@shared/components/teams/hooks'
import {
  cleanTeamsHumanLabel,
  formatTeamsTimestamp,
  redactTeamsSensitiveUrls
} from '@shared/components/teams/teamsMessageHelpers'
import { cn } from '@shared/lib/cn'
import { enumLabel } from '@shared/lib/enumLabel'
import { formatMatterDate } from '@shared/lib/matterDerive'
import { qk } from '@shared/lib/queryKeys'
import { toastSuccess } from '@shared/state/toast'

import { useMattersApi } from './hooks'
import {
  detectMatterLinkProvider,
  deriveMatterLinkTitle,
  isMatterLinkUrlish,
  matterLinkConnectionState,
  normalizeMatterLinkUrl
} from './matterLinkProviders'
import { libraryResourceKey } from './matterResource'
import { isMatterStaleError, useMatterMutation } from './matterMutation'
import { toastMatterFailure } from './matterWriteErrorText'
import { useMatterUndoToast } from './useMatterUndoToast'

export type MatterLinkResourceTab = 'mail' | 'link' | 'file' | 'library' | 'teams'

const NO_FAILED: ReadonlySet<string> = new Set()

/** 五个 tab 里勾中的资料共用一套键，用来记哪几份没关联上。 */
const pickKey = (tab: MatterLinkResourceTab, id: string | number): string => `${tab}:${id}`

const MAIL_SEARCH_LIMIT = 25
const RECENT_MAIL_LIMIT = 20
const CANDIDATE_LIMIT = 10
// ⌘K palette 用的也是 250ms（`CommandPalette.tsx::DEBOUNCE_MS`）。
const MAIL_SEARCH_DEBOUNCE_MS = 250

interface MatterLinkResourceModalProps {
  matter: Matter
  /** 已关联资料 —— 用来把候选/搜索里已经挂过的那些剔掉（外部键去重，不靠标题）。 */
  resources: readonly MatterResourceListItem[]
  open: boolean
  /** 打开时预选哪个 tab（G-17 ③「+ 关联」按分组直达）。 */
  initialTab?: MatterLinkResourceTab
  onOpenChange(open: boolean): void
  onChanged(): void
}

interface MailRow {
  internalId: number
  subject: string
  sender: string | null
  date: string | null
  /** 推荐候选才有：为什么它跟这个事项相关（服务端产出的可读理由）。 */
  reason?: string
  confidence?: number
}

interface LinkCard {
  url: string
  title: string
}

/** 勾中的库文件。存**行**而不是 id：换一次查询后结果集就没这一行了，只留 id 的话提交时
 *  取不到 `title`（附件 tab 那条 `if (!row) continue` 会静默丢掉换查询前勾的选择）。 */
interface LibraryPickRow {
  fileId: number
  filename: string
  path: string
}

interface TeamsPickRow {
  externalKey: string
  kind: 'thread' | 'doc'
  title: string
  canonicalUrl: string | null
}

interface TeamsConvCandidateRow {
  conversation: TeamsConversationSummaryDto
  externalKey: string
  reason?: string
}

interface TeamsMsgHitPickRow {
  hit: TeamsSearchHitDto
  externalKey: string
}

export function MatterLinkResourceModal({
  matter,
  resources,
  open,
  initialTab = 'mail',
  onOpenChange,
  onChanged
}: MatterLinkResourceModalProps): React.ReactElement {
  const { t } = useTranslation()
  const api = useMattersApi()
  const mailApi = useMailApi()
  const teamsEnabled = useTeamsEnabled()
  const pushUndoToast = useMatterUndoToast()

  const [tab, setTab] = useState<MatterLinkResourceTab>(initialTab)
  const [search, setSearch] = useState('')
  const [librarySearch, setLibrarySearch] = useState('')
  const [teamsSearch, setTeamsSearch] = useState('')
  const [mailPicked, setMailPicked] = useState<number[]>([])
  const [attachmentPicked, setAttachmentPicked] = useState<string[]>([])
  const [libraryPicked, setLibraryPicked] = useState<LibraryPickRow[]>([])
  const [teamsPicked, setTeamsPicked] = useState<TeamsPickRow[]>([])
  const [rawLinks, setRawLinks] = useState('')
  const [linkOff, setLinkOff] = useState<string[]>([])
  const [subscribeThread, setSubscribeThread] = useState(true)
  const [pinned, setPinned] = useState(false)
  /** 上次提交没关联上的资料（`pickKey`）。 */
  const [failed, setFailed] = useState<ReadonlySet<string>>(NO_FAILED)

  // 每次打开都回到干净状态（tab 跟随调用方的预选）。
  const [prevModalSync, setPrevModalSync] = useState({ open, initialTab })
  if (prevModalSync.open !== open || prevModalSync.initialTab !== initialTab) {
    setPrevModalSync({ open, initialTab })
    if (open) {
      setTab(initialTab === 'teams' && !teamsEnabled ? 'mail' : initialTab)
      setSearch('')
      setLibrarySearch('')
      setTeamsSearch('')
      setMailPicked([])
      setAttachmentPicked([])
      setLibraryPicked([])
      setTeamsPicked([])
      setRawLinks('')
      setLinkOff([])
      setSubscribeThread(true)
      setPinned(false)
      setFailed(NO_FAILED)
    }
  }

  const linkedKeys = useMemo(
    () => new Set(resources.map((item) => item.resource.external_key)),
    [resources]
  )

  // ── tab ① 数据 ───────────────────────────────────────────────────────────
  const candidates = useQuery({
    queryKey: qk.matters.resourceCandidates(matter.public_id),
    queryFn: () => api.listResourceCandidates(matter.public_id, { limit: CANDIDATE_LIMIT }),
    enabled: open,
    staleTime: 30_000
  })

  // LOW-2 —— 与 ⌘K palette 同款 250ms 防抖：不防抖时每敲一个键就是一次 FTS5 全库查询。
  const normalisedSearch = useDebouncedValue(search.trim(), MAIL_SEARCH_DEBOUNCE_MS)
  // 两条路的返回形状不同（`search` 给 SearchHit、`list` 给 EmailMeta），在 queryFn 里就收敛成
  // 这个交集 —— 弹窗只需要这四个字段，把差异挡在数据层比在渲染层各判一次干净。
  const mailSearch = useQuery<MailRow[]>({
    queryKey: qk.matters.resourcePickerMail(normalisedSearch),
    queryFn: async () => {
      if (normalisedSearch) {
        const result = await mailApi.email.search({
          query: normalisedSearch,
          limit: MAIL_SEARCH_LIMIT
        })
        return result.items.map((hit) => ({
          internalId: hit.internal_id,
          subject: hit.subject ?? '',
          sender: hit.sender ?? null,
          date: hit.date_received ?? null
        }))
      }
      // 空 query 走「最近的邮件」。`list` 本来就是 date DESC（`orderBy` 只有 listEnriched
      // 消费），所以不传排序参数 —— 传了也不生效，写上去只会误导下一个读代码的人。
      const items = await mailApi.email.list({ limit: RECENT_MAIL_LIMIT })
      return items.map((item) => ({
        internalId: item.internal_id,
        subject: item.subject ?? '',
        sender: item.sender_name || item.sender || null,
        date: item.date_received ?? null
      }))
    },
    enabled: open && tab === 'mail',
    staleTime: 15_000
  })

  const candidateRows: MailRow[] = useMemo(() => {
    const items = candidates.data?.items ?? []
    return items
      .filter((item: MatterResourceCandidate) => !linkedKeys.has(item.external_key))
      .map((item) => ({
        internalId: item.metadata.internal_id,
        subject: item.title ?? '',
        sender: null,
        date: item.metadata.date_received ?? null,
        reason: item.reason,
        confidence: item.confidence
      }))
      .filter((row) => matchesQuery(row, normalisedSearch))
  }, [candidates.data, linkedKeys, normalisedSearch])

  const searchRows: MailRow[] = useMemo(() => {
    const seen = new Set(candidateRows.map((row) => row.internalId))
    return (mailSearch.data ?? []).filter(
      (row) => !seen.has(row.internalId) && !linkedKeys.has(`email:${row.internalId}`)
    )
  }, [mailSearch.data, candidateRows, linkedKeys])

  // ── tab ② 数据（provider 识别 + 真实连接态） ──────────────────────────────
  const linkCards: LinkCard[] = useMemo(() => {
    const seen = new Set<string>()
    const cards: LinkCard[] = []
    for (const line of rawLinks.split(/[\s\n]+/)) {
      const value = line.trim()
      if (!value || !isMatterLinkUrlish(value)) continue
      const url = normalizeMatterLinkUrl(value)
      if (seen.has(url)) continue
      seen.add(url)
      cards.push({ url, title: deriveMatterLinkTitle(url) })
    }
    return cards
  }, [rawLinks])
  const activeLinkCards = linkCards.filter((card) => !linkOff.includes(card.url))

  const connectorsNeeded = open && tab === 'link' && linkCards.length > 0
  const connectorFlag = useQuery({
    queryKey: qk.chat.config('connectorToolsEnabled'),
    queryFn: fetchConnectorToolsEnabled,
    // 🔴 只在链接 tab 真的有内容要判时才问 —— 打开弹窗本身不该发多余请求。
    enabled: connectorsNeeded,
    staleTime: 30_000,
    retry: false
  })
  // flag 门在 hook 内部（未知 ⇒ 按 off，一个 `/api/connector/*` 都不发）。
  const connectors = useConnectorQuickRows(connectorsNeeded)
  // 🔴 「还没回来」≠「一家都没连」—— 抄 MatterToolFacePanel 的在途计数判据（同一份 qk 构造，
  // 不手抄字面量）：两条查询都不在途，才允许把 unknown 降级成「未连接」。
  const connectorsPending =
    useIsFetching({ queryKey: qk.chat.config('connectorToolsEnabled') }) +
      useIsFetching({ queryKey: qk.connectors() }) >
    0

  // ── tab ③ 数据 ───────────────────────────────────────────────────────────
  const attachments = useQuery({
    queryKey: qk.matters.resourceAttachments(matter.public_id),
    queryFn: () => api.listResourceAttachments(matter.public_id),
    enabled: open && tab === 'file',
    staleTime: 30_000
  })
  const attachmentRows = (attachments.data ?? []).filter(
    (row) => !row.linked && !linkedKeys.has(row.external_key)
  )

  // ── tab ④ 数据（资料库检索） ──────────────────────────────────────────────
  const libraryApi = useMemo(() => createLibraryApi(resolveApiBaseUrl()), [])
  const normalisedLibraryQuery = useDebouncedValue(librarySearch.trim(), MAIL_SEARCH_DEBOUNCE_MS)
  // 🔴 与 ⌘K 第五 lane / `/search` 页共享 `qk.library.paletteSearch` ⇒ **必须同 limit**
  // （`LIBRARY_MAX_HITS`），否则谁先跑谁的形状就成了另一个人的结果集。
  // 🔴 空 query 不发：服务端 `q` 是 `Query(..., min_length=1)`，空串是 422 不是空结果。
  const library = useQuery({
    queryKey: qk.library.paletteSearch(normalisedLibraryQuery),
    queryFn: () => libraryApi.search(normalisedLibraryQuery, LIBRARY_MAX_HITS),
    enabled: open && tab === 'library' && normalisedLibraryQuery.length > 0,
    staleTime: 15_000
  })
  // 🔴 类型写成 `LibrarySearchHit[]` 会把 `libraryAddressableHits` 的收窄（`id: number`）
  // 又放宽回 `number | null`，`LibraryTab` 那边就得再判一次 null —— 收窄的意义正在于判据只
  // 有一处。故用它的返回类型，不另写标注。
  const libraryRows: Array<LibrarySearchHit & { id: number }> = useMemo(
    () =>
      // 投影行（`mail-attachments` 下的邮件附件）`id` 恒 null，关联键构造不出来 —— 由共享
      // 叶子 `libraryAddressableHits` 统一剔除，勾得上却提交不了的候选一行都不出。
      libraryAddressableHits(library.data?.hits ?? []).filter(
        (hit) => !linkedKeys.has(libraryResourceKey(hit.id))
      ),
    [library.data, linkedKeys]
  )

  // ── tab ⑤ 数据（Teams 会话建议 + 本地 FTS 搜索） ─────────────────────────
  const teamsApi = useMemo(() => getTeamsApi(), [])
  const teamsActive = open && tab === 'teams' && teamsEnabled
  const normalisedTeamsQuery = useDebouncedValue(teamsSearch.trim(), MAIL_SEARCH_DEBOUNCE_MS)

  const stakeholdersQ = useQuery({
    queryKey: qk.matters.stakeholders(matter.public_id),
    queryFn: () => api.listStakeholders(matter.public_id),
    enabled: teamsActive,
    staleTime: 30_000
  })

  const teamsConvsQ = useQuery({
    queryKey: qk.teams.conversations('all', ''),
    queryFn: () => teamsApi.listConversations({ filter: 'all', limit: 100 }),
    enabled: teamsActive,
    staleTime: 15_000
  })

  const stakeholderContactIds = useMemo(
    () =>
      (stakeholdersQ.data ?? [])
        .map((s) => s.contact_id)
        .filter((id): id is number => typeof id === 'number' && id > 0)
        .slice(0, 3),
    [stakeholdersQ.data]
  )

  const stakeholderTeamsActivityQ = useQuery({
    queryKey: ['matters', 'teams-stakeholder-activity', matter.public_id, stakeholderContactIds],
    queryFn: async () => {
      if (typeof teamsApi.getContactActivity !== 'function') return [] as string[]
      const results = await Promise.all(
        stakeholderContactIds.map((cid) =>
          teamsApi
            .getContactActivity(cid)
            .then((res) => res.conversations.map((c) => c.conversationId))
            .catch(() => [] as string[])
        )
      )
      return Array.from(new Set(results.flat()))
    },
    enabled: teamsActive && stakeholderContactIds.length > 0,
    staleTime: 30_000
  })

  const teamsSearchQ = useQuery({
    queryKey: qk.teams.search(normalisedTeamsQuery, null, false),
    queryFn: () =>
      teamsApi.search({ q: normalisedTeamsQuery, limit: 25, includeRemote: false }),
    enabled: teamsActive && normalisedTeamsQuery.length > 0,
    staleTime: 15_000
  })

  const { suggestedTeamsRows, otherTeamsConvRows } = useMemo(() => {
    const titleKeywords = matter.title
      .toLowerCase()
      .split(/[\s,.;:!?/\\()[\]{}"'，。；：！？、（）【】]+/)
      .map((w) => w.trim())
      .filter((w) => w.length >= 2)
    const stakeholderTerms = (stakeholdersQ.data ?? [])
      .flatMap((s) => {
        const email = (s.email_normalized ?? '').trim().toLowerCase()
        const local = email.includes('@') ? email.split('@')[0] : ''
        const name = (s.display_name ?? '').trim().toLowerCase()
        return [email, local, name]
      })
      .filter((term) => term.length >= 2)
    const activityConvSet = new Set(stakeholderTeamsActivityQ.data ?? [])
    const queryLower = normalisedTeamsQuery.toLowerCase()

    const suggested: TeamsConvCandidateRow[] = []
    const others: TeamsConvCandidateRow[] = []

    for (const conv of teamsConvsQ.data?.items ?? []) {
      const externalKey = `conv:${conv.conversationId}`
      if (linkedKeys.has(externalKey)) continue

      const haystack = `${conv.displayName ?? ''} ${conv.topic ?? ''} ${conv.lastMessagePreview ?? ''}`.toLowerCase()
      if (queryLower && !haystack.includes(queryLower)) continue

      const matchedStakeholder =
        activityConvSet.has(conv.conversationId) ||
        stakeholderTerms.some((term) => haystack.includes(term))
      const matchedTitle = titleKeywords.some((kw) => haystack.includes(kw))

      if (matchedStakeholder || matchedTitle) {
        suggested.push({
          conversation: conv,
          externalKey,
          reason: matchedStakeholder
            ? t('matters.linkResource.teamsReasonStakeholder')
            : t('matters.linkResource.teamsReasonTitle')
        })
      } else {
        others.push({ conversation: conv, externalKey })
      }
    }
    return { suggestedTeamsRows: suggested, otherTeamsConvRows: others }
  }, [
    linkedKeys,
    matter.title,
    normalisedTeamsQuery,
    stakeholderTeamsActivityQ.data,
    stakeholdersQ.data,
    t,
    teamsConvsQ.data?.items
  ])

  const teamsMessageRows: TeamsMsgHitPickRow[] = useMemo(() => {
    if (!normalisedTeamsQuery) return []
    return (teamsSearchQ.data?.items ?? [])
      .map((hit) => ({
        hit,
        externalKey: `msg:${hit.conversationId}/${hit.messageId}`
      }))
      .filter((row) => !linkedKeys.has(row.externalKey))
  }, [linkedKeys, normalisedTeamsQuery, teamsSearchQ.data?.items])

  // ── 提交 ─────────────────────────────────────────────────────────────────
  const pickedKeys = [
    ...mailPicked.map((id) => pickKey('mail', id)),
    ...activeLinkCards.map((card) => pickKey('link', card.url)),
    ...attachmentPicked.map((key) => pickKey('file', key)),
    ...libraryPicked.map((row) => pickKey('library', row.fileId)),
    ...teamsPicked.map((row) => pickKey('teams', row.externalKey))
  ]
  // 剩下的全是上次没成功的，提交就是重试。
  const retrying = pickedKeys.length > 0 && pickedKeys.every((key) => failed.has(key))

  const clearPicked = (done: ReadonlySet<string>): void => {
    setMailPicked((current) => current.filter((id) => !done.has(pickKey('mail', id))))
    setAttachmentPicked((current) => current.filter((key) => !done.has(pickKey('file', key))))
    setLibraryPicked((current) =>
      current.filter((row) => !done.has(pickKey('library', row.fileId)))
    )
    setTeamsPicked((current) =>
      current.filter((row) => !done.has(pickKey('teams', row.externalKey)))
    )
    // 链接的选择来自粘贴的文本，成功的要从文本里去掉。
    if (activeLinkCards.some((card) => done.has(pickKey('link', card.url)))) {
      setRawLinks((current) =>
        current
          .split(/\s+/)
          .filter((token) => token && !done.has(pickKey('link', normalizeMatterLinkUrl(token))))
          .join('\n')
      )
    }
  }

  const link = useMatterMutation({
    matterId: matter.public_id,
    mutationFn: async () => {
      const attachmentIndex = new Map(
        (attachments.data ?? []).map((row) => [row.external_key, row])
      )
      const jobs: Array<{ key: string; input: MatterResourceLinkInput; reason: string }> = [
        ...mailPicked.map((internalId) => ({
          key: pickKey('mail', internalId),
          input: {
            source_resource: {
              provider: 'mailagent' as const,
              kind: 'email' as const,
              internal_id: internalId,
              link_scope: subscribeThread ? ('thread' as const) : ('single' as const)
            },
            pinned,
            confirmed: true
          },
          reason: 'user_linked_resource_from_context'
        })),
        ...activeLinkCards.map((card) => ({
          key: pickKey('link', card.url),
          input: {
            // 落库形状固定 web/url —— provider 识别只是显示层，见 matterLinkProviders.ts。
            provider: 'web',
            kind: 'url' as const,
            external_key: card.url,
            canonical_url: card.url,
            title: card.title,
            pinned,
            confirmed: true
          },
          reason: 'user_linked_url_from_context'
        })),
        ...attachmentPicked.flatMap((key) => {
          const row = attachmentIndex.get(key)
          if (!row) return []
          return [
            {
              key: pickKey('file', key),
              input: {
                provider: 'mailagent',
                kind: 'file' as const,
                external_key: row.external_key,
                title: row.filename,
                pinned,
                confirmed: true
              },
              reason: 'user_linked_attachment_from_context'
            }
          ]
        }),
        ...libraryPicked.map((row) => ({
          key: pickKey('library', row.fileId),
          input: {
            // 与附件同为 `kind='file'`，靠 `library:` 前缀区分（`uq_resource_provider_key`
            // 是 `(provider, external_key)` 不含 kind，两个前缀必须互斥）。
            // 🔴 `sum` 与 `metadata.cached_excerpt` 由**服务端**填（frontmatter summary →
            // 抽取文本首 300 字 / 前 2000 字），前端一个字都不发。
            provider: 'mailagent',
            kind: 'file' as const,
            external_key: libraryResourceKey(row.fileId),
            title: row.filename,
            pinned,
            confirmed: true
          },
          reason: 'user_linked_library_file_from_context'
        })),
        ...teamsPicked.map((row) => ({
          key: pickKey('teams', row.externalKey),
          input: {
            provider: 'msteams',
            kind: row.kind,
            external_key: row.externalKey,
            canonical_url: row.canonicalUrl,
            title: row.title,
            pinned,
            confirmed: true
          },
          reason: 'user_linked_teams_from_context'
        }))
      ]
      // 🔴 逐条串行 + 每条用**上一条返回的 version**：`add_resource` 是带 CAS 的写，一批并发
      // 发出去必然自撞乐观锁（0812 那条「Agent 挂十几份就撞锁」是同一个病根）。
      let version = matter.version
      const linkOne = async (job: (typeof jobs)[number]): Promise<MatterMutationResult> => {
        const result = await api.linkResource(matter.public_id, job.input, {
          expectedVersion: version,
          reason: job.reason
        })
        version = result.matter?.version ?? version + 1
        return result
      }
      const linked: Array<{ key: string; result: MatterMutationResult }> = []
      const failures: Array<{ key: string; error: unknown }> = []
      for (const job of jobs) {
        try {
          let result: MatterMutationResult
          try {
            result = await linkOne(job)
          } catch (error) {
            if (!isMatterStaleError(error)) throw error
            version = (await api.get(matter.public_id)).matter.version
            result = await linkOne(job)
          }
          linked.push({ key: job.key, result })
        } catch (error) {
          failures.push({ key: job.key, error })
        }
      }
      return { linked, failures }
    },
    onSuccess: ({ linked, failures }) => {
      onChanged()
      if (failures.length > 0) {
        clearPicked(new Set(linked.map(({ key }) => key)))
        setFailed(new Set(failures.map(({ key }) => key)))
        toastMatterFailure(
          linked.length > 0
            ? t('matters.linkResource.partialFailed', {
                ok: linked.length,
                failed: failures.length
              })
            : t('matters.linkResource.allFailed'),
          failures[0].error,
          t
        )
        return
      }
      // G-33 —— 设计 §2.23：报「关联了几项」+「几条会话被订阅」，订阅是这次操作的**后续影响**，
      // 不说出来用户不知道以后的回复会自动进来。
      const title = t('matters.linkResource.linkedDetail', {
        count: linked.length,
        // LOW-3 —— 勾了「订阅整条会话」**不等于**每封都能订阅：没有 thread_id 的邮件后端会退成
        // 单封关联并回一条 `thread_unavailable` warning，按选中数报就是高报。
        subscribed: linked.filter(
          ({ key, result }) =>
            subscribeThread &&
            key.startsWith('mail:') &&
            !(result.warnings ?? []).includes('thread_unavailable')
        ).length
      })
      // 🔴 撤销只在**恰好一项**时给：后端每次 `add_resource` 只为单条产出 undo descriptor，多选
      // 是 N 次串行写入，拿最后一条的 descriptor 当「撤销」会只撤掉一条却让人以为全撤了。这条
      // 纪律与后端 `len(pending) == 1` 的判据同源。
      if (linked.length === 1) {
        pushUndoToast(title, linked[0].result, matter.public_id)
      } else {
        toastSuccess(title)
      }
      onOpenChange(false)
    }
  })

  // labelKey 显式写出来而不是由 key 拼：第四 tab 的文案属于资料库自己的命名空间
  // （`library.matter.*`，与 ⌘K / 预览面同一份），不在 `matters.linkResource.tabs` 下。
  const tabs: Array<{
    key: MatterLinkResourceTab
    icon: typeof Mail
    count: number
    labelKey: string
  }> = [
    { key: 'mail', icon: Mail, count: mailPicked.length, labelKey: 'matters.linkResource.tabs.mail' },
    {
      key: 'link',
      icon: Link2,
      count: activeLinkCards.length,
      labelKey: 'matters.linkResource.tabs.link'
    },
    {
      key: 'file',
      icon: Paperclip,
      count: attachmentPicked.length,
      labelKey: 'matters.linkResource.tabs.file'
    },
    {
      key: 'library',
      icon: FolderTree,
      count: libraryPicked.length,
      labelKey: 'library.matter.tabLibrary'
    },
    ...(teamsEnabled
      ? [
          {
            key: 'teams' as const,
            icon: MessageSquare,
            count: teamsPicked.length,
            labelKey: 'matters.linkResource.tabs.teams'
          }
        ]
      : [])
  ]

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        dismiss={{
          dirty:
            link.isPending ||
            mailPicked.length > 0 ||
            attachmentPicked.length > 0 ||
            libraryPicked.length > 0 ||
            teamsPicked.length > 0 ||
            rawLinks.trim() !== ''
        }}
        className="max-h-[84vh] w-[660px] max-w-[calc(100vw-2rem)] grid-rows-[auto_auto_1fr_auto]"
      >
        <DialogHeader>
          <DialogTitle>{t('matters.linkResource.title')}</DialogTitle>
          <DialogDescription>{t('matters.linkResource.subtitle')}</DialogDescription>
          {/* V3-25（H3§6.4）—— 摘要按来源分三档，规则说在关联前而不是让人事后猜为什么有的
              资料有摘要、有的没有。DialogDescription 已经是一个 <p>，故另起一行而不是塞进去。 */}
          <p className="text-meta leading-5 text-ink-fg-3">
            {t('matters.linkResource.summaryRule')}
          </p>
        </DialogHeader>

        <div className="flex gap-1">
          {tabs.map((entry) => {
            const active = tab === entry.key
            const TabIcon = entry.icon
            return (
              <button
                key={entry.key}
                type="button"
                aria-pressed={active}
                onClick={() => setTab(entry.key)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-[var(--r-ctl)] border px-3 py-1.5 text-aux',
                  'transition-colors duration-fast ease-standard',
                  active
                    ? 'border-coral/30 bg-coral/10 font-medium text-coral'
                    : 'border-transparent text-ink-fg-2 hover:bg-ink-3'
                )}
              >
                <TabIcon size={13} />
                {t(entry.labelKey)}
                {entry.count > 0 ? (
                  <span className="font-mono text-meta">{entry.count}</span>
                ) : null}
              </button>
            )
          })}
        </div>

        <div className="min-h-0 overflow-y-auto pr-1 scrollbar-thin">
          {tab === 'mail' ? (
            <MailTab
              candidateRows={candidateRows}
              searchRows={searchRows}
              search={search}
              activeQuery={normalisedSearch}
              onSearch={setSearch}
              loading={candidates.isPending || mailSearch.isPending || mailSearch.isFetching}
              loadError={
                mailSearch.isError
                  ? { error: mailSearch.error, onRetry: () => void mailSearch.refetch() }
                  : candidates.isError
                    ? { error: candidates.error, onRetry: () => void candidates.refetch() }
                    : null
              }
              picked={mailPicked}
              failed={failed}
              onToggle={(id) =>
                setMailPicked((current) =>
                  current.includes(id) ? current.filter((value) => value !== id) : [...current, id]
                )
              }
              subscribeThread={subscribeThread}
              onSubscribeThread={setSubscribeThread}
            />
          ) : null}

          {tab === 'link' ? (
            <LinkTab
              raw={rawLinks}
              onRaw={setRawLinks}
              cards={linkCards}
              failed={failed}
              off={linkOff}
              onToggle={(url) =>
                setLinkOff((current) =>
                  current.includes(url)
                    ? current.filter((value) => value !== url)
                    : [...current, url]
                )
              }
              flagEnabled={connectorFlag.data}
              rows={connectors.rows}
              rowsLoaded={!connectorsPending}
            />
          ) : null}

          {tab === 'file' ? (
            <FileTab
              rows={attachmentRows}
              loading={attachments.isPending}
              loadError={
                attachments.isError
                  ? { error: attachments.error, onRetry: () => void attachments.refetch() }
                  : null
              }
              picked={attachmentPicked}
              failed={failed}
              onToggle={(key) =>
                setAttachmentPicked((current) =>
                  current.includes(key)
                    ? current.filter((value) => value !== key)
                    : [...current, key]
                )
              }
            />
          ) : null}

          {tab === 'library' ? (
            <LibraryTab
              rows={libraryRows}
              search={librarySearch}
              activeQuery={normalisedLibraryQuery}
              onSearch={setLibrarySearch}
              loading={library.fetchStatus === 'fetching'}
              loadError={
                library.isError
                  ? { error: library.error, onRetry: () => void library.refetch() }
                  : null
              }
              warnings={library.data?.warnings ?? []}
              picked={libraryPicked}
              failed={failed}
              onToggle={(row) =>
                setLibraryPicked((current) =>
                  current.some((item) => item.fileId === row.fileId)
                    ? current.filter((item) => item.fileId !== row.fileId)
                    : [...current, row]
                )
              }
            />
          ) : null}

          {tab === 'teams' && teamsEnabled ? (
            <TeamsTab
              suggestedRows={suggestedTeamsRows}
              otherConvRows={otherTeamsConvRows}
              messageRows={teamsMessageRows}
              search={teamsSearch}
              activeQuery={normalisedTeamsQuery}
              onSearch={setTeamsSearch}
              loading={teamsConvsQ.isPending || teamsSearchQ.fetchStatus === 'fetching'}
              loadError={
                teamsSearchQ.isError
                  ? { error: teamsSearchQ.error, onRetry: () => void teamsSearchQ.refetch() }
                  : teamsConvsQ.isError
                    ? { error: teamsConvsQ.error, onRetry: () => void teamsConvsQ.refetch() }
                    : null
              }
              warnings={teamsSearchQ.data?.warnings ?? []}
              picked={teamsPicked}
              failed={failed}
              onToggle={(row) =>
                setTeamsPicked((current) =>
                  current.some((item) => item.externalKey === row.externalKey)
                    ? current.filter((item) => item.externalKey !== row.externalKey)
                    : [...current, row]
                )
              }
            />
          ) : null}
        </div>

        <DialogFooter className="items-center justify-start gap-3">
          <label className="flex cursor-pointer items-center gap-2 text-aux text-ink-fg-2">
            <Checkbox checked={pinned} onCheckedChange={setPinned} />
            {t('matters.linkResource.pinAfterLink')}
          </label>
          <span className="ml-auto text-aux text-ink-fg-3">
            {t('matters.linkResource.selected', { count: pickedKeys.length })}
          </span>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="rounded-[var(--r-ctl)] px-3 py-2 text-aux hover:bg-ink-3"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            disabled={pickedKeys.length === 0 || link.isPending}
            onClick={() => link.mutate()}
            className="inline-flex items-center gap-1.5 rounded-[var(--r-ctl)] bg-coral/100 px-4 py-2 text-aux font-medium text-accent-fg disabled:opacity-50"
          >
            {link.isPending ? <Loader2 size={13} className="animate-spin" /> : <Link2 size={13} />}
            {retrying
              ? t('matters.linkResource.retryFailed', { count: pickedKeys.length })
              : t('matters.linkResource.submit')}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function matchesQuery(row: MailRow, query: string): boolean {
  if (!query) return true
  return row.subject.toLowerCase().includes(query.toLowerCase())
}

// ── tab ① 邮件与会话 ────────────────────────────────────────────────────────

/** 某个页签的读取失败：界面要说「没读到」并给重试，不能落成「没有」。 */
interface LoadError {
  error: unknown
  onRetry: () => void
}

function MailTab({
  candidateRows,
  searchRows,
  search,
  activeQuery,
  onSearch,
  loading,
  loadError,
  picked,
  failed,
  onToggle,
  subscribeThread,
  onSubscribeThread
}: {
  candidateRows: MailRow[]
  searchRows: MailRow[]
  search: string
  /** 防抖后**已经生效**的查询串。分组标题按它取 —— 用 `search` 会在防抖窗口里先把标题改成
   *  「搜索结果」，而底下列的还是上一轮的「最近邮件」。 */
  activeQuery: string
  onSearch(value: string): void
  loading: boolean
  loadError: LoadError | null
  picked: number[]
  failed: ReadonlySet<string>
  onToggle(internalId: number): void
  subscribeThread: boolean
  onSubscribeThread(value: boolean): void
}): React.ReactElement {
  const { t } = useTranslation()
  const empty = candidateRows.length === 0 && searchRows.length === 0
  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-2.5 py-1.5">
        <Search size={13} className="shrink-0 text-ink-fg-3" />
        <input
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          placeholder={t('matters.linkResource.mailSearchPlaceholder')}
          className="min-w-0 flex-1 bg-transparent text-aux outline-none placeholder:text-ink-fg-3"
        />
        {loading ? <Loader2 size={12} className="shrink-0 animate-spin text-ink-fg-3" /> : null}
      </label>

      {candidateRows.length > 0 ? (
        <PickerGroup
          label={t('matters.linkResource.groupRelated')}
          count={candidateRows.length}
          hint={t('matters.linkResource.groupRelatedHint')}
        >
          {candidateRows.map((row) => (
            <MailPickRow
              key={row.internalId}
              row={row}
              on={picked.includes(row.internalId)}
              failed={failed.has(pickKey('mail', row.internalId))}
              onToggle={() => onToggle(row.internalId)}
            />
          ))}
        </PickerGroup>
      ) : null}

      {searchRows.length > 0 ? (
        <PickerGroup
          label={t(
            activeQuery ? 'matters.linkResource.groupResults' : 'matters.linkResource.groupRecent'
          )}
          count={searchRows.length}
        >
          {searchRows.map((row) => (
            <MailPickRow
              key={row.internalId}
              row={row}
              on={picked.includes(row.internalId)}
              failed={failed.has(pickKey('mail', row.internalId))}
              onToggle={() => onToggle(row.internalId)}
            />
          ))}
        </PickerGroup>
      ) : null}

      {/* 读不到时说没读到，不说「没有可关联的邮件」—— 那会让人去换关键词。 */}
      {empty && !loading && loadError ? (
        <QueryErrorState
          title={t('matters.linkResource.mailLoadFailed')}
          error={loadError.error}
          onRetry={loadError.onRetry}
        />
      ) : null}
      {empty && !loading && !loadError ? (
        <EmptyState
          icon={<Mail size={22} />}
          title={t('matters.linkResource.mailEmptyTitle')}
          hint={t('matters.linkResource.mailEmptyHint')}
        />
      ) : null}

      <label className="flex cursor-pointer items-start gap-2.5 rounded-[var(--r-card)] border border-ink-border bg-ink-2/60 px-3 py-2.5">
        <Checkbox
          checked={subscribeThread}
          onCheckedChange={onSubscribeThread}
          className="mt-0.5"
        />
        <span className="text-aux leading-5 text-ink-fg-2">
          {t('matters.linkResource.subscribeThread')}
        </span>
      </label>
    </div>
  )
}

function MailPickRow({
  row,
  on,
  failed,
  onToggle
}: {
  row: MailRow
  on: boolean
  failed: boolean
  onToggle(): void
}): React.ReactElement {
  const { i18n } = useTranslation()
  return (
    <PickerRow on={on} failed={failed} onToggle={onToggle}>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body text-ink-fg">{row.subject}</span>
        <span className="mt-0.5 block truncate text-meta text-ink-fg-3">
          {[row.sender, row.date ? formatMatterDate(row.date, i18n.language) : null]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {row.reason ? (
          <span className="mt-1 flex items-start gap-1.5 text-meta leading-4 text-ai">
            <Sparkles size={11} className="mt-0.5 shrink-0" />
            <span className="min-w-0 flex-1">{row.reason}</span>
          </span>
        ) : null}
      </span>
    </PickerRow>
  )
}

// ── tab ② 链接粘贴 ──────────────────────────────────────────────────────────

function LinkTab({
  raw,
  onRaw,
  cards,
  failed,
  off,
  onToggle,
  flagEnabled,
  rows,
  rowsLoaded
}: {
  raw: string
  onRaw(value: string): void
  cards: LinkCard[]
  failed: ReadonlySet<string>
  off: string[]
  onToggle(url: string): void
  flagEnabled: boolean | undefined
  rows: ReadonlyArray<{ connector_id: string; enabled: boolean; status: string }>
  rowsLoaded: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const metaCls = useCjkMonoSwap('text-meta')
  return (
    <div className="space-y-3">
      <textarea
        value={raw}
        onChange={(event) => onRaw(event.target.value)}
        rows={2}
        placeholder={t('matters.linkResource.linkPlaceholder')}
        className="w-full resize-y rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-3 py-2 font-mono text-aux leading-6 text-ink-fg outline-none placeholder:font-sans placeholder:text-ink-fg-3 focus-visible:border-coral/60 focus-visible:ring-2 focus-visible:ring-coral/70"
      />
      {cards.length === 0 ? (
        <EmptyState
          icon={<Link2 size={22} />}
          title={t('matters.linkResource.linkEmptyTitle')}
          hint={t('matters.linkResource.linkEmptyHint')}
        />
      ) : (
        <div className="space-y-2">
          {cards.map((card) => {
            const provider = detectMatterLinkProvider(card.url)
            const ProviderIcon = provider.icon
            const state = matterLinkConnectionState({
              connectorId: provider.connectorId,
              flagEnabled,
              rowsLoaded,
              rows
            })
            const on = !off.includes(card.url)
            const providerName = t(`matters.linkResource.providers.${provider.key}`)
            return (
              <div
                key={card.url}
                className={cn(
                  'flex gap-2.5 rounded-[var(--r-card)] border px-3 py-2.5',
                  on ? 'border-coral/30 bg-coral/[0.05]' : 'border-ink-border bg-ink-2/60'
                )}
              >
                <Checkbox
                  checked={on}
                  onCheckedChange={() => onToggle(card.url)}
                  aria-label={card.title}
                  className="mt-0.5"
                />
                <span className="grid size-6 shrink-0 place-items-center rounded bg-ink-4 text-ink-fg-2">
                  <ProviderIcon size={13} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="min-w-0 truncate text-body font-medium text-ink-fg">
                      {card.title}
                    </span>
                    <span className="rounded-full bg-ink-4 px-2 py-0.5 text-meta text-ink-fg-2">
                      {providerName}
                    </span>
                  </div>
                  <div className="mt-1 truncate font-mono text-meta text-ink-fg-3">{card.url}</div>
                  <div className={cn('mt-1 leading-4 text-ink-fg-2', metaCls)}>
                    {/* 🔴 只有真判定为 connected 才说「已连接」。unknown（闸关 / 在途 / 这家没
                        connector）说的是那句在**所有**状态下都成立的地板保证。 */}
                    {state === 'connected'
                      ? t('matters.linkResource.providerConnected', { name: providerName })
                      : state === 'disconnected'
                        ? t('matters.linkResource.providerDisconnected', { name: providerName })
                        : t('matters.linkResource.providerLinkOnly')}
                  </div>
                  {on && failed.has(pickKey('link', card.url)) ? <NotLinkedMark /> : null}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

// ── tab ③ 附件（只引用，无上传 —— Q5） ─────────────────────────────────────

function FileTab({
  rows,
  loading,
  loadError,
  picked,
  failed,
  onToggle
}: {
  rows: MatterResourceAttachment[]
  loading: boolean
  loadError: LoadError | null
  picked: string[]
  failed: ReadonlySet<string>
  onToggle(key: string): void
}): React.ReactElement {
  const { t } = useTranslation()
  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-10 text-aux text-ink-fg-3">
        <Loader2 size={14} className="animate-spin" />
        {t('matters.linkResource.fileLoading')}
      </div>
    )
  }
  if (rows.length === 0 && loadError) {
    return (
      <QueryErrorState
        title={t('matters.linkResource.fileLoadFailed')}
        error={loadError.error}
        onRetry={loadError.onRetry}
      />
    )
  }
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<Paperclip size={22} />}
        title={t('matters.linkResource.fileEmptyTitle')}
        hint={t('matters.linkResource.fileEmptyHint')}
      />
    )
  }
  return (
    <PickerGroup
      label={t('matters.linkResource.groupAttachments')}
      count={rows.length}
      hint={t('matters.linkResource.groupAttachmentsHint')}
    >
      {rows.map((row) => (
        <PickerRow
          key={row.external_key}
          on={picked.includes(row.external_key)}
          failed={failed.has(pickKey('file', row.external_key))}
          onToggle={() => onToggle(row.external_key)}
        >
          <Paperclip size={13} className="shrink-0 text-ink-fg-3" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-body text-ink-fg">{row.filename}</span>
            <span className="mt-0.5 block truncate text-meta text-ink-fg-3">
              {[
                formatBytes(row.size_bytes),
                row.email_sender,
                row.email_subject ? `《${row.email_subject}》` : null
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </span>
        </PickerRow>
      ))}
    </PickerGroup>
  )
}

// ── tab ④ 资料库（P2-L10 / design §9.2） ────────────────────────────────────

function LibraryTab({
  rows,
  search,
  activeQuery,
  onSearch,
  loading,
  loadError,
  warnings,
  picked,
  failed,
  onToggle
}: {
  rows: Array<LibrarySearchHit & { id: number }>
  search: string
  /** 防抖后**已经生效**的查询串（分组标题与空态按它取，理由同邮件 tab）。 */
  activeQuery: string
  onSearch(value: string): void
  loading: boolean
  loadError: LoadError | null
  /** 🔴 服务端 `warnings` 是**数组**，逐条渲染，不要只取 `[0]`。 */
  warnings: readonly string[]
  picked: LibraryPickRow[]
  failed: ReadonlySet<string>
  onToggle(row: LibraryPickRow): void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-2.5 py-1.5">
        <Search size={13} className="shrink-0 text-ink-fg-3" />
        <input
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          placeholder={t('library.search.placeholder')}
          className="min-w-0 flex-1 bg-transparent text-aux outline-none placeholder:text-ink-fg-3"
        />
        {loading ? <Loader2 size={12} className="shrink-0 animate-spin text-ink-fg-3" /> : null}
      </label>

      {warnings.map((code) => (
        <p key={code} className="text-meta leading-5 text-ink-fg-3">
          {t(libraryWarningLabelKey(code))}
        </p>
      ))}

      {rows.length > 0 ? (
        <PickerGroup label={t('library.search.groupTitle')} count={rows.length}>
          {rows.map((row) => {
            const segments = parseLibrarySnippet(row.snippet)
            return (
              <PickerRow
                key={row.id}
                on={picked.some((item) => item.fileId === row.id)}
                failed={failed.has(pickKey('library', row.id))}
                onToggle={() =>
                  onToggle({ fileId: row.id, filename: row.filename, path: row.path })
                }
              >
                <FolderTree size={13} className="shrink-0 text-ink-fg-3" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body text-ink-fg">{row.filename}</span>
                  <span className="mt-0.5 block truncate text-meta text-ink-fg-3">
                    {[displayPath(row.path, t), formatBytes(row.size_bytes)].filter(Boolean).join(' · ')}
                  </span>
                  {segments.length > 0 ? (
                    // 服务端 snippet 的命中标记是一对**字面括号** `[` `]`，切成段按 React
                    // 节点渲染 —— 正文一个字符都不进 innerHTML，故无需消毒。
                    <span className="mt-1 block truncate text-meta leading-4 text-ink-fg-2">
                      {segments.map((segment, index) => (
                        <span
                          key={index}
                          className={segment.hit ? 'font-medium text-ink-fg' : undefined}
                        >
                          {segment.text}
                        </span>
                      ))}
                    </span>
                  ) : null}
                </span>
              </PickerRow>
            )
          })}
        </PickerGroup>
      ) : null}

      {/* 🔴 有 warning 时不叠「没有匹配的文件」：那句话的意思是「查过了，库里没有」，而
          服务端回 warning 恰恰表示这一串**没被拿去查**（中文 1 字整串既进不了 trigram 也不
          该退化成全表 LIKE）。两句一起出会让人以为库里真没有。 */}
      {rows.length === 0 && !loading && loadError ? (
        <QueryErrorState
          title={t('matters.linkResource.libraryLoadFailed')}
          error={loadError.error}
          onRetry={loadError.onRetry}
        />
      ) : null}
      {rows.length === 0 && !loading && !loadError && warnings.length === 0 ? (
        <EmptyState
          icon={<FolderTree size={22} />}
          // 还没输入时给的是「怎么用」（这条腿一个请求都不发），输入了没结果才是「没找到」。
          //
          // 🔴 design §9.2 写的是「空 query 显示最近文件」，这里**没做到**，缺的是服务端腿而
          // 不是这几行：`GET /library/search` 的 `q` 是 `Query(..., min_length=1)`；能不带
          // 关键词列文件的只有 `GET /library/folder`，而它按 `parent_path` 精确取直接子项
          // （`repository.list_folder`），既不跨根也不递归。拿它拼「最近」只能覆盖各根**顶层**
          // ——用户昨天存进 `my-docs/产品/` 的文件不会出现在这张表里，看到的人会据此断定库里
          // 没有它。宁可让人先敲两个字，也不给一张会撒谎的「最近」。
          // 补法：服务端加一条按 `mtime DESC` 跨根取 N 行的只读腿（邮件 tab 的
          // `email.list({limit})` 就是这个形状），前端这里把它接上即可，本组件其余不动。
          title={activeQuery ? t('library.search.empty') : t('library.matter.searchPrompt')}
          hint={activeQuery ? t('library.search.emptyHint') : undefined}
        />
      ) : null}
    </div>
  )
}

// ── tab ⑤ Teams 会话与消息 ──────────────────────────────────────────────────

function TeamsTab({
  suggestedRows,
  otherConvRows,
  messageRows,
  search,
  activeQuery,
  onSearch,
  loading,
  loadError,
  warnings,
  picked,
  failed,
  onToggle
}: {
  suggestedRows: TeamsConvCandidateRow[]
  otherConvRows: TeamsConvCandidateRow[]
  messageRows: TeamsMsgHitPickRow[]
  search: string
  activeQuery: string
  onSearch(value: string): void
  loading: boolean
  loadError: LoadError | null
  warnings: readonly string[]
  picked: TeamsPickRow[]
  failed: ReadonlySet<string>
  onToggle(row: TeamsPickRow): void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const empty =
    suggestedRows.length === 0 && otherConvRows.length === 0 && messageRows.length === 0
  return (
    <div data-testid="matter-link-teams-tab" className="space-y-3">
      <label className="flex items-center gap-2 rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-2.5 py-1.5">
        <Search size={13} className="shrink-0 text-ink-fg-3" />
        <input
          data-testid="matter-link-teams-search"
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          placeholder={t('matters.linkResource.teamsSearchPlaceholder')}
          className="min-w-0 flex-1 bg-transparent text-aux outline-none placeholder:text-ink-fg-3"
        />
        {loading ? <Loader2 size={12} className="shrink-0 animate-spin text-ink-fg-3" /> : null}
      </label>

      {warnings.includes('cjk_too_short') ? (
        <p className="text-aux leading-5 text-warn">{t('teams.search.cjkTooShort')}</p>
      ) : null}

      {suggestedRows.length > 0 ? (
        <PickerGroup
          label={t('matters.linkResource.teamsGroupSuggested')}
          count={suggestedRows.length}
          hint={t('matters.linkResource.teamsGroupSuggestedHint')}
        >
          {suggestedRows.map(({ conversation: conv, externalKey, reason }) => {
            const title =
              cleanTeamsHumanLabel(conv.displayName) ||
              cleanTeamsHumanLabel(conv.topic) ||
              t(`teams.untitled.${conv.chatType}`, {
                defaultValue: t('teams.untitled.default')
              })
            return (
              <PickerRow
                key={externalKey}
                on={picked.some((item) => item.externalKey === externalKey)}
                failed={failed.has(pickKey('teams', externalKey))}
                onToggle={() =>
                  onToggle({
                    externalKey,
                    kind: 'thread',
                    title,
                    canonicalUrl: conv.teamsWebUrl || null
                  })
                }
              >
                <MessageSquare size={13} className="mt-0.5 shrink-0 text-ink-fg-3" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body text-ink-fg">{title}</span>
                  <span className="mt-0.5 block truncate text-meta text-ink-fg-3">
                    {[
                      enumLabel(t, 'teams.chatType', conv.chatType, { onUnknown: 'generic' }).text,
                      conv.lastMessageAtMs
                        ? formatTeamsTimestamp(conv.lastMessageAtMs, i18n.language)
                        : null
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  {reason ? (
                    <span className="mt-1 flex items-start gap-1.5 text-meta leading-4 text-ai">
                      <Sparkles size={11} className="mt-0.5 shrink-0" />
                      <span className="min-w-0 flex-1">{reason}</span>
                    </span>
                  ) : null}
                </span>
              </PickerRow>
            )
          })}
        </PickerGroup>
      ) : null}

      {messageRows.length > 0 ? (
        <PickerGroup
          label={t('matters.linkResource.teamsGroupMessages')}
          count={messageRows.length}
        >
          {messageRows.map(({ hit, externalKey }) => {
            const convTitle =
              cleanTeamsHumanLabel(hit.conversationDisplayName) ||
              t(`teams.untitled.${hit.chatType}`, {
                defaultValue: t('teams.untitled.default')
              })
            const sender = cleanTeamsHumanLabel(hit.senderName)
            const msgTitle = `${convTitle} #${hit.messageId}`
            return (
              <PickerRow
                key={externalKey}
                on={picked.some((item) => item.externalKey === externalKey)}
                failed={failed.has(pickKey('teams', externalKey))}
                onToggle={() =>
                  onToggle({
                    externalKey,
                    kind: 'doc',
                    title: msgTitle,
                    canonicalUrl: hit.teamsWebUrl || null
                  })
                }
              >
                <MessageSquare size={13} className="mt-0.5 shrink-0 text-coral" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body text-ink-fg">
                    {sender ? `${sender} · ${convTitle}` : convTitle}
                  </span>
                  <span className="mt-0.5 block truncate text-meta text-ink-fg-2">
                    {redactTeamsSensitiveUrls(hit.snippet || hit.contentText)}
                  </span>
                  <span className="mt-0.5 block truncate text-meta text-ink-fg-3">
                    {hit.sentAtMs ? formatTeamsTimestamp(hit.sentAtMs, i18n.language) : ''}
                  </span>
                </span>
              </PickerRow>
            )
          })}
        </PickerGroup>
      ) : null}

      {otherConvRows.length > 0 ? (
        <PickerGroup
          label={t(
            activeQuery
              ? 'matters.linkResource.teamsGroupConversations'
              : 'matters.linkResource.teamsGroupRecent'
          )}
          count={otherConvRows.length}
        >
          {otherConvRows.map(({ conversation: conv, externalKey }) => {
            const title =
              cleanTeamsHumanLabel(conv.displayName) ||
              cleanTeamsHumanLabel(conv.topic) ||
              t(`teams.untitled.${conv.chatType}`, {
                defaultValue: t('teams.untitled.default')
              })
            return (
              <PickerRow
                key={externalKey}
                on={picked.some((item) => item.externalKey === externalKey)}
                failed={failed.has(pickKey('teams', externalKey))}
                onToggle={() =>
                  onToggle({
                    externalKey,
                    kind: 'thread',
                    title,
                    canonicalUrl: conv.teamsWebUrl || null
                  })
                }
              >
                <MessageSquare size={13} className="mt-0.5 shrink-0 text-ink-fg-3" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body text-ink-fg">{title}</span>
                  <span className="mt-0.5 block truncate text-meta text-ink-fg-3">
                    {[
                      enumLabel(t, 'teams.chatType', conv.chatType, { onUnknown: 'generic' }).text,
                      conv.lastMessagePreview
                        ? redactTeamsSensitiveUrls(conv.lastMessagePreview)
                        : null
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
              </PickerRow>
            )
          })}
        </PickerGroup>
      ) : null}

      {empty && !loading && loadError ? (
        <QueryErrorState
          title={t('matters.linkResource.teamsLoadFailed')}
          error={loadError.error}
          onRetry={loadError.onRetry}
        />
      ) : null}
      {empty && !loading && !loadError ? (
        <EmptyState
          icon={<MessageSquare size={22} />}
          title={t('matters.linkResource.teamsEmptyTitle')}
          hint={t('matters.linkResource.teamsEmptyHint')}
        />
      ) : null}
    </div>
  )
}

function formatBytes(size: number | null): string | null {
  if (size === null || !Number.isFinite(size) || size <= 0) return null
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.max(1, Math.round(size / 1024))} KB`
}

// ── 共用分组 / 行 ───────────────────────────────────────────────────────────

function PickerGroup({
  label,
  count,
  hint,
  children
}: {
  label: string
  count: number
  hint?: string
  children: React.ReactNode
}): React.ReactElement {
  return (
    <section>
      <div className="mb-1.5 flex items-center gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-[0.07em] text-ink-fg-3">
          {label}
        </span>
        <span className="font-mono text-meta text-ink-fg-3">{count}</span>
        {hint ? <span className="text-meta text-ink-fg-3">{hint}</span> : null}
      </div>
      <div className="overflow-hidden rounded-[var(--r-card)] border border-ink-border">
        {children}
      </div>
    </section>
  )
}

function PickerRow({
  on,
  failed,
  onToggle,
  children
}: {
  on: boolean
  failed: boolean
  onToggle(): void
  children: React.ReactNode
}): React.ReactElement {
  return (
    <label
      className={cn(
        'flex cursor-pointer items-start gap-2.5 border-t border-ink-border px-3 py-2 first:border-t-0',
        'transition-colors duration-fast ease-standard',
        on ? 'bg-coral/[0.07]' : 'hover:bg-ink-3/60'
      )}
    >
      <Checkbox checked={on} onCheckedChange={onToggle} className="mt-0.5" />
      {children}
      {on && failed ? <NotLinkedMark /> : null}
    </label>
  )
}

function NotLinkedMark(): React.ReactElement {
  const { t } = useTranslation()
  return <span className="shrink-0 text-aux text-fail">{t('matters.linkResource.notLinked')}</span>
}
