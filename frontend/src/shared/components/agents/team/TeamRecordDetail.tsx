// 记录面右侧详情：随选中项类型变（design §8.1）。每一种都是同一个次序：标题和动作 → 怎么触发的、
// 什么时候、什么状态 → 正文 → 用时、步数、Token。
//
//   run(有 session)  → transcript（思考/工具/输出，完整触发指令默认收起）
//   run(无 session)  → 统计摘要（async_jobs 行没留下 session 时的降级；08-31 起联系人画像
//                      不再走这一支，它的记录改落 agent_run_log → runLog 分支）
//   runLog           → transcript（agent_run_step 合成，见下方 TeamRunTranscript 头注）
//   session          → 只读 transcript（仅 origin='agent' 降级形态行；origin='team' 的
//                      交互会话在 TeamRecordPane 分流到 TeamChatHost 真 composer 续聊，P4b）
//   report           → 报告本身即记录，无过程 transcript
//   progress         → 项目周报：触发（邮件）→ 结果计数 → 失败处置说明
//   preprocess       → 单封邮件的分类结果
//
// 🔴 执行详情**永远是对话形态**不是日志块 —— transcript 渲染器与会话共用
// （AgentThread readOnly / ReadOnlyTranscript），差别只在第一条消息是谁发的。

import { useMemo, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'

import type {
  AgentRunHistoryItem,
  AgentRunLogItem,
  AgentRunState,
  ChatMessage,
  ChatSessionListItem,
  EnrichedEmailMeta,
  ProjectProgressRunItem,
  ReportAgentConfig,
  ReportListItem
} from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { cn } from '@shared/lib/cn'
import { formatDuration } from '@shared/format'
import { qk } from '@shared/lib/queryKeys'
import { isRunLogItem } from '@shared/lib/agentRunItems'
import { actionTypeLabel, categoryLabel, mailActionLabel } from '@shared/lib/ai_labels'
import { runErrorDetails, runErrorText } from '@shared/lib/runErrorText'
import { asWriteError } from '@shared/lib/ipcErrors'
import { toastFailure } from '@shared/lib/toastFailure'
import { navigateToReport } from '@shared/navigation/registry'
import { useActiveEmail } from '@shared/state/active-email'
import { toastSuccess } from '@shared/state/toast'
import { AiSdkRuntimeProvider } from '@shared/assistant/runtime/AiSdkRuntimeProvider'
import { resolveAiGatewayBaseUrl } from '@shared/assistant/runtime/flags'
import { ReadOnlyTranscript } from '@shared/assistant/ReadOnlyTranscript'
import { chatMessageToUIMessage } from '@shared/assistant/uiMessage'

import { ErrorBoundary } from '@shared/components/ErrorBoundary'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { CopyDetailsButton, QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { ExternalLink, RotateCcwIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { CollapseChevron } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { StatusText } from '@shared/components/ui/StatusText'

import { AgentThread } from '../AgentThread'
import { InRecordApprovalPanel } from '../AgentRecordView'
import { RUN_STATE_VISUAL, RUN_TEXT_TONE } from '../custom-agent/runStateVisual'
import { reportFullTime, reportRecordTitle, reportTimeText } from '../reportName'
import { RunTriggerLine } from '../runRecordBlocks'
import { BlockRenderer } from '../BlockRenderer'
import { TechnicalDetails } from '../TechnicalDetails'
import { EmailSourcePanel } from '../EmailSourcePanel'
import { FIXED_RENDER, scrollToEmail, type RenderCtx, type ReportEmailItemForPanel } from '../lib'
import { useReport, useRunLogSteps } from '../hooks'
import { canRunNow, runNeedsEnable } from '../agentRun'
import { navigateToAgentSettingsField } from '../navigation'
import { useRunNowWithFeedback, type StartOptions } from '../useRunNowWithFeedback'
import { runStepsToUIMessages, splitRunTranscript } from './runTranscript'
import { epochMs, isoMs, PROGRESS_STATUS_KEYS } from './teamTimeline'

// 08-31 dogfood — 执行详情面板在宽窗口下能到 ~1500px，44rem 的默认消息列两侧各空 ~400px
// （owner 观感「太靠右」，实为对称居中的窄列）。这一处放宽，其余 chat 视图不动。
const TEAM_THREAD_MAX_WIDTH = 'min(58rem, 100%)'

const COLUMN = { ['--thread-max-width' as string]: TEAM_THREAD_MAX_WIDTH }

function fmtDuration(seconds: number | null | undefined, locale: string): string | null {
  if (seconds == null || seconds < 0) return null
  return formatDuration(seconds, locale)
}

/** 标题和动作。和下面的正文同宽，滚动时留在原处。 */
function DetailHeader({ title, right }: { title: string; right?: ReactNode }): React.ReactElement {
  return (
    <div className="shrink-0 px-4 pb-1 pt-4">
      <div
        className="mx-auto flex w-full items-start gap-2"
        style={{ maxWidth: TEAM_THREAD_MAX_WIDTH }}
      >
        <h3
          className="line-clamp-3 min-w-0 flex-1 py-0.5 text-lead font-semibold text-ink-fg [overflow-wrap:anywhere]"
          title={title}
        >
          {title}
        </h3>
        {right}
      </div>
    </div>
  )
}

/** 没有消息流的正文。 */
function DetailBody({ children }: { children: ReactNode }): React.ReactElement {
  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-1" style={COLUMN}>
      {children}
    </div>
  )
}

/** 消息列里不是消息的一段。 */
function Block({
  children,
  className
}: {
  children: ReactNode
  className?: string
}): React.ReactElement {
  return (
    <div className={cn('mx-auto mb-5 w-full max-w-[var(--thread-max-width)]', className)}>
      {children}
    </div>
  )
}

function RunStateText({ state }: { state: AgentRunState }): React.ReactElement {
  const { t } = useTranslation()
  const { labelKey, status } = RUN_STATE_VISUAL[state]
  return <StatusText tone={RUN_TEXT_TONE[status]}>{t(labelKey)}</StatusText>
}

/** 用时、模型、Token 这些数，放在最后。空的不列，一项都没有就整段不出。 */
function Facts({
  items
}: {
  items: readonly (readonly [label: string, value: ReactNode])[]
}): React.ReactElement | null {
  const shown = items.filter(([, value]) => value != null && value !== '')
  if (shown.length === 0) return null
  return (
    <Block>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-aux">
        {shown.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-ink-fg-2">{label}</dt>
            <dd className="tabular-nums text-ink-fg-1 [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
    </Block>
  )
}

function tokenTotal(tokens: AgentRunHistoryItem['tokens']): string | null {
  if (tokens == null) return null
  let sum = 0
  for (const v of Object.values(tokens)) if (typeof v === 'number') sum += v
  return sum > 0 ? sum.toLocaleString() : null
}

function OpenReportButton({
  reportId,
  ...props
}: { reportId: string } & React.HTMLAttributes<HTMLButtonElement>): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="shrink-0"
      onClick={() => navigateToReport(navigate, reportId)}
      {...props}
    >
      <ExternalLink />
      {t('team.detail.report.open')}
    </Button>
  )
}

/** 对话还在读取：一条提问加一段回复的骨架。 */
function TranscriptSkeleton(): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div
      role="status"
      aria-label={t('agents.reports.loading')}
      className="min-h-0 flex-1 overflow-hidden px-4 py-5"
      data-transcript-skeleton
    >
      <div className="mx-auto w-full" style={{ maxWidth: TEAM_THREAD_MAX_WIDTH }}>
        <Skeleton rows={2} width="1/2" className="mb-6 ml-auto flex flex-col items-end" />
        <Skeleton rows={4} />
      </div>
    </div>
  )
}

