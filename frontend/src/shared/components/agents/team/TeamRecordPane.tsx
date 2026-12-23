// 成员的「对话」档和「执行」档共用的壳：左记录列（可收起成 18px 把手）+ 右详情。
//   • 对话：用户以这位成员身份开的对话，顶部有「新对话」，默认落新会话（TeamChatHost 真 composer，
//     与主 agent 同一套运行时，origin='team' 的历史会话同样可续聊）；
//   • 执行：它自己跑过的，默认落最新一条；没有「对话」档的成员在顶部写明为什么不接对话。
//
// 两档读的是同一条时间线（mergeMemberTimeline），取用时按 recordTab 分开。
// 组件按「成员:档」重新挂载（TeamWorkspace 侧）——换成员、换档时选中态自然重置。

import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { AgentRunState, EnrichedEmailMeta } from '@shared/api/types'
import { contactKeysYield } from '@shared/components/contacts/useContactKeyboardNav'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { ChevronLeft, ChevronRight, MessageSquarePlusIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { ListRow } from '@shared/components/ui/ListRow'
import { StatusText, type StatusTextTone } from '@shared/components/ui/StatusText'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { cn } from '@shared/lib/cn'
import { shortcutDisplay } from '@shared/lib/formatShortcut'

import {
  useAgentOriginSessions,
  useAgentReports,
  useAgentRuns,
  useEarliestPendingRun,
  useMatterAnchoredSessions,
  useProjectProgressRuns,
  useRecentPreprocessedEmails
} from '../hooks'
import { RUN_STATE_VISUAL, RUN_TEXT_TONE } from '../custom-agent/runStateVisual'
import { EARLIEST_PENDING_RECORD } from '../navigation'
import { reportFullTime, reportRecordTitle } from '../reportName'
import { useAgentRunning } from '../reportRuns'
import { sessionTimeText } from '../sessionTime'
import type { StartOptions } from '../useRunNowWithFeedback'
import { memberTabKey, type TeamMember } from './teamMembers'
import {
  matterSessionTimeline,
  mergeMemberTimeline,
  PROGRESS_STATUS_KEYS,
  recordTab,
  type TeamRecordEntry
} from './teamTimeline'
import { TeamChatHost } from './TeamChatHost'
import {
  TeamPreprocessDetail,
  TeamProgressDetail,
  TeamReportDetail,
  TeamRunStatsDetail,
  TeamRunTranscript,
  TeamSessionDetail
} from './TeamRecordDetail'

const RECORD_COL_WIDTH = 236
const HANDLE_WIDTH = 18
const NEW_KEY = 'new'

interface RecordStatus {
  label: string
  tone: StatusTextTone
  /** 顺利完成的只给读屏念，免得每行都是「已完成」。 */
  quiet?: boolean
}

interface RecordRow {
  key: string
  title: string
  at: number
  auto: boolean
  /** 会话行没有状态。 */
  status?: RecordStatus
}

function runStatus(state: AgentRunState, t: TFunction): RecordStatus {
  const { labelKey, status } = RUN_STATE_VISUAL[state]
  return { label: t(labelKey), tone: RUN_TEXT_TONE[status], quiet: state === 'completed' }
}

function entryRow(entry: TeamRecordEntry, t: TFunction): RecordRow {
  switch (entry.kind) {
    case 'run':
      return {
        key: entry.key,
        title: entry.run.summary?.trim() || t('team.record.runUntitled'),
        at: entry.at,
        auto: entry.auto,
        status: runStatus(entry.run.state, t)
      }
    case 'runLog':
      return {
        key: entry.key,
        title: entry.runLog.summary?.trim() || t('team.record.runUntitled'),
        at: entry.at,
        auto: entry.auto,
        status: runStatus(entry.runLog.state, t)
      }
    case 'session':
      return {
        key: entry.key,
        title:
          entry.session.title?.trim() ||
          entry.session.email_subject?.trim() ||
          entry.session.first_user_message?.trim() ||
          t('sessions.untitled'),
        at: entry.at,
        auto: entry.auto
      }
    case 'report': {
      const { status } = entry.report
      return {
        key: entry.key,
        title: reportRecordTitle(entry.report, t),
        at: entry.at,
        auto: entry.auto,
        status: {
          label: t(`agents.status.${status}`),
          tone: status === 'failed' ? 'fail' : 'neutral',
          quiet: status === 'ready'
        }
      }
    }
    case 'progress': {
      const { status } = entry.progress
      const labelKey = PROGRESS_STATUS_KEYS[status]
      return {
        key: entry.key,
        title:
          entry.progress.subject?.trim() ||
          entry.progress.weekTag?.trim() ||
          entry.progress.filename?.trim() ||
          t('team.record.runUntitled'),
        at: entry.at,
        auto: entry.auto,
        status: {
          label: labelKey ? t(labelKey) : status,
          tone: status === 'failed' ? 'fail' : 'neutral',
          quiet: status === 'completed'
        }
      }
    }
  }
}

function emailRow(email: EnrichedEmailMeta, t: TFunction): RecordRow {
  const at = email.date_received != null ? new Date(email.date_received).getTime() : NaN
  return {
    key: `email:${email.internal_id}`,
    title: email.subject || String(email.internal_id),
    at: Number.isNaN(at) ? 0 : at,
    auto: true,
    status:
      email.llm_status === 'failed'
        ? { label: t('team.preprocess.failed'), tone: 'fail' }
        : email.llm_status === 'pending'
          ? runStatus('running', t)
          : { label: t('team.preprocess.classified'), tone: 'neutral', quiet: true }
  }
}

function RecordRowItem({
  row,
  selected,
  onSelect
}: {
  row: RecordRow
  selected: boolean
  onSelect: () => void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const rowRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (selected) rowRef.current?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  const { status } = row
  return (
    <ListRow
      ref={rowRef}
      data-record-row={row.key}
      selected={selected}
      onOpen={onSelect}
      buttonProps={{ tabIndex: selected ? 0 : -1 }}
      title={<span title={row.title}>{row.title}</span>}
      description={
        <span className="flex min-w-0 items-center gap-1.5">
          {row.at > 0 && (
            <span className="shrink-0 tabular-nums" title={reportFullTime(row.at, i18n.language)}>
              {sessionTimeText(row.at, t)}
            </span>
          )}
          {status?.quiet === true && <span className="sr-only">{status.label}</span>}
          {status && status.quiet !== true && (
            <>
              {row.at > 0 && <span aria-hidden>·</span>}
              <StatusText tone={status.tone} icon={null} title={status.label} data-record-status>
                {status.label}
              </StatusText>
            </>
          )}
          {row.auto && (
            <>
              <span aria-hidden>·</span>
              <span className="shrink-0" data-auto-badge>
                {t('team.record.auto')}
              </span>
            </>
          )}
        </span>
      }
    />
  )
}

export function TeamRecordPane({
  member,
  memberTitle,
  tab,
  collapsed,
  onToggleCollapsed,
  forcedCollapsed,
  initialPicked,
  onPicked,
  onPickSource,
  onRun,
  focusSessionId,
  focusRecordKey,
  onFocusTab,
  onFocusConsumed
}: {
  member: TeamMember
  memberTitle: string
  tab: 'chat' | 'record'
  collapsed: boolean
  onToggleCollapsed: () => void
  /** 窄窗强制收起（判据与二级栏 forcedCollapsed 同构：留给详情的宽度不够时列让位）。 */
  forcedCollapsed: boolean
  /** 上次在这位成员的这一档选中的记录；已经不在列表里时回到默认那条。 */
  initialPicked?: string | null
  onPicked?: (key: string) => void
  /** 用户换了一条记录，`byKeyboard` = 用 ⇧J / ⇧K 或方向键走过来的。 */
  onPickSource?: (byKeyboard: boolean) => void
  /** 运行这位成员并切到新的这一次。 */
  onRun?: (run: (opts?: StartOptions) => void) => void
  /** 通知深链点名的那条记录（会话 id）。找不到就不动，等下一次 entries 变化。 */
  focusSessionId?: number | null
  /** 按 key 点名的那条记录，或 EARLIEST_PENDING_RECORD。 */
  focusRecordKey?: string | null
  /** 点名的那条记录归另一档：换过去再定位。 */
  onFocusTab?: (tab: 'chat' | 'record') => void
  onFocusConsumed?: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const source = member.recordSource
  const agentId = member.ref.kind === 'agent' ? member.ref.agentId : null
  const inChat = tab === 'chat'

  // 数据源按 recordSource 和档门控（enabled=false 的 hook 不发请求）；「对话」只要会话。
  const wantsTimeline = source === 'runs' || source === 'runs-no-transcript' || source === 'report'
  const wantsReports = !inChat && source === 'report'
  const wantsRuns = source === 'runs' || source === 'runs-no-transcript'
  const sessionsQ = useAgentOriginSessions(wantsTimeline)
  // 08-31 — 同一个聚合端点也返 agent_run_log 行，所以报告 / 项目周报两位也要查：它们的
  // 过程台账在那里（各自的 report / project_progress_sync 行只有结果，没有过程）。
  const wantsRunHistory = !inChat && source !== 'preprocess' && agentId != null
  const runsQ = useAgentRuns(wantsRunHistory ? agentId : null)
  const running = useAgentRunning(member.cfg)
  const reportsQ = useAgentReports(wantsReports ? agentId : null, undefined, running)
  const progressQ = useProjectProgressRuns(source === 'progress')
  const emailsQ = useRecentPreprocessedEmails(source === 'preprocess')
  // 事项跟进：会话按 anchor 归属（agent_id 恒 NULL），走自己的源与自己的合并函数。
  const matterQ = useMatterAnchoredSessions(source === 'matter')
  const { sessions } = sessionsQ
  const { runs, runLogs } = runsQ
  const { reports } = reportsQ
  const { runs: progressRuns } = progressQ
  const { emails } = emailsQ
  const { sessions: matterSessions } = matterQ

  // 🔴 只看这个成员用得着的源：停用的 hook 也会带出同一份缓存里别处留下的错误。
  const activeQueries = [
    wantsTimeline && sessionsQ,
    wantsRunHistory && runsQ,
    wantsReports && reportsQ,
    source === 'progress' && progressQ,
    source === 'preprocess' && emailsQ,
    source === 'matter' && matterQ
  ].filter((query) => query !== false)
  const failedQueries = activeQueries.filter((query) => query.isError)
  const reloadFailed = (): void => {
    for (const query of failedQueries) query.refetch()
  }

  const allEntries = useMemo(
    () =>
      source === 'matter'
        ? matterSessionTimeline(matterSessions)
        : source === 'preprocess' || agentId == null
          ? []
          : mergeMemberTimeline({
              agentId,
              sessions: wantsTimeline ? sessions : [],
              runs: wantsRuns ? runs : [],
              runLogs,
              reports: wantsReports ? reports : [],
              progressRuns: source === 'progress' ? progressRuns : []
            }),
    [
      source,
      agentId,
      wantsTimeline,
      wantsRuns,
      wantsReports,
      sessions,
      matterSessions,
      runs,
      runLogs,
      reports,
      progressRuns
    ]
  )
  const entries = useMemo(
    () =>
      source === 'matter' ? allEntries : allEntries.filter((entry) => recordTab(entry) === tab),
    [source, allEntries, tab]
  )

  const rows = useMemo(
    () =>
      source === 'preprocess'
        ? emails.map((email) => emailRow(email, t))
        : entries.map((entry) => entryRow(entry, t)),
    [source, emails, entries, t]
  )

  // 选中态：picked 仍有效用它，否则回落默认（能对话 → 新会话；否则最新一条）。
  const [picked, setPicked] = useState<string | null>(initialPicked ?? null)
  useEffect(() => {
    if (picked !== null) onPicked?.(picked)
  }, [picked, onPicked])
  const isLoadingRows = rows.length === 0 && activeQueries.some((query) => query.isLoading)
  // 上次那条还没读出来时先等着，不闪一下「新对话」。
  const awaitingPicked = isLoadingRows && picked !== null && picked !== NEW_KEY
  const defaultKey = inChat && !awaitingPicked ? NEW_KEY : (rows[0]?.key ?? null)
  const effectiveKey = useMemo(() => {
    if (picked === NEW_KEY && inChat) return NEW_KEY
    if (picked != null && rows.some((r) => r.key === picked)) return picked
    // 加载更多之后，选中的会话行可能并进了它所属的那次运行。
    const mergedInto = entries.find(
      (entry) => entry.kind === 'run' && `session:${entry.run.sessionId}` === picked
    )
    return mergedInto?.key ?? defaultKey
  }, [picked, rows, entries, inChat, defaultKey])

  // 通知深链点名的那条记录：run 行（run.sessionId）与会话行（session.id）都可能是它 ——
  // 同一个 headless run 在时间线里只留其中一种形态（有 run 台账时会话行被去重掉）。
  // entries 在途时找不到就等下一次变化，不回落到默认选中项（那会让深链看起来「跳错了」）。
  const wantsPending = focusRecordKey === EARLIEST_PENDING_RECORD
  const { jobId: pendingJobId } = useEarliestPendingRun(wantsPending ? agentId : null)
  const targetKey = !wantsPending
    ? (focusRecordKey ?? null)
    : pendingJobId == null
      ? null
      : `run:${pendingJobId}`
  const focusHit = allEntries.find((entry) =>
    focusSessionId != null
      ? (entry.kind === 'run' && entry.run.sessionId === focusSessionId) ||
        (entry.kind === 'session' && entry.session.id === focusSessionId)
      : entry.key === targetKey
  )
  // 通知只知道会话 id，不知道它是用户开的对话还是一次执行。
  const otherTab =
    focusHit !== undefined && source !== 'matter' && recordTab(focusHit) !== tab
      ? recordTab(focusHit)
      : null
  useEffect(() => {
    if (otherTab !== null) onFocusTab?.(otherTab)
  }, [otherTab, onFocusTab])
  const [consumedFocusKey, setConsumedFocusKey] = useState<string | null>(null)
  const focusTarget = focusSessionId ?? focusRecordKey ?? null
  const focusReqKey =
    focusTarget !== null && focusHit && otherTab === null ? `${focusTarget}:${focusHit.key}` : null
  if (focusReqKey !== null && focusReqKey !== consumedFocusKey) {
    setConsumedFocusKey(focusReqKey)
    setPicked(focusHit!.key)
  } else if (focusTarget === null && consumedFocusKey !== null) {
    setConsumedFocusKey(null)
  }
  // 按 key 点名的记录不在已加载的页里就接着往后翻；翻完还没有，或者已经没有待批准的运行，
  // 就放弃定位。读取失败时留着目标，重试成功后再定位。
  const { hasMore, isFetching, isError: runsFailed, loadMore } = runsQ
  const searchMore =
    targetKey !== null && !focusHit && hasMore === true && !isFetching && !runsFailed
  const focusMissing =
    (wantsPending && pendingJobId === null) ||
    (targetKey !== null &&
      !focusHit &&
      !hasMore &&
      !isFetching &&
      activeQueries.every((query) => !query.isLoading && !query.isError))
  useEffect(() => {
    if (searchMore) loadMore()
    // loadMore 每次渲染都是新函数，靠 searchMore 的翻转触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchMore])
  useEffect(() => {
    if (focusTarget !== null && otherTab === null && (focusHit || focusMissing)) onFocusConsumed?.()
  }, [focusTarget, focusHit, otherTab, focusMissing, onFocusConsumed])

  // 窗口太窄、记录列被强制收起时，点把手让记录列浮在详情上面，选好一条就收回。
  const [overlay, setOverlay] = useState(false)
  const overlayOpen = forcedCollapsed && overlay

  /** 用户自己点了一条：放弃还没找到的定位目标，免得它之后把选中抢走。 */
  const pick = (key: string, byKeyboard = false): void => {
    setPicked(key)
    onPickSource?.(byKeyboard)
    if (focusTarget !== null) onFocusConsumed?.()
    if (!byKeyboard) setOverlay(false)
  }

  const effectiveCollapsed = forcedCollapsed || collapsed

  const recordKeys = [...(inChat ? [NEW_KEY] : []), ...rows.map((row) => row.key)]
  const columnRef = useRef<HTMLDivElement>(null)
  const handleRef = useRef<HTMLButtonElement>(null)
  // 点把手打开浮层时把焦点带进记录列：焦点留在把手上，Esc 就落不到记录列上。
  const focusOverlayRef = useRef(false)
  useEffect(() => {
    if (!overlayOpen || !focusOverlayRef.current) return
    focusOverlayRef.current = false
    const column = columnRef.current
    const target =
      column?.querySelector<HTMLElement>('[tabindex="0"]') ?? column?.querySelector('button')
    target?.focus({ preventScroll: true })
  }, [overlayOpen])
  const move = (offset: -1 | 1): boolean => {
    const next = recordKeys[recordKeys.indexOf(effectiveKey ?? '') + offset]
    if (next === undefined) return false
    pick(next, true)
    columnRef.current
      ?.querySelector<HTMLElement>(
        `${next === NEW_KEY ? '[data-record-new]' : `[data-record-row="${CSS.escape(next)}"]`} [data-row-main]`
      )
      ?.focus({ preventScroll: true })
    return true
  }
  const onMoveKey = (event: KeyboardEvent, offset: -1 | 1): boolean => {
    if (contactKeysYield(event.target) || !move(offset)) return false
    event.preventDefault()
    return true
  }
  useKeymapShortcut('agentsRecordDown', (event) => onMoveKey(event, 1))
  useKeymapShortcut('agentsRecordUp', (event) => onMoveKey(event, -1))
  /** 焦点在记录列里时，方向键走记录；到头也不交给成员清单。 */
  const onColumnKeyDown = (event: React.KeyboardEvent): void => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    move(event.key === 'ArrowDown' ? 1 : -1)
  }

  const loadFailedText = t(inChat ? 'agentView.historyLoadFailed' : 'team.record.loadFailed')

  const detail = ((): React.ReactElement => {
    // P4b — 新会话默认落点 = 真 composer（与主 agent 同一套运行时）。按 key 重挂：
    // 换选中项 / 换成员时会话引擎干净重建。
    if (effectiveKey === NEW_KEY)
      return (
        <TeamChatHost
          key={`team-chat:${member.key}:new`}
          member={member}
          memberTitle={memberTitle}
          sessionId={null}
          sessionRow={null}
        />
      )
    if (source === 'preprocess') {
      const email = emails.find((e) => `email:${e.internal_id}` === effectiveKey) ?? null
      if (email) return <TeamPreprocessDetail email={email} />
    } else {
      const entry = entries.find((e) => e.key === effectiveKey) ?? null
      if (entry) {
        switch (entry.kind) {
          case 'run':
            return entry.run.sessionId != null ? (
              <TeamRunTranscript
                run={entry.run}
                agentName={memberTitle}
                agent={member.cfg}
                onRun={onRun}
              />
            ) : (
              <TeamRunStatsDetail run={entry.run} />
            )
          case 'runLog':
            return (
              <TeamRunTranscript
                run={entry.runLog}
                agentName={memberTitle}
                agent={member.cfg}
                onRun={onRun}
              />
            )
          case 'session':
            // P4b — origin='team'（人以它身份开的交互会话）→ 续聊（真 composer）；
            // origin='agent'（headless run 的降级形态行）维持只读 —— untrusted trigger
            // 历史绝不给 manual 续写（P4 红线镜像，见 AgentConversation.isAgentRecord）。
            return entry.session.origin === 'team' && member.canChat ? (
              <TeamChatHost
                key={`team-chat:${member.key}:${entry.session.id}`}
                member={member}
                memberTitle={memberTitle}
                sessionId={entry.session.id}
                sessionRow={entry.session}
              />
            ) : (
              <TeamSessionDetail session={entry.session} />
            )
          case 'report':
            return <TeamReportDetail report={entry.report} />
          case 'progress':
            return <TeamProgressDetail progress={entry.progress} />
        }
      }
    }
    if (isLoadingRows)
      return (
        <div className="flex-1 px-4 py-5">
          <Skeleton rows={4} className="mx-auto max-w-[58rem]" />
        </div>
      )
    if (failedQueries.length > 0)
      return <QueryErrorState fill title={loadFailedText} onRetry={reloadFailed} />
    // 一条记录都没有：说清原因（prd「记录为空时说清原因，不能只写暂无」）。
    return (
      <div className="flex flex-1 items-center justify-center px-8 text-center">
        <p className="max-w-[26rem] text-aux text-ink-fg-2">{emptyReason()}</p>
      </div>
    )
  })()

  function emptyReason(): string {
    if (inChat) return t('agentView.emptyHistory')
    switch (source) {
      case 'runs':
      case 'runs-no-transcript':
        return t('team.record.emptyRuns')
      case 'report':
        return t('team.record.emptyReports')
      case 'progress':
        return t('team.record.emptyProgress')
      case 'preprocess':
        return t('team.record.emptyPreprocess')
      case 'matter':
        return t('team.record.emptyMatterSessions')
      default:
        return t('team.record.emptyRuns')
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-team-record-pane>
      {/* 不接对话的成员：顶部写明为什么（design §8.0 —— 否则看起来像功能缺失）。 */}
      {member.noChatReasonKey != null && (
        <div className="shrink-0 px-4 pb-2 text-aux text-ink-fg-2" data-no-chat-reason>
          {t(member.noChatReasonKey, { key: shortcutDisplay('commandPalette') ?? '' })}
        </div>
      )}
      <div className="relative flex min-h-0 flex-1">
        {effectiveCollapsed && (
          <HoverTip asChild text={t('team.record.expandList')} side="right">
            <button
              type="button"
              ref={handleRef}
              onClick={
                forcedCollapsed
                  ? () => {
                      focusOverlayRef.current = true
                      setOverlay(true)
                    }
                  : onToggleCollapsed
              }
              aria-label={t('team.record.expandList')}
              aria-expanded={forcedCollapsed ? overlayOpen : false}
              className="flex shrink-0 items-center justify-center border-r border-[var(--hairline)] text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
              style={{ width: HANDLE_WIDTH }}
              data-record-col-handle
            >
              <ChevronRight size={14} aria-hidden />
            </button>
          </HoverTip>
        )}
        {overlayOpen && (
          <div
            aria-hidden
            className="absolute inset-0 z-10"
            onMouseDown={() => setOverlay(false)}
            data-record-col-backdrop
          />
        )}
        {(!effectiveCollapsed || overlayOpen) && (
          <div
            className={cn(
              'flex h-full shrink-0 flex-col border-r border-[var(--hairline)]',
              overlayOpen &&
                'absolute inset-y-0 left-0 z-20 bg-ink-1 [box-shadow:var(--pop-shadow)]'
            )}
            style={{ width: RECORD_COL_WIDTH }}
            data-record-col={overlayOpen ? 'overlay' : 'docked'}
            ref={columnRef}
            onKeyDown={(event) => {
              if (overlayOpen && event.key === 'Escape' && !event.defaultPrevented) {
                event.preventDefault()
                setOverlay(false)
                handleRef.current?.focus()
                return
              }
              onColumnKeyDown(event)
            }}
          >
            <div className="flex shrink-0 items-center gap-1 pb-1 pl-4 pr-2">
              <h3 className="min-w-0 flex-1 truncate text-aux text-ink-fg-2">
                {t(
                  tab === 'record' && source !== 'matter'
                    ? 'team.record.listTitle'
                    : memberTabKey(member, tab)
                )}
              </h3>
              <HoverTip asChild text={t('team.record.collapseList')} side="bottom">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={
                    overlayOpen
                      ? () => {
                          // 浮层收回后这颗按钮跟着卸载，焦点不交出去就掉到 body 上。
                          setOverlay(false)
                          handleRef.current?.focus()
                        }
                      : onToggleCollapsed
                  }
                  aria-label={t('team.record.collapseList')}
                  className="w-7 shrink-0 px-0 text-ink-fg-2"
                >
                  <ChevronLeft aria-hidden />
                </Button>
              </HoverTip>
            </div>
            <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-1 pb-2">
              {inChat && (
                <ListRow
                  data-record-new
                  leading={<MessageSquarePlusIcon size={16} />}
                  title={t('team.record.new')}
                  selected={effectiveKey === NEW_KEY}
                  onOpen={() => pick(NEW_KEY)}
                  buttonProps={{
                    tabIndex: effectiveKey === NEW_KEY || effectiveKey === null ? 0 : -1
                  }}
                />
              )}
              {failedQueries.length > 0 && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center gap-x-2 px-4 py-2.5 text-aux text-ink-fg-2"
                  data-record-load-failed
                >
                  {loadFailedText}
                  <button
                    type="button"
                    onClick={reloadFailed}
                    className="font-medium text-ink-fg underline-offset-2 hover:underline"
                  >
                    {t('common.reload')}
                  </button>
                </div>
              )}
              {isLoadingRows ? (
                <div role="status" aria-label={t('agents.reports.loading')} data-record-skeleton>
                  {[0, 1, 2, 3].map((i) => (
                    <Skeleton key={i} rows={2} className="px-4 py-2.5" />
                  ))}
                </div>
              ) : rows.length === 0 ? (
                // 「执行」档的原因写在右边，这里不重复。
                inChat && failedQueries.length === 0 ? (
                  <p className="px-4 py-2.5 text-aux text-ink-fg-2">{emptyReason()}</p>
                ) : null
              ) : (
                <>
                  {rows.map((row) => (
                    <RecordRowItem
                      key={row.key}
                      row={row}
                      selected={row.key === effectiveKey}
                      onSelect={() => pick(row.key)}
                    />
                  ))}
                  {wantsRunHistory && hasMore && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={loadMore}
                      pending={runsQ.isLoadingMore}
                      pendingLabel={t('agents.custom.runs.loadMoreLoading')}
                      data-record-load-more
                      className="ml-1.5 mt-1 text-ink-fg-2"
                    >
                      {t('agents.custom.runs.loadMore')}
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>
        )}
        {detail}
      </div>
    </div>
  )
}
