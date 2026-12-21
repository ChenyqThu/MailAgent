// 事项页「助手正在做」里一个派发非正常结束之后的说明和下一步（阶段 3 契约 10.2、10.3、8.6）。
// 五类：失败、被停止、被截断（受阻或超时）、结果未知、从未开始；各自的主句和按钮不同。
//
// 「继续」只在后端说可以（resumable）时出现。结果未知时「确认过了，继续」的文案本身就是确认，
// 请求带 acknowledge_unknown；受阻于每任务上限时带 extra_budget_usd（当前设置的每任务上限）。
// 错误说明来自本地文案，后端的英文报错原文不显示。

import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { motion } from 'motion/react'
import { useTranslation } from 'react-i18next'

import { getProactiveSettings, getProactiveStatus } from '@shared/api/assistant'
import { resumeDispatch } from '@shared/api/matters'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { formatUsd } from '@shared/components/settings/proactive/formatUsd'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'
import { DUR, EASE_OUT } from '@shared/lib/motion-tokens'
import { qk } from '@shared/lib/queryKeys'
import { resolveApiBaseUrl } from '@shared/lib/apiBaseUrl'
import { runErrorText } from '@shared/lib/runErrorText'
import { navigateToSettingsTab } from '@shared/navigation/registry'
import { asWriteError } from '@shared/lib/ipcErrors'
import { requestOpenAgentSession } from '@shared/state/ai-chat-panel'

import { refreshMatter } from '../matterMutation'
import { matterWriteErrorText } from '../matterWriteErrorText'
import type { MatterRunEndClass, MatterRunStepsEntry } from '../steps/runSteps'

const STALE_MS = 30_000

/** 被截断里受阻的两种和超时 */
type Truncation = 'budgetTask' | 'budgetDaily' | 'timeout'

function truncationOf(errorCode: string | null): Truncation {
  if (errorCode === 'E_BUDGET_TASK') return 'budgetTask'
  if (errorCode === 'E_BUDGET_DAILY') return 'budgetDaily'
  return 'timeout'
}

/** 复制详情的内容：错误码加原因原文，只进剪贴板，不进正文 */
function errorDetails(error: unknown): string {
  const { code, message } = asWriteError(error)
  return [code, message].filter((part): part is string => !!part).join('\n')
}

interface ResumeArgs {
  extraBudgetUsd?: number
  acknowledgeUnknown?: boolean
}