function useSessionMessages(sessionId: number | null): {
  messages: ChatMessage[]
  isLoading: boolean
  isError: boolean
  refetch: () => void
} {
  const api = useMailApi()
  const q = useQuery({
    queryKey: qk.chat.messages(sessionId ?? -1),
    queryFn: () => api.chat.listMessages(sessionId as number),
    enabled: sessionId != null,
    staleTime: 10_000
  })
  return {
    messages: q.data ?? [],
    isLoading: q.isLoading,
    isError: q.isLoadingError,
    refetch: () => void q.refetch()
  }
}

// ─── run → transcript ───────────────────────────────────────────────────────
//
// 一个组件吃两种台账（08-31）：
//   • gateway headless run（有 session）→ ai_chat_messages → chatMessageToUIMessage
//   • agent_run_log（报告 / 画像 / 项目周报，无 session）→ agent_run_step → runStepsToUIMessages
// 🔴 两条路合成的都是 `UIMessage[]`，往下共用同一个渲染器 —— 不为「不走 gateway 的成员」
// 造第二套日志式详情（design §8.1「执行详情也是 transcript」）。
export function TeamRunTranscript({
  run,
  agentName,
  agent = null,
  onRun = (run) => run()
}: {
  run: AgentRunHistoryItem | AgentRunLogItem
  agentName: string
  /** 这条记录所属成员的配置；有了它，失败的记录才能就地「再运行一次」。 */
  agent?: ReportAgentConfig | null
  /** 「再运行一次」由外层发起：开始后要切到新的这一次。 */
  onRun?: (run: (opts?: StartOptions) => void) => void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const qc = useQueryClient()
  // 两种台账在这一处归一，下面不再第二次判 kind。唯一的形状差是时间：run_log 的
  // createdAt 是 ISO 字符串，async_jobs run 行是 epoch 数（isoMs / epochMs 各管一侧）。
  const view = isRunLogItem(run)
    ? {
        sessionId: null,
        runLogId: run.runLogId,
        state: run.state,
        startedMs: isoMs(run.createdAt),
        durationSeconds: run.durationSeconds ?? null,
        key: `runlog:${run.runLogId}`,
        triggerKind: run.triggerKind,
        firedAtIso: run.triggerFiredAtIso,
        triggerDetail: run.triggerDetail,
        reportId: run.reportId ?? null
      }
    : {
        sessionId: run.sessionId ?? null,
        runLogId: null,
        state: run.state,
        startedMs: epochMs(run.createdAt),
        durationSeconds: run.durationSeconds ?? null,
        key: `job:${run.jobId}`,
        triggerKind: run.triggerKind,
        firedAtIso: run.triggerFiredAtIso,
        triggerDetail: null,
        reportId: null
      }
  // 🔴 两个数据源都恒调 hook，靠 enabled（null id）门控发不发请求——不条件调 hook。
  const messagesQ = useSessionMessages(view.sessionId)
  const stepsQ = useRunLogSteps(view.runLogId)
  const { messages } = messagesQ
  const { steps } = stepsQ
  const split = useMemo(() => splitRunTranscript(messages), [messages])
  const isLog = view.runLogId != null
  const initialMessages = useMemo(
    () => (isLog ? runStepsToUIMessages(steps) : split.rest.map(chatMessageToUIMessage)),
    [isLog, steps, split.rest]
  )
  const hasOutput = initialMessages.length > 0
  const gatewayBaseUrl = useMemo(() => resolveAiGatewayBaseUrl() ?? '', [])
  const duration = fmtDuration(view.durationSeconds, i18n.language)
  const transcriptQ = isLog ? stepsQ : messagesQ
  // 产物入口：这次执行的 report 行已被记录列去重掉（teamTimeline），报告只能从这里进。
  const reportId = view.reportId

  const triggerLine = (
    <>
      <RunTriggerLine
        triggerKind={view.triggerKind}
        firedAt={view.firedAtIso ?? view.startedMs}
        detail={view.triggerDetail}
        status={<RunStateText state={view.state} />}
        prompt={split.seedPrompt}
      />
      {agent?.type === 'contact_governance' && <GovernanceNote />}
    </>
  )
  const failure = view.state === 'failed' && run.error && (
    <RunFailureNote
      text={t(hasOutput ? 'team.record.failedPartway' : 'team.record.noOutputError', {
        error: runErrorText(run.error, t)
      })}
      details={runErrorDetails(run)}
      agent={agent}
      error={run.error}
    />
  )
  const facts = (
    <Facts
      items={[
        [t('team.detail.duration'), duration],
        ...(isRunLogItem(run)
          ? []
          : ([
              [t('team.detail.steps'), run.steps],
              [t('team.detail.tokens'), tokenTotal(run.tokens)]
            ] as const))
      ]}
    />
  )
  const onDecided = (): void => {
    void qc.invalidateQueries({ queryKey: qk.agentRuns.all() })
    void qc.invalidateQueries({ queryKey: qk.chat.messages(view.sessionId ?? -1) })
  }
  // 报告全文的溯源面板：absolute inset-0 铺满最近的定位祖先 → 必须挂在详情面根上，
  // 不能留在折叠块里（那样只会盖住折叠块自己那一小格）。
  const [sourceEmail, setSourceEmail] = useState<ReportEmailItemForPanel | null>(null)
  const reportBlock = reportId != null && (
    <RunReportFullBlock reportId={reportId} onOpenEmail={setSourceEmail} />
  )

  return (
    // 🔴 min-w-0 必须在：作为记录面横排 row 的 flex item，缺了它，里面超长不换行的内容会把
    // 整个详情面撑得比窗口还宽（09-01 dogfood：消息列右缘被窗口硬裁，里层的 min-w-0 救不了）。
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col" data-team-run-detail={view.key}>
      <DetailHeader
        title={run.summary?.trim() || t('team.record.runUntitled')}
        right={
          <>
            {reportId != null && (
              <HoverTip asChild text={t('team.detail.report.openFromRun')}>
                <OpenReportButton reportId={reportId} data-run-open-report={reportId} />
              </HoverTip>
            )}
            {view.state === 'failed' && <RunAgainButton agent={agent} onRun={onRun} />}
          </>
        }
      />
      {transcriptQ.isLoading ? (
        <TranscriptSkeleton />
      ) : transcriptQ.isError ? (
        <QueryErrorState
          fill
          title={t('team.record.transcriptLoadFailed')}
          onRetry={transcriptQ.refetch}
        />
      ) : !hasOutput ? (
        // run 未产生任何回复（失败/取消）——不挂 AgentThread（其空态是「新对话」欢迎屏）。
        <DetailBody>
          {triggerLine}
          {failure || (
            <Block className="text-aux text-ink-fg-2">
              {run.error
                ? t('team.record.noOutputError', { error: runErrorText(run.error, t) })
                : t('team.record.noOutput')}
            </Block>
          )}
          {reportBlock}
          {facts}
        </DetailBody>
      ) : (
        <AiSdkRuntimeProvider
          key={`team-run:${view.key}`}
          gatewayBaseUrl={gatewayBaseUrl}
          sessionId={null}
          initialMessages={initialMessages}
        >
          <AgentThread
            readOnly
            maxWidth={TEAM_THREAD_MAX_WIDTH}
            headerSlot={
              <>
                {triggerLine}
                {failure}
              </>
            }
            pendingSlot={
              <>
                <Block className="empty:hidden">
                  <InRecordApprovalPanel
                    sessionId={view.sessionId}
                    runState={view.state}
                    agentName={agentName}
                    onDecided={onDecided}
                  />
                </Block>
                {reportBlock}
                {facts}
              </>
            }
          />
        </AiSdkRuntimeProvider>
      )}
      <EmailSourcePanel email={sourceEmail} onClose={() => setSourceEmail(null)} />
    </div>
  )
}

/** 通讯录治理的产出不在这里，在通讯录里等确认。 */
function GovernanceNote(): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  return (
    <Block className="flex items-center gap-2 text-aux text-ink-fg-2">
      <span className="min-w-0 flex-1">{t('team.detail.governance.note')}</span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="shrink-0"
        onClick={() => void navigate({ to: '/contacts' })}
      >
        {t('team.detail.governance.open')}
      </Button>
    </Block>
  )
}

