import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'
import { useTranslation } from 'react-i18next'

import type { AgentRunState, ReportAgentConfig } from '@shared/api/types'
import type { AgentCallReference } from '@shared/agentCallReference'
import { StepIcon } from '@shared/agent-activity'
import { StatusText } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'
import { formatList } from '@shared/lib/formatList'
import { AgentAvatar } from '@shared/components/agents/AgentAvatar'
import { requestOpenAgentSession } from '@shared/state/ai-chat-panel'
import { projectAgentCallState, type AgentCallProjectedState } from '@shared/lib/agentCallState'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useEventsStatusStore } from '@shared/state/eventsStatus'
import { resolveAiGatewayBaseUrl } from '../../runtime/flags'
import { ChatNotice } from '../../components/ChatNotice'
import { ApprovalActions, CardFrame, CardHead, TerminalBanner, ToolRunFailure } from '../_cardShell'
import { FailureInline } from '@shared/components/feedback/FailureInline'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { CARD_BUTTON, deriveCardPhase } from '../_cardShell.lib'
import { resolveApiBaseUrl } from '@shared/hooks/useLlmModels'

const POLL_MS = 3_000

interface AgentCallArgs {
  agent_id?: string
  instruction?: string
  context_note?: string
  source_session_id?: number
  email_internal_ids?: number[]
  email_thread_ids?: string[]
  calendar_event_ids?: string[]
  notion_refs?: Array<{ connector_id?: string; object_id?: string; object_type?: string }>
  report_ids?: string[]
  library_file_ids?: number[]
}

interface AgentCallView {
  agentId: string
  agentTitle: string
  jobId: number
  sessionId: number
  status: AgentCallProjectedState['status']
  summary?: string
  finalAnswer?: string
  truncated?: boolean
  references?: AgentCallReference[]
  durationMs?: number
  usage?: Record<string, number | null>
  error?: { code: string; message: string }
}