export function DispatchEndNotice({
  entry,
  endClass
}: {
  entry: MatterRunStepsEntry
  endClass: MatterRunEndClass
}): React.ReactElement {
  const { t } = useTranslation()
  const client = useQueryClient()
  const navigate = useNavigate()
  const mailApi = useMailApi()
  const reduceMotion = useReducedMotion()
  const metaCls = useCjkMonoSwap('text-meta')
  const { publicId } = entry
  const truncation = endClass === 'truncated' ? truncationOf(entry.errorCode) : null
  const canResume = entry.resumable && publicId !== null
  const showsRecord = endClass === 'failed' || endClass === 'unknown'

  // 每日总额和每任务上限都读现有的助手查询；读不出来时按「没有用完」，服务端的 409 兜底
  const statusQuery = useQuery({
    queryKey: qk.assistant.status(),
    queryFn: getProactiveStatus,
    staleTime: STALE_MS,
    enabled: canResume || truncation === 'budgetDaily'
  })
  const settingsQuery = useQuery({
    queryKey: qk.assistant.settings(),
    queryFn: getProactiveSettings,
    staleTime: STALE_MS,
    enabled: truncation === 'budgetTask'
  })
  // 执行记录是这条行动项名下按 agent_job_id 配对的会话，同行动项行上「执行历史」里的一条
  const sessionsQuery = useQuery({
    queryKey: qk.chat.itemSessions(entry.itemId),
    queryFn: () => mailApi.chat.listAllSessions({ itemId: entry.itemId }),
    staleTime: STALE_MS,
    enabled: showsRecord
  })
  const sessionId =
    sessionsQuery.data?.find((s) => s.agent_job_id === String(entry.jobId))?.id ?? null

  const taskBudget = statusQuery.data?.task_budget
  const dailyExhausted = taskBudget !== undefined && taskBudget.spent_usd >= taskBudget.limit_usd
  const taskStep = settingsQuery.data?.task_budget_usd ?? null

  const resume = useMutation({
    mutationFn: (args: ResumeArgs) =>
      resumeDispatch(resolveApiBaseUrl(), publicId ?? '', entry.dispatchId, args),
    onSuccess: () => refreshMatter(client, publicId),
    onError: () => {
      // 状态或额度变了：重取步骤快照和每日总额，让按钮跟上
      void refreshMatter(client, publicId)
      void client.invalidateQueries({ queryKey: qk.assistant.status() })
    }
  })
  const busy = resume.isPending

  // 错误说明自带句末标点，拼进主句前去掉，免得出现两个句号
  const trimEnd = (text: string): string => text.replace(/[。.！!]+$/u, '')
  const code = entry.errorCode ?? ''
  const reason = (): string => {
    if (endClass === 'never_started') {
      // 通用的 E_SPEC_AGENT_INVALID 说明是写给自定义助手的，行动项的派发遇到它是任务状态变了
      if (
        code.startsWith('E_SPEC_') ||
        code === 'E_DISPATCH_CLAIM_FAILED' ||
        code === 'E_ITEM_DISPATCH_MISSING'
      )
        return t('assistant.task.end.reason.stateChanged')
      if (code === 'E_ENQUEUE_FAILED') return t('assistant.task.end.reason.enqueueFailed')
    }
    return trimEnd(runErrorText(entry.errorCode ?? 'E_RUN_ERROR', t))
  }

  let sentence: string
  if (endClass === 'failed') sentence = t('assistant.task.end.failed', { reason: reason() })
  else if (endClass === 'never_started')
    sentence = t('assistant.task.end.neverStarted', { reason: reason() })
  else if (endClass === 'stopped') sentence = t('assistant.task.end.stopped')
  else if (endClass === 'unknown') sentence = t('assistant.task.end.unknown')
  else if (truncation === 'budgetTask') {
    const limit = entry.budgetUsd ?? taskStep
    sentence =
      limit === null
        ? t('assistant.task.end.budgetTaskNoLimit')
        : t('assistant.task.end.budgetTask', { limit: formatUsd(limit) })
  } else if (truncation === 'budgetDaily') {
    sentence =
      taskBudget !== undefined && dailyExhausted
        ? t('assistant.task.end.budgetDaily', { limit: formatUsd(taskBudget.limit_usd) })
        : t('assistant.task.end.budgetDailyPast')
  } else sentence = t('assistant.task.end.timeout')

  const hintId = `dispatch-end-hint-${entry.dispatchId}`
  const hint = canResume && dailyExhausted ? t('assistant.task.end.dailyExhausted') : null

  const send = (args: ResumeArgs): void => {
    if (busy) return
    resume.mutate(args)
  }

  const resumeButton = (
    label: string,
    args: ResumeArgs,
    opts: { kind: string; primary?: boolean; unavailable?: boolean }
  ): React.ReactElement => {
    const blocked = dailyExhausted || opts.unavailable === true
    return (
      <Button
        key={opts.kind}
        type="button"
        size="sm"
        variant={opts.primary ? 'default' : 'outline'}
        data-end-action={opts.kind}
        aria-disabled={busy || blocked || undefined}
        aria-busy={busy || undefined}
        aria-describedby={dailyExhausted ? hintId : undefined}
        onClick={() => {
          if (blocked) return
          send(args)
        }}
        className={cn('aria-disabled:cursor-not-allowed aria-disabled:opacity-50', metaCls)}
      >
        {label}
      </Button>
    )
  }

  const recordBase = (
    <Button
      type="button"
      size="sm"
      variant="outline"
      data-end-action="view-record"
      aria-disabled={sessionId === null || undefined}
      onClick={() => {
        if (sessionId === null) return
        // 既有的「打开这次 run 的执行记录」路径，同行动项行上的执行历史
        requestOpenAgentSession(sessionId)
        void navigate({ to: '/sessions' })
      }}
      className={cn('aria-disabled:cursor-not-allowed aria-disabled:opacity-50', metaCls)}
    >
      {t('assistant.task.end.action.viewRecord')}
    </Button>
  )
  const recordButton =
    sessionId === null ? (
      <HoverTip key="view-record" asChild text={t('assistant.task.end.recordMissing')}>
        {recordBase}
      </HoverTip>
    ) : (
      <span key="view-record" className="contents">
        {recordBase}
      </span>
    )

  const buttons: React.ReactElement[] = []
  const action = (key: string): string => t(`assistant.task.end.action.${key}`)
  if (endClass === 'failed') {
    if (canResume) buttons.push(resumeButton(action('retry'), {}, { kind: 'retry', primary: true }))
    buttons.push(recordButton)
  } else if (endClass === 'stopped') {
    if (canResume)
      buttons.push(resumeButton(action('resume'), {}, { kind: 'resume', primary: true }))
  } else if (endClass === 'truncated') {
    if (truncation === 'budgetTask') {
      if (canResume)
        buttons.push(
          resumeButton(
            t('assistant.task.end.action.resumeWithBudget', {
              step: taskStep === null ? '' : formatUsd(taskStep)
            }),
            taskStep === null ? {} : { extraBudgetUsd: taskStep },
            { kind: 'resume-with-budget', primary: true, unavailable: taskStep === null }
          )
        )
    } else if (truncation === 'budgetDaily') {
      buttons.push(
        <Button
          key="go-settings"
          type="button"
          size="sm"
          variant={canResume && !dailyExhausted ? 'outline' : 'default'}
          data-end-action="go-settings"
          onClick={() => navigateToSettingsTab(navigate, 'matters')}
          className={metaCls}
        >
          {action('goSettings')}
        </Button>
      )
      if (canResume)
        buttons.push(resumeButton(action('resume'), {}, { kind: 'resume', primary: true }))
    } else if (canResume) {
      buttons.push(resumeButton(action('resume'), {}, { kind: 'resume', primary: true }))
    }
  } else if (endClass === 'unknown') {
    buttons.push(recordButton)
    if (canResume)
      buttons.push(
        resumeButton(
          action('confirmResume'),
          { acknowledgeUnknown: true },
          { kind: 'confirm-resume' }
        )
      )
  } else if (canResume) {
    buttons.push(resumeButton(action('restart'), {}, { kind: 'restart', primary: true }))
  }

  return (
    <motion.div
      data-end-notice=""
      data-end-class={endClass}
      initial={reduceMotion ? false : { opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
      transition={reduceMotion ? { duration: 0 } : { duration: DUR.base, ease: EASE_OUT }}
      className="mt-2 rounded-[var(--r-ctl)] border border-ink-border-soft bg-ink-2/60 px-3 py-2"
    >
      <p data-end-sentence="" className={cn('break-words text-ink-fg-2', metaCls)}>
        {sentence}
      </p>
      {buttons.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">{buttons}</div>
      ) : null}
      {hint !== null ? (
        <p id={hintId} data-end-hint="" className={cn('mt-1.5 text-ink-fg-3', metaCls)}>
          {hint}
        </p>
      ) : null}
      {resume.isError ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2">
          <p role="status" data-end-error="" className={cn('text-fail', metaCls)}>
            {matterWriteErrorText(resume.error, t)}
          </p>
          <CopyDetailsButton details={errorDetails(resume.error)} />
        </div>
      ) : null}
    </motion.div>
  )
}