/** 失败的原因。超时类的失败再给一个直达「单次运行时限」的入口。 */
function RunFailureNote({
  text,
  details,
  agent,
  error
}: {
  text: string
  details: string
  agent: ReportAgentConfig | null
  error: string
}): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const code = /^E_[A-Z0-9_]+/.exec(error)?.[0]
  const timedOut =
    agent?.type === 'custom' && (code === 'E_RUN_TIMEOUT' || code === 'E_BUDGET_TIME')
  return (
    <Block className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <StatusText tone="fail" className="items-start [&>span:last-child]:whitespace-normal">
        {text}
      </StatusText>
      {timedOut && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => navigateToAgentSettingsField(navigate, agent.id, 'maxRunSeconds')}
        >
          {t('team.record.adjustTimeLimit')}
        </Button>
      )}
      <CopyDetailsButton details={details} />
    </Block>
  )
}

/** 失败的记录就地再运行一次。和顶部条的「立即运行」同一个判断（canRunNow）：报告和定时的自定义
 *  Agent 才有；已停用的自定义 Agent 显示但置灰并说明原因，不替用户启用。 */
function RunAgainButton({
  agent,
  onRun
}: {
  agent: ReportAgentConfig | null
  onRun: (run: (opts?: StartOptions) => void) => void
}): React.ReactElement | null {
  const { t } = useTranslation()
  const { start, isRunning } = useRunNowWithFeedback(agent)
  if (agent !== null && canRunNow(agent))
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="shrink-0"
        pending={isRunning}
        onClick={() => onRun(start)}
        data-run-again
      >
        <RotateCcwIcon />
        {t('team.record.runAgain')}
      </Button>
    )
  if (!runNeedsEnable(agent)) return null
  return (
    <HoverTip asChild text={t('team.record.runAgainNeedsEnable')}>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-disabled
        className="shrink-0 cursor-not-allowed opacity-50"
        data-run-again
      >
        <RotateCcwIcon />
        {t('team.record.runAgain')}
      </Button>
    </HoverTip>
  )
}

