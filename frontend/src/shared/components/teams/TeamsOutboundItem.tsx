import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import type {
  TeamsMessageDto,
  TeamsMessageLayout,
  TeamsOutboundItemDto
} from '@shared/api/teams'
import {
  Check,
  CircleAlert,
  CircleHelp,
  Clock,
  CornerUpLeft,
  Loader2,
  Paperclip,
  RotateCcwIcon,
  Trash2Icon,
  Undo2
} from '@shared/components/icons'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import { Chip } from '@shared/components/ui/Chip'
import { StatusText, type StatusTextTone } from '@shared/components/ui/StatusText'
import { cn } from '@shared/lib/cn'
import { enumLabel } from '@shared/lib/enumLabel'

import {
  TEAMS_BUBBLE_MINE,
  TEAMS_RICH_HTML_CLASS,
  cleanTeamsHumanLabel,
  formatTeamsTimestamp,
  renderTeamsMarkdownToHtml
} from './teamsMessageHelpers'
import { describeFailedOutbound } from './teamsSendErrors'

const STATUS_LOOK: Partial<
  Record<TeamsOutboundItemDto['status'], { icon: React.ReactNode; tone?: StatusTextTone }>
> = {
  queued: { icon: <Clock /> },
  sending: { icon: <Loader2 className="animate-spin" /> },
  sent: { icon: <Check /> },
  unknown: { icon: <CircleHelp />, tone: 'warn' },
  failed: { icon: <CircleAlert />, tone: 'fail' }
}

export interface TeamsOutboundItemProps {
  outbound: TeamsOutboundItemDto
  nowMs: number
  quotedMessage?: TeamsMessageDto | null
  compact?: boolean
  messageLayout?: TeamsMessageLayout
  cancelling?: boolean
  retrying?: boolean
  discarding?: boolean
  requiresAudienceConfirm?: boolean
  onCancel?: (outboundId: string) => void
  onRetry?: (outboundId: string, audienceConfirmed?: boolean) => void
  onDiscard?: (outboundId: string) => void
}

