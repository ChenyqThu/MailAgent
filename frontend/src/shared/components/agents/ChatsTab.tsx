// Sprint 20 — Chats tab（按设计稿 chat-tab.jsx 双栏实现）：左会话列表（搜索 +
// custom-agent 过滤/分组 + 选中）+ 右 transcript 内联预览。S3 W2：transcript 从 legacy
// MessageList 换成统一的 ReadOnlyTranscript（assistant-ui 只读 thread；有
// ui_message_json 渲染完整 parts，legacy 行降级纯文本）。「在收件箱继续」仍可跳
// 回实时 chat 面板。
import type { TFunction } from 'i18next'
import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { qk } from '@shared/lib/queryKeys'
import { useNavigate } from '@tanstack/react-router'
import {
  ChevronLeft,
  ExternalLink,
  History,
  Mail,
  MessageSquare,
  Search,
  Sliders,
  Sparkles
} from 'lucide-react'

import type { AgentAvatarConfig, ChatMessage, ChatSessionListItem } from '@shared/api/types'
import { cn } from '@shared/lib/cn'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useActiveEmail } from '@shared/state/active-email'
import { openChatModal, useAIChatPanel } from '@shared/state/ai-chat-panel'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { ReadOnlyTranscript } from '@shared/assistant/ReadOnlyTranscript'
import { useNarrow, useReportConfig } from './hooks'
import { AgentAvatar } from './AgentAvatar'
import { useSessionFilter } from './useSessionFilter'
import { HoverTip } from '@shared/components/ui/HoverTip'

// redesign Phase 5 — notion-agent retired as a NEW-session backend; its history surfacing (the filter
// tab + label) is removed here. Old notion-agent session ROWS stay readable via the per-email panel.
type AgentFilter = 'all' | string
const SESSIONS_QUERY_KEY = [...qk.chat.allSessions(), 'agent'] as const

function relTime(epochMs: number, t: TFunction): string {
  const diff = Date.now() - epochMs
  if (diff < 60_000) return t('chat.sidebar.justNow')
  if (diff < 3_600_000) return t('chat.sidebar.minutesAgo', { n: Math.floor(diff / 60_000) })
  if (diff < 86_400_000) return t('chat.sidebar.hoursAgo', { n: Math.floor(diff / 3_600_000) })
  return t('chat.sidebar.daysAgo', { n: Math.floor(diff / 86_400_000) })
}

// ─── 会话行 ──────────────────────────────────────────────────────────────────
function SessionRow({
  item,
  agentName,
  agentAvatar,
  selected,
  onSelect,
  t
}: {
  item: ChatSessionListItem
  agentName: string
  agentAvatar?: AgentAvatarConfig | null
  selected: boolean
  onSelect: () => void
  t: TFunction
}): React.ReactElement {
  const subject = item.email_subject?.trim() || null
  const firstMsg = item.first_user_message?.trim() || null
  const title = item.title?.trim() || subject || firstMsg || t('sessions.untitled')
  const preview = subject ? firstMsg : null
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        'relative w-full text-left px-3 py-2.5 rounded-lg',
        'border transition-colors duration-fast',
        selected
          ? 'bg-ink-3 border-ink-border'
          : 'bg-transparent border-transparent hover:bg-ink-fg/[0.03]'
      )}
    >
      {selected && (
        <span
          className="absolute left-0 top-2 bottom-2 w-[3px] rounded-sm"
          style={{ background: 'rgb(var(--c-accent))' }}
        />
      )}
      <div className="flex items-center gap-2 min-w-0">
        <AgentAvatar agentId={item.agent_id ?? 'unknown'} config={agentAvatar} size={22} />
        <span className="text-body font-medium text-ink-fg truncate min-w-0" title={title}>
          {title}
        </span>
      </div>
      {preview && (
        <p className="mt-1 text-meta text-ink-fg-2 line-clamp-1" title={preview}>
          {preview}
        </p>
      )}
      <div className="mt-1.5 flex items-center gap-2 text-micro font-mono text-ink-fg-3">
        <span className="inline-flex items-center gap-1">
          <Sparkles size={10} strokeWidth={2} className="text-coral" />
          {agentName}
        </span>
        <span aria-hidden>·</span>
        <span className="inline-flex items-center gap-1">
          <MessageSquare size={10} strokeWidth={2} />
          {t('chat.sidebar.messageCount', { n: item.message_count })}
        </span>
        <span aria-hidden>·</span>
        <span>{relTime(item.updated_at, t)}</span>
      </div>
    </button>
  )
}