// ─── 报告全文（run 详情内嵌，默认折叠） ─────────────────────────────────────
// 08-31 dogfood：日报 / 周报的 run 有完整 transcript，但 `out` 步骤只有 headline，看全文
// 得跳去报告页。这里把报告本体收进流末尾的折叠块 —— 渲染器直接复用报告页那一套
// （BlockRenderer + FIXED_RENDER + EmailSourcePanel），不改它们的导出。
// 🔴 展开才拉数据（`useReport(null)` 的 query 是 disabled 的）：记录列每选一条 run 都挂
// 这个块，默认折叠时不该为此多一次 report:get。
function RunReportFullBlock({
  reportId,
  onOpenEmail
}: {
  reportId: string
  onOpenEmail: (email: ReportEmailItemForPanel) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const { report, isLoading, isError, refetch } = useReport(open ? reportId : null)
  const ctx: RenderCtx = useMemo(
    () => ({ ...FIXED_RENDER, onOpenEmail, onJump: (id: number) => scrollToEmail(id) }),
    [onOpenEmail]
  )
  return (
    <div
      className="mx-auto mb-5 w-full max-w-[var(--thread-max-width)]"
      data-run-report-full={reportId}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex min-w-0 items-center gap-1.5 rounded-[var(--r-small)] text-left text-aux text-ink-fg-1 transition-colors duration-fast hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/60"
      >
        <CollapseChevron expanded={open} />
        {t('team.detail.report.fullText')}
      </button>
      {open && (
        <div className="pt-3">
          {isLoading ? (
            <Skeleton rows={4} />
          ) : isError ? (
            <QueryErrorState title={t('agents.reports.contentLoadFailed')} onRetry={refetch} />
          ) : report?.doc ? (
            // 块是 LLM 生成的：一个畸形块不该把整个执行详情打白（报告页同款兜底）。
            <ErrorBoundary
              label="team-run-report-blocks"
              resetKeys={[reportId]}
              fallback={() => (
                <div className="text-aux text-fail">{t('agents.reports.renderError')}</div>
              )}
            >
              <BlockRenderer blocks={report.doc.blocks} ctx={ctx} />
            </ErrorBoundary>
          ) : (
            <div className="text-aux text-ink-fg-2">{t('agents.reports.none')}</div>
          )}
        </div>
      )}
    </div>
  )
}

// ─── run（无 session）→ 统计摘要（async_jobs 行的降级形态） ─────────────────
// 08-31 起联系人画像的记录走 agent_run_log（有 transcript），不再落这里；剩下的到达者
// 是「async_jobs 行但 result_json 没留下 sessionId」的 run（如通讯录治理的老行）。
export function TeamRunStatsDetail({ run }: { run: AgentRunHistoryItem }): React.ReactElement {
  const { t, i18n } = useTranslation()
  const summary = run.summary?.trim()
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-team-run-stats={run.jobId}>
      <DetailHeader title={summary || t('team.record.runUntitled')} />
      <DetailBody>
        <RunTriggerLine
          triggerKind={run.triggerKind}
          firedAt={run.triggerFiredAtIso ?? epochMs(run.createdAt)}
          status={<RunStateText state={run.state} />}
        />
        {summary && (
          <Block>
            <p className="text-body text-ink-fg">{summary}</p>
          </Block>
        )}
        {run.error && (
          <Block className="flex items-start gap-2">
            <StatusText tone="fail" className="items-start [&>span:last-child]:whitespace-normal">
              {runErrorText(run.error, t)}
              {/* #78 — 上游给的原因原文（码之外的那一层），有才显示。 */}
              {run.errorMessage && (
                <span className="mt-0.5 block font-mono text-meta text-ink-fg-2 [overflow-wrap:anywhere]">
                  {run.errorMessage}
                </span>
              )}
            </StatusText>
            <CopyDetailsButton details={runErrorDetails(run)} />
          </Block>
        )}
        <Block className="text-aux text-ink-fg-2">
          {t(
            run.state === 'skipped' ? 'agents.custom.runs.skippedHint' : 'team.detail.noTranscript'
          )}
        </Block>
        <Facts
          items={[
            [t('team.detail.duration'), fmtDuration(run.durationSeconds, i18n.language)],
            [t('team.detail.steps'), run.steps],
            [t('team.detail.tokens'), tokenTotal(run.tokens)]
          ]}
        />
      </DetailBody>
    </div>
  )
}