export function TeamsOutboundItem({
  outbound,
  nowMs,
  quotedMessage = null,
  compact = false,
  messageLayout = 'split',
  cancelling = false,
  retrying = false,
  discarding = false,
  onCancel,
  onRetry,
  onDiscard
}: TeamsOutboundItemProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const statusLabel = enumLabel(t, 'teams.outbound.status', outbound.status, {
    onUnknown: 'generic'
  })

  const baseStartMs =
    outbound.approvedAtMs ??
    (outbound.origin === 'agent' ? outbound.updatedAtMs : outbound.createdAtMs)
  const totalWindowMs =
    outbound.sendAtMs !== null ? Math.max(1_000, outbound.sendAtMs - baseStartMs) : 10_000
  const clampedRemainingMs =
    outbound.status === 'queued' && outbound.sendAtMs !== null
      ? Math.max(0, Math.min(totalWindowMs, outbound.sendAtMs - nowMs))
      : 0
  const remainingSec = Math.ceil(clampedRemainingMs / 1000)
  const progressRatio = totalWindowMs > 0 ? clampedRemainingMs / totalWindowMs : 0

  const failure = outbound.status === 'failed' ? describeFailedOutbound(outbound, t) : null
  const uncertain = failure?.uncertain ?? false
  const look = STATUS_LOOK[uncertain ? 'unknown' : outbound.status]
  const alignRight = messageLayout === 'split'
  // 留住对象，不然倒计时每刷新一次都会重写一遍正文，见 TeamsMessageItem。
  const bodyMarkup = useMemo(() => {
    const html = outbound.bodyMarkdown.trim()
      ? renderTeamsMarkdownToHtml(outbound.bodyMarkdown)
      : ''
    return html ? { __html: html } : null
  }, [outbound.bodyMarkdown])

  return (
    <div className={cn(compact ? 'px-3 py-1.5' : 'px-5 py-1.5')}>
      <article
        data-testid="teams-outbound-item"
        data-teams-outbound-id={outbound.outboundId}
        data-teams-outbound-status={outbound.status}
        data-align={alignRight ? 'right' : 'left'}
        className={cn(
          alignRight
            ? cn('ml-auto', TEAMS_BUBBLE_MINE)
            : 'rounded-[var(--r-card)] bg-[var(--surface-card)] px-3.5 py-2',
          failure !== null && !uncertain && 'bg-fail/10',
          (outbound.status === 'unknown' || uncertain) && 'bg-warn/10'
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="flex min-h-7 min-w-0 items-center gap-2 text-aux">
            <StatusText
              title={statusLabel.title}
              data-testid="teams-outbound-status-badge"
              tone={look?.tone}
              icon={look?.icon}
              className="font-medium"
            >
              {uncertain ? t('teams.outbound.notConfirmed') : statusLabel.text}
            </StatusText>

            {outbound.status === 'queued' && (
              <span data-testid="teams-outbound-countdown" className="tabular-nums text-ink-fg-2">
                {remainingSec > 0
                  ? t('teams.outbound.queuedCountdown', { seconds: remainingSec })
                  : t('teams.outbound.queuedImminent')}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {outbound.status === 'queued' && onCancel && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="teams-outbound-undo-btn"
                pending={cancelling}
                onClick={() => onCancel(outbound.outboundId)}
              >
                <Undo2 aria-hidden="true" />
                {t('teams.outbound.undo')}
              </Button>
            )}

            {outbound.status === 'failed' && onRetry && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="teams-outbound-retry-btn"
                pending={retrying}
                disabled={discarding}
                onClick={() => onRetry(outbound.outboundId)}
              >
                <RotateCcwIcon />
                {t('teams.outbound.retry')}
              </Button>
            )}

            {(outbound.status === 'failed' || outbound.status === 'proposed') && onDiscard && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="teams-outbound-discard-btn"
                pending={discarding}
                disabled={retrying}
                onClick={() => onDiscard(outbound.outboundId)}
                className="text-ink-fg-2"
              >
                <Trash2Icon />
                {t('teams.outbound.discard')}
              </Button>
            )}

            <time className="text-aux tabular-nums text-ink-fg-2">
              {formatTeamsTimestamp(outbound.createdAtMs, i18n.language)}
            </time>
          </div>
        </div>

        {outbound.status === 'queued' && outbound.sendAtMs !== null && (
          <div
            role="progressbar"
            data-testid="teams-outbound-progress"
            aria-label={t('teams.outbound.queuedCountdown', { seconds: remainingSec })}
            aria-valuemin={0}
            aria-valuemax={Math.max(1, Math.round(totalWindowMs / 1000))}
            aria-valuenow={remainingSec}
            className="mt-1.5 h-0.5 w-full overflow-hidden rounded-full bg-ink-fg/10"
          >
            <div
              data-testid="teams-outbound-progress-fill"
              className="h-full w-full origin-left rounded-full bg-ink-fg-2 transition-transform duration-100 ease-linear"
              style={{ transform: `scaleX(${progressRatio.toFixed(4)})` }}
            />
          </div>
        )}

        {(outbound.quotedMessageId !== null || outbound.replyRootId !== null) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-aux text-ink-fg-2">
            <CornerUpLeft size={14} className="shrink-0" aria-hidden="true" />
            {outbound.quotedMessageId !== null && (
              <span className="max-w-full truncate">
                {t('teams.composer.replyingQuote', {
                  sender: quotedMessage
                    ? cleanTeamsHumanLabel(quotedMessage.senderName) ||
                      t('teams.message.unknownSender')
                    : `#${outbound.quotedMessageId}`
                })}
                {quotedMessage?.contentText?.trim()
                  ? `: ${quotedMessage.contentText.trim().slice(0, 60)}`
                  : ''}
              </span>
            )}
            {outbound.replyRootId !== null && <span>{t('teams.composer.replyingThread')}</span>}
          </div>
        )}

        {bodyMarkup ? (
          <div
            data-testid="teams-outbound-body"
            className={cn(
              'mt-1.5 break-words text-body leading-relaxed text-ink-fg-1',
              TEAMS_RICH_HTML_CLASS
            )}
            dangerouslySetInnerHTML={bodyMarkup}
          />
        ) : (
          outbound.bodyMarkdown && (
            <p
              data-testid="teams-outbound-body"
              className="mt-1.5 whitespace-pre-wrap break-words text-body leading-relaxed text-ink-fg-1"
            >
              {outbound.bodyMarkdown}
            </p>
          )
        )}

        {outbound.mentions && outbound.mentions.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {outbound.mentions.map((m) => (
              <Chip key={`${m.mri}-${m.displayName}`}>@{m.displayName}</Chip>
            ))}
          </div>
        )}

        {outbound.attachments && outbound.attachments.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {outbound.attachments.map((att) => (
              <Chip
                key={att.stageId}
                data-testid="teams-outbound-attachment-chip"
                leading={<Paperclip />}
              >
                {att.filename || att.stageId}
              </Chip>
            ))}
          </div>
        )}

        {outbound.status === 'unknown' && (
          <p data-testid="teams-outbound-unknown-hint" className="mt-1.5 text-aux text-warn">
            {t('teams.outbound.unknownReconcileHint')}
          </p>
        )}

        {failure && (
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-2 text-aux">
            <p
              data-testid="teams-outbound-error"
              className={cn(
                'min-w-0 flex-1 basis-48 break-words',
                uncertain ? 'text-warn' : 'text-fail'
              )}
            >
              {failure.message}
            </p>
            {failure.details !== '' && <CopyDetailsButton details={failure.details} />}
          </div>
        )}
      </article>
    </div>
  )
}