// ─── 左：会话列表面板 ─────────────────────────────────────────────────────────
function SessionListPane({
  items,
  selectedId,
  onSelect,
  query,
  onQuery,
  filter,
  onFilter,
  agentOptions,
  agentNameOf,
  agentAvatarOf,
  title,
  total,
  isLoading,
  fluid,
  t
}: {
  items: readonly ChatSessionListItem[]
  selectedId: number | null
  onSelect: (id: number) => void
  query: string
  onQuery: (v: string) => void
  filter: AgentFilter
  onFilter: (f: AgentFilter) => void
  agentOptions: Array<{ id: string; name: string }>
  agentNameOf: (id: string | null | undefined) => string
  agentAvatarOf: (id: string | null | undefined) => AgentAvatarConfig | null | undefined
  title: string
  total: number
  isLoading: boolean
  fluid?: boolean
  t: TFunction
}): React.ReactElement {
  return (
    // 主题 v2 — 会话列表面板透到页面玻璃底, 不画 ink 实底 (割裂)。
    <div
      className="flex flex-col h-full"
      style={{
        width: fluid ? '100%' : 340,
        flexShrink: 0,
        borderRight: fluid ? 'none' : '1px solid rgb(var(--ink-border))'
      }}
    >
      <div className="shrink-0 px-3.5 pt-3.5 pb-2.5 border-b border-ink-border-soft">
        <div className="flex items-center gap-2 mb-2.5">
          <History size={15} strokeWidth={1.75} className="text-coral" />
          <h2 className="text-body font-semibold text-ink-fg">{title}</h2>
          <span className="text-meta font-mono text-ink-fg-3">{total}</span>
        </div>
        <label className="relative block mb-2.5">
          <Search
            size={13}
            strokeWidth={1.75}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-fg-3 pointer-events-none"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            placeholder={t('sessions.searchPlaceholder')}
            aria-label={t('sessions.searchPlaceholder')}
            className={cn(
              'w-full h-8 pl-8 pr-3 rounded-md text-body',
              'input-surface border border-ink-border-soft text-ink-fg',
              'placeholder:text-ink-fg-3 focus:outline-none focus:ring-1 focus:ring-c-accent/40'
            )}
          />
        </label>
        <select
          value={filter}
          onChange={(event) => onFilter(event.target.value)}
          aria-label={t('agents.chats.filterAgent')}
          className="input-surface h-8 w-full rounded-md border border-ink-border-soft px-2.5 text-body text-ink-fg outline-none focus:ring-1 focus:ring-c-accent/40"
        >
          <option value="all">{t('agents.chats.allAgents')}</option>
          {agentOptions.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name}
            </option>
          ))}
        </select>
      </div>
      <div className="flex-1 overflow-y-auto scrollbar-thin p-2">
        {isLoading && items.length === 0 ? (
          <div className="px-2 py-6 text-meta text-ink-fg-3">{t('agents.reports.loading')}</div>
        ) : items.length === 0 ? (
          <div className="px-2 py-6 text-center text-meta text-ink-fg-3">
            {t('sessions.noMatchTitle')}
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {Array.from(
              items.reduce((groups, item) => {
                const id = item.agent_id ?? 'unknown'
                const rows = groups.get(id) ?? []
                rows.push(item)
                groups.set(id, rows)
                return groups
              }, new Map<string, ChatSessionListItem[]>())
            ).map(([agentId, rows]) => (
              <section key={agentId}>
                <div className="flex items-center gap-2 px-2 pb-1 pt-1 text-micro font-medium uppercase tracking-wider text-ink-fg-3">
                  <AgentAvatar agentId={agentId} config={agentAvatarOf(agentId)} size={18} />
                  <span className="min-w-0 flex-1 truncate">{agentNameOf(agentId)}</span>
                  <span className="tabular-nums opacity-60">{rows.length}</span>
                </div>
                <div className="flex flex-col gap-0.5">
                  {rows.map((it) => (
                    <SessionRow
                      key={it.id}
                      item={it}
                      agentName={agentNameOf(it.agent_id)}
                      agentAvatar={agentAvatarOf(it.agent_id)}
                      selected={it.id === selectedId}
                      onSelect={() => onSelect(it.id)}
                      t={t}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── 右：transcript 预览（ReadOnlyTranscript，read-only）───────────────────────
function TranscriptPane({
  session,
  agentName,
  onBack,
  narrow,
  t
}: {
  session: ChatSessionListItem
  agentName: string
  onBack?: () => void
  narrow: boolean
  t: TFunction
}): React.ReactElement {
  const mailApi = useMailApi()
  const navigate = useNavigate()
  const setActiveEmail = useActiveEmail((s) => s.setActive)
  const msgsQ = useQuery({
    queryKey: qk.chat.messages(session.id),
    queryFn: () => mailApi.chat.listMessages(session.id),
    staleTime: 10_000
  })
  const messages: ChatMessage[] = msgsQ.data ?? []
  const title =
    session.title?.trim() ||
    session.email_subject?.trim() ||
    session.first_user_message?.trim() ||
    t('sessions.untitled')

  const continueInInbox = (): void => {
    // P2c — general (email_id=null, anchor_type='general') sessions aren't anchored
    // to an inbox email, so "continue in inbox" doesn't apply (Cmd+O reopens them
    // in P3). Email sessions navigate to their owning email as before.
    if (session.email_id == null) return
    setActiveEmail(session.email_id, { navTarget: true })
    openChatModal()
    useAIChatPanel.getState().requestTabSession(session.id)
    void navigate({ to: '/' })
  }

  return (
    <div className="flex-1 flex flex-col h-full min-w-0">
      <div className="shrink-0 flex items-center gap-2.5 px-4 py-3 border-b border-ink-border-soft">
        {narrow && (
          <HoverTip asChild text={t('agents.reports.backToList')}>
            <button
              type="button"
              onClick={onBack}
              aria-label={t('agents.reports.backToList')}
              className="grid place-items-center text-ink-fg-1 hover:text-ink-fg"
            >
              <ChevronLeft size={16} strokeWidth={2} />
            </button>
          </HoverTip>
        )}
        <Mail size={14} strokeWidth={1.75} className="text-ink-fg-3 shrink-0" />
        <h2 className="text-body font-semibold text-ink-fg flex-1 truncate min-w-0" title={title}>
          {title}
        </h2>
        <span className="inline-flex items-center gap-1.5 text-meta font-mono text-coral shrink-0">
          <Sliders size={11} strokeWidth={2} />
          {agentName}
        </span>
        {session.email_id != null && (
          <button
            type="button"
            onClick={continueInInbox}
            className={cn(
              'inline-flex items-center gap-1.5 px-2.5 h-7 rounded-md text-meta font-medium shrink-0',
              'text-ink-fg-1 bg-transparent border border-ink-border',
              'hover:bg-ink-4 hover:text-ink-fg transition-colors duration-fast'
            )}
          >
            <ExternalLink size={12} strokeWidth={2} />
            {t('agents.chats.continue')}
          </button>
        )}
      </div>
      {msgsQ.isLoading ? (
        <div className="flex-1 grid place-items-center text-meta text-ink-fg-3">
          {t('agents.reports.loading')}
        </div>
      ) : msgsQ.isError && msgsQ.data === undefined ? (
        <QueryErrorState
          fill
          title={t('agentView.messagesLoadFailed')}
          error={msgsQ.error}
          onRetry={() => void msgsQ.refetch()}
          retryLabel={t('common.reload')}
        />
      ) : messages.length === 0 ? (
        <div className="flex-1 grid place-items-center text-meta text-ink-fg-3">
          {t('agents.chats.emptyTranscript')}
        </div>
      ) : (
        // read-only transcript — messages 已加载完才 mount（ReadOnlyTranscript 的
        // mount contract）；keyed by session id 切换重挂。
        <ReadOnlyTranscript messages={messages} sessionKey={session.id} />
      )}
    </div>
  )
}

// ─── tab ─────────────────────────────────────────────────────────────────────
// backend 传值 → 锁定该 backend（隐藏筛选 chips，标题用 backend 名）；不传 → 全部
// 会话 + 筛选分类（AI 会话历史）。三处复用：Custom AI=custom-api、Notion Agent 页=
// notion-agent、/sessions=不传（全部）。
export function ChatsTab(): React.ReactElement {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const narrow = useNarrow()
  const { agents } = useReportConfig()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<AgentFilter>('all')
  const [picked, setPicked] = useState<number | null>(null)
  const [mobileDetail, setMobileDetail] = useState(false)

  const sessionsQ = useQuery({
    queryKey: SESSIONS_QUERY_KEY,
    queryFn: () => mailApi.chat.listAllSessions({ origin: 'agent' }),
    staleTime: 10_000
  })
  const all = useMemo(() => sessionsQ.data ?? [], [sessionsQ.data])
  const agentNameOf = useCallback(
    (id: string | null | undefined): string =>
      agents.find((agent) => agent.id === id)?.title ?? id ?? t('agents.custom.runs.unknownAgent'),
    [agents, t]
  )
  const agentAvatarOf = useCallback(
    (id: string | null | undefined): AgentAvatarConfig | null | undefined =>
      agents.find((agent) => agent.id === id)?.avatar,
    [agents]
  )
  const agentOptions = useMemo(
    () =>
      Array.from(new Set(all.map((session) => session.agent_id).filter((id): id is string => !!id)))
        .map((id) => ({ id, name: agentNameOf(id) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [all, agentNameOf]
  )
  const byAgent = useMemo(
    () => (filter === 'all' ? all : all.filter((s) => s.agent_id === filter)),
    [all, filter]
  )
  const agentNameOfSession = useCallback(
    (s: ChatSessionListItem): string => agentNameOf(s.agent_id),
    [agentNameOf]
  )
  const filtered = useSessionFilter(byAgent, query, agentNameOfSession)

  // 派生选中：picked 仍在过滤结果里 → 用它，否则回落第一条（避免 set-state-in-effect）。
  const selected = useMemo(() => {
    if (picked !== null) {
      const hit = filtered.find((s) => s.id === picked)
      if (hit) return hit
    }
    return filtered[0] ?? null
  }, [filtered, picked])

  const onSelect = (id: number): void => {
    setPicked(id)
    if (narrow) setMobileDetail(true)
  }

  const title = t('agents.chats.title')

  const list = (
    <SessionListPane
      items={filtered}
      selectedId={selected?.id ?? null}
      onSelect={onSelect}
      query={query}
      onQuery={setQuery}
      filter={filter}
      onFilter={setFilter}
      agentOptions={agentOptions}
      agentNameOf={agentNameOf}
      agentAvatarOf={agentAvatarOf}
      title={title}
      total={all.length}
      isLoading={sessionsQ.isLoading}
      fluid={narrow}
      t={t}
    />
  )

  if (sessionsQ.isError && sessionsQ.data === undefined) {
    return (
      <QueryErrorState
        fill
        title={t('agentView.historyLoadFailed')}
        error={sessionsQ.error}
        onRetry={() => void sessionsQ.refetch()}
        retryLabel={t('common.reload')}
      />
    )
  }

  if (all.length === 0 && !sessionsQ.isLoading) {
    return (
      <EmptyState
        fill
        icon={<Sparkles size={28} strokeWidth={1.5} />}
        title={t('sessions.emptyTitle')}
        hint={t('sessions.emptyHint')}
      />
    )
  }

  if (narrow) {
    return mobileDetail && selected ? (
      <TranscriptPane
        session={selected}
        agentName={agentNameOf(selected.agent_id)}
        narrow
        onBack={() => setMobileDetail(false)}
        t={t}
      />
    ) : (
      <div className="h-full w-full">{list}</div>
    )
  }

  return (
    <div className="flex h-full min-h-0">
      {list}
      {selected ? (
        <TranscriptPane
          session={selected}
          agentName={agentNameOf(selected.agent_id)}
          narrow={false}
          t={t}
        />
      ) : (
        <div className="flex-1 grid place-items-center text-meta text-ink-fg-3">
          {t('agents.chats.selectHint')}
        </div>
      )}
    </div>
  )
}