// ─── session → 只读 transcript ──────────────────────────────────────────────
// P4b 起只装 origin='agent' 的降级形态行（headless run 未接上台账时的会话条目）——
// untrusted trigger 历史恒只读、无 composer。origin='team' 的交互会话不进这里
//（TeamRecordPane 分流到 TeamChatHost 真 composer 续聊）。
export function TeamSessionDetail({
  session
}: {
  session: ChatSessionListItem
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const { messages, isLoading, isError, refetch } = useSessionMessages(session.id)
  const title =
    session.title?.trim() ||
    session.email_subject?.trim() ||
    session.first_user_message?.trim() ||
    t('sessions.untitled')
  const updatedAt = epochMs(session.updated_at)
  return (
    // min-w-0 同 TeamRunTranscript 根：防长内容把详情面撑出窗口。
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-team-session-detail={session.id}>
      <DetailHeader
        title={title}
        right={
          <span
            className="shrink-0 py-1 text-aux tabular-nums text-ink-fg-2"
            title={reportFullTime(updatedAt, i18n?.language)}
          >
            {reportTimeText(updatedAt, t)}
          </span>
        }
      />
      {isLoading ? (
        <TranscriptSkeleton />
      ) : isError ? (
        <QueryErrorState fill title={t('team.record.transcriptLoadFailed')} onRetry={refetch} />
      ) : messages.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-aux text-ink-fg-2">
          {t('agents.chats.emptyTranscript')}
        </div>
      ) : (
        <ReadOnlyTranscript messages={messages} sessionKey={session.id} />
      )}
    </div>
  )
}