interface AgentRunPoll {
  jobId: number
  agentId: string
  agentTitle?: string
  state: AgentRunState
  outcome?: string | null
  summary?: string | null
  sessionId?: number | null
  error?: string | null
  finalAnswer?: string | null
  finalAnswerTruncated?: boolean
  durationSeconds?: number | null
  tokens?: Record<string, number | null> | null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function parseArgs(value: unknown): AgentCallArgs {
  return (asRecord(value) ?? {}) as AgentCallArgs
}

function parseResult(value: unknown, args: AgentCallArgs): AgentCallView | null {
  const row = asRecord(value)
  if (!row || typeof row.status !== 'string') return null
  if (
    typeof row.agent_id !== 'string' ||
    typeof row.job_id !== 'number' ||
    typeof row.session_id !== 'number'
  ) {
    return null
  }
  const status = row.status as AgentCallView['status']
  if (
    !['queued', 'running', 'waiting_approval', 'completed', 'failed', 'stopped'].includes(status)
  ) {
    return null
  }
  const error = asRecord(row.error)
  return {
    agentId: row.agent_id,
    agentTitle: typeof row.agent_title === 'string' ? row.agent_title : row.agent_id,
    jobId: row.job_id,
    sessionId: row.session_id,
    status,
    ...(typeof row.summary === 'string' ? { summary: row.summary } : {}),
    ...(typeof row.final_answer === 'string' ? { finalAnswer: row.final_answer } : {}),
    ...(row.truncated === true ? { truncated: true } : {}),
    ...(Array.isArray(row.references)
      ? { references: row.references as AgentCallReference[] }
      : { references: inputReferences(args, row.session_id) }),
    ...(typeof row.duration_ms === 'number' ? { durationMs: row.duration_ms } : {}),
    ...(asRecord(row.usage) ? { usage: row.usage as Record<string, number | null> } : {}),
    ...(error && typeof error.code === 'string' && typeof error.message === 'string'
      ? { error: { code: error.code, message: error.message } }
      : {})
  }
}

function inputReferences(args: AgentCallArgs, sessionId?: number): AgentCallReference[] {
  const refs: AgentCallReference[] = []
  if (typeof args.source_session_id === 'number')
    refs.push({ type: 'session', id: args.source_session_id })
  for (const id of args.email_internal_ids ?? []) refs.push({ type: 'email', id })
  for (const id of args.email_thread_ids ?? []) refs.push({ type: 'email', id })
  for (const id of args.calendar_event_ids ?? []) refs.push({ type: 'calendar', id })
  for (const ref of args.notion_refs ?? []) {
    if (typeof ref.object_id === 'string') refs.push({ type: 'notion', id: ref.object_id })
  }
  for (const id of args.report_ids ?? []) refs.push({ type: 'report', id })
  for (const id of args.library_file_ids ?? []) refs.push({ type: 'library', id })
  if (sessionId != null && !refs.some((ref) => ref.type === 'session' && ref.id === sessionId)) {
    refs.push({ type: 'session', id: sessionId })
  }
  return refs
}

function contextRefCount(args: AgentCallArgs): number {
  return inputReferences(args).length
}

async function fetchAgent(agentId: string): Promise<ReportAgentConfig> {
  const response = await fetch(
    `${resolveApiBaseUrl()}/report-agents?agentId=${encodeURIComponent(agentId)}`,
    { credentials: 'include' }
  )
  if (!response.ok) throw new Error(`E_HTTP_${response.status}`)
  const body = (await response.json()) as { status?: string; data?: ReportAgentConfig }
  if (body.status !== 'success' || !body.data) throw new Error('E_BAD_ENVELOPE')
  return body.data
}

function projectedView(run: AgentRunPoll, previous: AgentCallView): AgentCallView {
  const projected = projectAgentCallState({
    state: run.state,
    lastError: run.error,
    outcome: run.outcome
  })
  return {
    ...previous,
    agentId: run.agentId,
    agentTitle: run.agentTitle || previous.agentTitle,
    sessionId: typeof run.sessionId === 'number' ? run.sessionId : previous.sessionId,
    status: projected.status,
    ...(run.summary ? { summary: run.summary } : {}),
    ...(typeof run.finalAnswer === 'string' ? { finalAnswer: run.finalAnswer } : {}),
    ...(run.finalAnswerTruncated === true ? { truncated: true } : {}),
    ...(typeof run.durationSeconds === 'number'
      ? { durationMs: Math.round(run.durationSeconds * 1000) }
      : {}),
    ...(run.tokens ? { usage: run.tokens } : {}),
    ...(projected.status === 'failed' || projected.status === 'stopped'
      ? { error: projected.error }
      : {})
  }
}

export function CustomAgentCallCard(props: ToolCallMessagePartProps): React.JSX.Element {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const phase = deriveCardPhase(props)
  const args = useMemo(() => parseArgs(props.args), [props.args])
  const [facts, setFacts] = useState<ReportAgentConfig | null>(null)
  const [factsFailed, setFactsFailed] = useState(false)
  const [view, setView] = useState<AgentCallView | null>(() => parseResult(props.result, args))
  const [actionError, setActionError] = useState<{ title: string; cause: unknown } | null>(null)
  const [actionBusy, setActionBusy] = useState(false)

  const [prevResult, setPrevResult] = useState(props.result)
  const [prevArgs, setPrevArgs] = useState(args)
  if (prevResult !== props.result || prevArgs !== args) {
    setPrevResult(props.result)
    setPrevArgs(args)
    setView(parseResult(props.result, args))
  }

  useEffect(() => {
    if (!args.agent_id) return
    let cancelled = false
    fetchAgent(args.agent_id)
      .then((row) => {
        if (!cancelled) setFacts(row)
      })
      .catch(() => {
        if (!cancelled) setFactsFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [phase, args.agent_id])

  const jobId = view?.jobId
  const status = view?.status

  const refreshRun = useCallback(async (): Promise<void> => {
    if (!jobId) return
    const response = await fetch(`${resolveApiBaseUrl()}/agent-runs/${jobId}`, {
      credentials: 'include'
    })
    if (!response.ok) throw new Error(`E_HTTP_${response.status}`)
    const body = (await response.json()) as { status?: string; data?: AgentRunPoll }
    if (body.status !== 'success' || !body.data) throw new Error('E_BAD_ENVELOPE')
    setView((current) => (current ? projectedView(body.data as AgentRunPoll, current) : current))
  }, [jobId])

  // perf-sse-realtime R1-5: 活跃 run 的刷新以 `agent.run.changed` SSE 为主
  // (job_id 命中即拉一次), connected 时轮询降为 30s 兜底; 无桥/断线保持 3s。
  const sseConnected = useEventsStatusStore((s) => s.status.state === 'connected')
  const mailApi = useMailApi()
  useEffect(() => {
    if (!jobId || !status || !['queued', 'running', 'waiting_approval'].includes(status)) return
    let cancelled = false
    const poll = (): void => {
      void refreshRun().catch((error) => {
        if (!cancelled)
          setActionError({ title: t('chat.agentCallCard.refreshFailed'), cause: error })
      })
    }
    const timer = window.setInterval(poll, sseConnected ? 30_000 : POLL_MS)
    const unsubscribe = mailApi.events.onEvent((ev) => {
      if (ev.event_type !== 'agent.run.changed') return
      if ((ev.data as { job_id?: unknown })?.job_id !== jobId) return
      poll()
    })
    return () => {
      cancelled = true
      window.clearInterval(timer)
      unsubscribe()
    }
  }, [status, jobId, refreshRun, sseConnected, mailApi, t])

  const openSession = (): void => {
    if (!view) return
    requestOpenAgentSession(view.sessionId)
    void navigate({ to: '/sessions' })
  }

  const stopOrCancel = async (): Promise<void> => {
    if (!view || (view.status !== 'queued' && view.status !== 'running')) return
    setActionBusy(true)
    setActionError(null)
    try {
      if (view.status === 'queued') {
        const response = await fetch(`${resolveApiBaseUrl()}/agent-runs/${view.jobId}/cancel`, {
          method: 'POST',
          credentials: 'include'
        })
        if (!response.ok) throw new Error(`E_HTTP_${response.status}`)
      } else {
        const gateway = resolveAiGatewayBaseUrl()
        if (gateway == null) throw new Error('E_NO_GATEWAY')
        const response = await fetch(`${gateway}/api/ai/run/stop`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: view.sessionId })
        })
        if (!response.ok) throw new Error(`E_HTTP_${response.status}`)
      }
      await refreshRun()
    } catch (error) {
      setActionError({
        title: t(
          view.status === 'queued'
            ? 'chat.agentCallCard.cancelFailed'
            : 'chat.agentCallCard.stopFailed'
        ),
        cause: error
      })
    } finally {
      setActionBusy(false)
    }
  }

  if (phase === 'pending') {
    const policy = facts?.tool_policy
    const riskItems = [
      policy?.grant_exec === true ? t('chat.agentCallCard.risk.exec') : null,
      policy?.grant_web && policy.grant_web !== 'off'
        ? t('chat.agentCallCard.risk.web', { level: policy.grant_web })
        : null,
      policy?.grant_connectors && Object.keys(policy.grant_connectors).length > 0
        ? t('chat.agentCallCard.risk.connectors', {
            count: Object.keys(policy.grant_connectors).length
          })
        : null,
      Array.isArray(policy?.allowed_tools) && policy.allowed_tools.length > 0
        ? t('chat.agentCallCard.risk.tools', { count: policy.allowed_tools.length })
        : null
    ].filter((item): item is string => item != null)
    return (
      <CardFrame
        leading={
          <AgentAvatar
            agentId={args.agent_id ?? 'unknown-agent'}
            config={facts?.avatar}
            size={20}
          />
        }
        title={t('chat.agentCallCard.approvalTitle')}
        phase={phase}
      >
        <div className="space-y-2">
          <div>
            <p className="text-aux font-medium text-ink-fg">
              {facts?.title ||
                (facts == null && !factsFailed && args.agent_id ? (
                  t('common.loading')
                ) : (
                  <HoverTip asChild text={args.agent_id ?? ''}>
                    <span>{t('chat.agentCallCard.unknownAgent')}</span>
                  </HoverTip>
                ))}
            </p>
            <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-aux text-ink-fg-1">
              {args.instruction || t('chat.agentCallCard.noInstruction')}
            </p>
          </div>
          <div className="text-aux text-ink-fg-2">
            <p>{t('chat.agentCallCard.contextCount', { count: contextRefCount(args) })}</p>
            <p className="mt-1 font-medium text-ink-fg">
              {facts == null && !factsFailed
                ? t('chat.agentCallCard.risk.loading')
                : factsFailed
                  ? t('chat.agentCallCard.risk.unavailable')
                  : riskItems.length > 0
                    ? riskItems.join(' · ')
                    : t('chat.agentCallCard.risk.readonly')}
            </p>
          </div>
          <ApprovalActions
            onApprove={() => props.respondToApproval?.({ approved: true })}
            onReject={(reason) => props.respondToApproval?.({ approved: false, reason })}
            approveLabel={t('chat.agentCallCard.approve')}
            rejectReason
          />
        </div>
      </CardFrame>
    )
  }

  if (phase === 'rejected' || phase === 'expired' || phase === 'error') {
    return (
      <CardFrame
        leading={
          <AgentAvatar
            agentId={args.agent_id ?? 'unknown-agent'}
            config={facts?.avatar}
            size={20}
          />
        }
        title={t('chat.agentCallCard.title')}
        phase={phase}
      >
        {phase === 'error' ? (
          <ToolRunFailure
            title={t('chat.agentCallCard.error')}
            action={t('chat.agentCallCard.title')}
            result={props.result}
          />
        ) : (
          <TerminalBanner phase={phase} reason={props.approval?.reason} />
        )}
      </CardFrame>
    )
  }

  if (!view) {
    return (
      <Surface className="my-2">
        <CardHead title={t('chat.agentCallCard.title')} />
        <p className="text-aux text-ink-fg-3">{t('chat.agentCallCard.invalid')}</p>
      </Surface>
    )
  }

  const refs = view.references ?? inputReferences(args, view.sessionId)
  const terminal = ['completed', 'failed', 'stopped'].includes(view.status)
  return (
    <Surface role="group" className="my-2 min-w-0" aria-label={t('chat.agentCallCard.title')}>
      <CardHead
        title={view.agentTitle}
        leading={<AgentAvatar agentId={view.agentId} config={facts?.avatar} size={20} />}
        status={
          <StatusText
            tone={view.status === 'failed' ? 'fail' : 'neutral'}
            icon={
              view.status === 'running' ? (
                <StepIcon state="running" className="h-3.5 w-3.5" />
              ) : undefined
            }
            className="shrink-0"
          >
            {t(`chat.agentCallCard.status.${view.status}`)}
          </StatusText>
        }
      />
      <div className="space-y-2">
        {(view.status === 'queued' || view.status === 'running') && (
          <p className="text-aux text-ink-fg-2">
            {view.summary || t(`chat.agentCallCard.${view.status}Hint`)}
          </p>
        )}
        {view.status === 'waiting_approval' && (
          <ChatNotice tone="warn">{t('chat.agentCallCard.waitingHint')}</ChatNotice>
        )}
        {view.status === 'completed' && (
          <div>
            <p className="whitespace-pre-wrap text-aux leading-relaxed text-ink-fg">
              {view.finalAnswer || view.summary || t('chat.agentCallCard.emptyAnswer')}
            </p>
            {view.truncated && (
              <p className="mt-1 text-aux text-warn">{t('chat.agentCallCard.truncated')}</p>
            )}
            {typeof view.durationMs === 'number' && (
              <p className="mt-1 text-aux text-ink-fg-3">
                {t('chat.agentCallCard.duration', {
                  seconds: Math.max(0, Math.round(view.durationMs / 1000))
                })}
              </p>
            )}
          </div>
        )}
        {(view.status === 'failed' || view.status === 'stopped') && (
          <FailureInline
            title={t('chat.agentCallCard.notFinished')}
            error={view.error ?? new Error(t('chat.agentCallCard.unknownError'))}
            className="text-aux"
          />
        )}
        {view.status === 'completed' && refs.length > 0 && (
          <p className="break-words text-aux text-ink-fg-2">
            {t('chat.sources.label')}
            {formatList(
              refs.map((ref) => ref.title || `${ref.type}:${String(ref.id)}`),
              i18n.language,
              'unit'
            )}
          </p>
        )}
        {actionError && (
          <FailureInline title={actionError.title} error={actionError.cause} className="text-aux" />
        )}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button variant="ghost" size="sm" onClick={openSession} className={CARD_BUTTON}>
            {t('chat.agentCallCard.openSession')}
          </Button>
          {!terminal && (view.status === 'queued' || view.status === 'running') && (
            <Button
              variant="ghost"
              size="sm"
              disabled={actionBusy}
              onClick={() => void stopOrCancel()}
              className={CARD_BUTTON}
            >
              {t(
                view.status === 'queued'
                  ? 'chat.agentCallCard.cancelQueued'
                  : 'chat.agentCallCard.stop'
              )}
            </Button>
          )}
        </div>
      </div>
    </Surface>
  )
}