// ─── report：没有过程，只有结果和怎么来的 ──────────────────────────────────
export function TeamReportDetail({ report }: { report: ReportListItem }): React.ReactElement {
  const { t, i18n } = useTranslation()
  const generatedAt = epochMs(report.generated_at ?? report.created_at)
  const createdAt = epochMs(report.created_at)
  const duration =
    report.generated_at != null && report.created_at != null && generatedAt > createdAt
      ? fmtDuration((generatedAt - createdAt) / 1000, i18n.language)
      : null
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-team-report-detail={report.id}>
      <DetailHeader
        title={reportRecordTitle(report, t)}
        right={<OpenReportButton reportId={report.id} />}
      />
      <DetailBody>
        <Block className="flex flex-wrap items-center gap-x-1.5 text-aux text-ink-fg-2">
          <span>
            {t('team.detail.report.triggerBody', {
              cadence: t(`agents.cadence.${report.cadence}`),
              date: report.report_date
            })}
          </span>
          {generatedAt > 0 && (
            <>
              <span aria-hidden>·</span>
              <span className="tabular-nums" title={reportFullTime(generatedAt, i18n.language)}>
                {reportTimeText(generatedAt, t)}
              </span>
            </>
          )}
          <span aria-hidden>·</span>
          <StatusText tone={report.status === 'failed' ? 'fail' : 'neutral'}>
            {t(`agents.status.${report.status}`)}
          </StatusText>
        </Block>
        {report.error && (
          // 已生成但带错误：AI 摘要没写出来，退回了基础统计。
          <Block className="text-aux">
            <p className={report.status === 'failed' ? 'text-fail' : 'text-ink-fg-2'}>
              {t(
                report.status === 'failed' ? 'agents.reports.failedHint' : 'agents.reports.degraded'
              )}
            </p>
            <TechnicalDetails raw={report.error} className="mt-1.5" />
          </Block>
        )}
        <Facts
          items={[
            [t('team.detail.duration'), duration],
            [t('team.detail.model'), report.model],
            [
              t('team.detail.tokens'),
              report.input_tokens != null && report.output_tokens != null
                ? t('team.detail.tokensInOut', {
                    input: report.input_tokens,
                    output: report.output_tokens
                  })
                : null
            ]
          ]}
        />
      </DetailBody>
    </div>
  )
}

// ─── progress → 项目周报（不走 AI：触发 → 结果计数，天然无思考块） ──────────
export function TeamProgressDetail({
  progress
}: {
  progress: ProjectProgressRunItem
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const failed = progress.status === 'failed'
  const duration =
    progress.startedAt != null && progress.completedAt != null
      ? fmtDuration(
          epochMs(progress.completedAt) / 1000 - epochMs(progress.startedAt) / 1000,
          i18n.language
        )
      : null
  const statusKey = PROGRESS_STATUS_KEYS[progress.status]
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      data-team-progress-detail={progress.internalId}
    >
      <DetailHeader
        title={
          progress.subject?.trim() ||
          progress.weekTag?.trim() ||
          progress.filename?.trim() ||
          t('team.record.runUntitled')
        }
      />
      <DetailBody>
        <RunTriggerLine
          triggerKind="email_filter"
          firedAt={epochMs(progress.startedAt)}
          status={
            <StatusText tone={failed ? 'fail' : 'neutral'}>
              {statusKey != null ? t(statusKey) : progress.status}
            </StatusText>
          }
        />
        {progress.projectsTotal != null && (
          <Block className="text-body text-ink-fg">
            {t('team.detail.progress.counts', {
              total: progress.projectsTotal ?? 0,
              created: progress.projectsCreated ?? 0,
              updated: progress.projectsUpdated ?? 0,
              failed: progress.projectsFailed ?? 0
            })}
          </Block>
        )}
        {failed && (
          <Block className="text-aux text-ink-fg-2">
            {/* prd：失败案例写出为什么这么处置，不是只写「失败」。 */}
            <p>{t('team.detail.progress.failNote')}</p>
            {progress.error && <TechnicalDetails raw={progress.error} className="mt-1.5" />}
          </Block>
        )}
        <Facts items={[[t('team.detail.duration'), duration]]} />
      </DetailBody>
    </div>
  )
}

// ─── preprocess 的 labels_json 取值器 ───────────────────────────────────────
//
// 🔴 `labels_raw` 是 llm_processing.labels_json 原样解析的 dict，**运行时不保证形状**：
// 老邮件缺字段、降级路径只写半份、8000 字符截断都会出现在生产库里（实测最少的一行只有
// action_type / priority / ai_summary / category 四个键）。所以这三个取值器一律「拿不到
// 就当没有」，空的节整节不渲染 —— 绝不让 undefined 漏进 DOM。
type Labels = Record<string, unknown> | null | undefined

function labelText(raw: Labels, key: string): string | null {
  const v = raw?.[key]
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null
}

/** `key_points` 是 `\n` 分隔的**一段文本**（不是数组，schema.py:153 + 生产库实测）。行首的
 *  `•` / `-` / `1.` 是模型自己带的项目符号，剥掉后由列表统一渲染，免得叠成「• •」。 */
function labelLines(raw: Labels, key: string): string[] {
  const text = labelText(raw, key)
  if (text == null) return []
  return text
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*•·]|\d+[.)])\s*/, '').trim())
    .filter((line) => line !== '')
}

/** `mail_actions` 是字符串数组（enum 标签）。非数组 / 非字符串项一律丢。 */
function labelChips(raw: Labels, key: string): string[] {
  const v = raw?.[key]
  if (!Array.isArray(v)) return []
  const out: string[] = []
  for (const item of v) if (typeof item === 'string' && item.trim() !== '') out.push(item.trim())
  return out
}

/** `recommended_actions` 是对象数组 `{id,title,detail?,confidence}`。只认带 title 的条目 ——
 *  id 是给灵动岛按钮用的机器值，不是给人读的。 */
function labelActions(raw: Labels, key: string): { title: string; detail: string | null }[] {
  const v = raw?.[key]
  if (!Array.isArray(v)) return []
  const out: { title: string; detail: string | null }[] = []
  for (const item of v) {
    if (item == null || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const title = typeof rec.title === 'string' ? rec.title.trim() : ''
    if (title === '') continue
    const detail =
      typeof rec.detail === 'string' && rec.detail.trim() !== '' ? rec.detail.trim() : null
    out.push({ title, detail })
  }
  return out
}

/** labels 一节：小标题 + 正文。 */
function LabelSection({
  title,
  children
}: {
  title: string
  children: ReactNode
}): React.ReactElement {
  return (
    <section>
      <h4 className="mb-1 text-aux font-medium text-ink-fg-2">{title}</h4>
      {children}
    </section>
  )
}

/** 重新分析这一封。会真的调用一次模型。 */
function useRetryPreprocess(internalId: number): { retry: () => void; retrying: boolean } {
  const { t } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()
  const { mutate, isPending } = useMutation({
    mutationFn: () => api.llm.run(internalId, { force: true }),
    onSuccess: () => {
      toastSuccess(t('toolbarToast.llmOk'))
      // 备好的回复内容是按旧建议生成的。
      qc.removeQueries({ queryKey: qk.compose.plan(internalId), type: 'inactive' })
    },
    onError: (error) =>
      toastFailure({
        title: t('toolbarToast.llmFailGeneric'),
        error,
        t,
        // 邮件就在列表里，后端的「没找到」指的是它在 Notion 里还没有页面。
        detail:
          asWriteError(error).code === 'E_NOT_FOUND'
            ? t('toolbarToast.llmFailNotSynced')
            : undefined
      }),
    // 失败也会改写分析状态。等重拉完才算结束，按钮不会在旧状态上闪一下。
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: qk.email.ai(internalId) }),
        qc.invalidateQueries({ queryKey: qk.team.preprocessAll() })
      ])
  })
  return { retry: () => mutate(), retrying: isPending }
}

// ─── preprocess → 单封邮件的一次执行（触发 → 分类输出 → 耗时 → 错误） ───────
//
// 🔴 **不造 session、不造「一次预处理批」**：llm_processing 是 per-邮件一行，逐封记录
// 本身就是一次执行（r10 §3.4）。所以这里不走 transcript 合成，直接摆那一行的字段。
export function TeamPreprocessDetail({ email }: { email: EnrichedEmailMeta }): React.ReactElement {
  const { t, i18n } = useTranslation()
  const api = useMailApi()
  const navigate = useNavigate()
  const { retry, retrying } = useRetryPreprocess(email.internal_id)
  const aiQ = useQuery({
    queryKey: qk.email.ai(email.internal_id),
    queryFn: () => api.email.aiFields(email.internal_id),
    staleTime: 30_000
  })
  const ai = aiQ.data ?? null
  // 列表行的 llm_status 先用（详情还在飞时也能定调），到货后以详情为准。
  const status = ai?.llm_status ?? email.llm_status ?? null
  const failed = status === 'failed'
  const latency =
    ai?.latency_ms != null ? formatDuration(ai.latency_ms / 1000, i18n.language, 1) : null
  const raw = ai?.labels_raw
  const summary = labelText(raw, 'ai_summary')
  const urgencyReason = labelText(raw, 'urgency_reason')
  const keyPoints = labelLines(raw, 'key_points')
  const mailActions = labelChips(raw, 'mail_actions')
  const recommended = labelActions(raw, 'recommended_actions')
  const replySuggestion = labelText(raw, 'reply_suggestion_md')
  const hasLabels =
    summary != null ||
    urgencyReason != null ||
    keyPoints.length > 0 ||
    mailActions.length > 0 ||
    recommended.length > 0 ||
    replySuggestion != null
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      data-team-preprocess-detail={email.internal_id}
    >
      <DetailHeader
        title={email.subject || String(email.internal_id)}
        right={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0"
            onClick={() => {
              useActiveEmail.getState().setActive(email.internal_id, { navTarget: true })
              void navigate({ to: '/' })
            }}
          >
            <ExternalLink />
            {t('team.preprocess.openEmail')}
          </Button>
        }
      />
      <DetailBody>
        <RunTriggerLine
          triggerKind="email_filter"
          firedAt={email.date_received}
          status={
            <StatusText tone={failed ? 'fail' : 'neutral'}>
              {t(
                failed
                  ? 'team.preprocess.failed'
                  : status === 'pending'
                    ? RUN_STATE_VISUAL.running.labelKey
                    : 'team.preprocess.classified'
              )}
            </StatusText>
          }
        />
        {failed && (
          <Block className="text-aux text-ink-fg-2">
            {/* prd：失败案例写出为什么这么处置，不是只写「失败」。 */}
            <p>{t('team.preprocess.failNote')}</p>
            {ai?.last_error && <TechnicalDetails raw={ai.last_error} className="mt-1.5" />}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-2.5"
              pending={retrying}
              onClick={retry}
              data-preprocess-retry
            >
              <RotateCcwIcon />
              {t('common.retry')}
            </Button>
          </Block>
        )}
        {hasLabels && (
          <Block className="flex flex-col gap-4">
            <div className="contents" data-preprocess-labels>
              {summary != null && (
                <LabelSection title={t('team.preprocess.labels.summary')}>
                  <p className="text-body text-ink-fg">{summary}</p>
                </LabelSection>
              )}
              {urgencyReason != null && (
                <LabelSection title={t('team.preprocess.labels.urgencyReason')}>
                  <p className="text-body text-ink-fg">{urgencyReason}</p>
                </LabelSection>
              )}
              {keyPoints.length > 0 && (
                <LabelSection title={t('team.preprocess.labels.keyPoints')}>
                  <ul className="flex list-disc flex-col gap-1 pl-4 text-body text-ink-fg marker:text-ink-fg-3">
                    {keyPoints.map((point, i) => (
                      <li key={i}>{point}</li>
                    ))}
                  </ul>
                </LabelSection>
              )}
              {mailActions.length > 0 && (
                <LabelSection title={t('team.preprocess.labels.mailActions')}>
                  <p className="flex flex-wrap gap-x-3 text-body text-ink-fg">
                    {mailActions.map((a) => (
                      <span key={a}>{mailActionLabel(a, t)}</span>
                    ))}
                  </p>
                </LabelSection>
              )}
              {recommended.length > 0 && (
                <LabelSection title={t('team.preprocess.labels.recommendedActions')}>
                  <ul className="flex flex-col gap-1 text-body text-ink-fg">
                    {recommended.map((a, i) => (
                      <li key={i}>
                        {a.title}
                        {a.detail != null && <span className="text-ink-fg-2"> · {a.detail}</span>}
                      </li>
                    ))}
                  </ul>
                </LabelSection>
              )}
              {replySuggestion != null && (
                <LabelSection title={t('team.preprocess.labels.replySuggestion')}>
                  {/* 模型写的是 inline-only markdown（schema.py:224）——不引渲染器，原样
                      pre-wrap 呈现即可，这一处是「看它当时写了什么」而不是编辑面。 */}
                  <pre className="whitespace-pre-wrap font-sans text-body text-ink-fg [overflow-wrap:anywhere]">
                    {replySuggestion}
                  </pre>
                </LabelSection>
              )}
            </div>
          </Block>
        )}
        <Facts
          items={[
            [
              t('ai.fields.priority'),
              email.ai_priority ? t(`list.priority.${email.ai_priority}`) : null
            ],
            [t('ai.fields.action'), actionTypeLabel(email.ai_action, t)],
            [
              t('ai.fields.category'),
              email.ai_category ? categoryLabel(email.ai_category, t) : null
            ],
            [t('team.detail.model'), ai?.ai_model],
            [t('team.detail.duration'), latency],
            [
              t('team.detail.tokens'),
              ai?.input_tokens != null && ai?.output_tokens != null
                ? t('team.detail.tokensInOut', { input: ai.input_tokens, output: ai.output_tokens })
                : null
            ],
            [t('team.preprocess.retries'), ai?.retry_count ? ai.retry_count : null]
          ]}
        />
      </DetailBody>
    </div>
  )
}
