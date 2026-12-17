import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertCircle,
  CheckCheck,
  Clock,
  CornerUpLeft,
  HelpCircle,
  Loader2,
  RotateCcw,
  Trash2,
  Undo2
} from 'lucide-react'

import type {
  TeamsMessageDto,
  TeamsMessageLayout,
  TeamsOutboundItemDto
} from '@shared/api/teams'
import { Button } from '@shared/components/ui/button'
import { cn } from '@shared/lib/cn'
import { enumLabel } from '@shared/lib/enumLabel'

import {
  TEAMS_RICH_HTML_CLASS,
  cleanTeamsHumanLabel,
  formatTeamsTimestamp,
  renderTeamsMarkdownToHtml
} from './teamsMessageHelpers'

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
  requiresAudienceConfirm = false,
  onCancel,
  onRetry,
  onDiscard
}: TeamsOutboundItemProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const [retryAudienceConfirmed, setRetryAudienceConfirmed] = useState(false)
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

  const badgeTone =
    outbound.status === 'failed'
      ? 'bg-danger/15 text-danger'
      : outbound.status === 'sent'
        ? 'bg-ok/15 text-ok'
        : outbound.status === 'unknown' || outbound.status === 'queued'
          ? 'bg-warn/15 text-warn'
          : 'bg-ink-4 text-ink-fg-2'

  const alignRight = messageLayout === 'split'
  const renderedBodyHtml = useMemo(
    () => (outbound.bodyMarkdown.trim() ? renderTeamsMarkdownToHtml(outbound.bodyMarkdown) : ''),
    [outbound.bodyMarkdown]
  )

  return (
    <div className={cn(compact ? 'px-3 py-1.5' : 'px-5 py-1.5')}>
      <article
        data-testid="teams-outbound-item"
        data-teams-outbound-id={outbound.outboundId}
        data-teams-outbound-status={outbound.status}
        data-align={alignRight ? 'right' : 'left'}
        className={cn(
          'rounded-2xl border px-3.5 py-2.5 shadow-2xs',
          alignRight
            ? 'ml-auto max-w-[78%] rounded-tr-sm border-coral/30 bg-coral/[0.08]'
            : 'border-ink-border-soft border-l-2 bg-ink-2/70',
          outbound.status === 'failed'
            ? 'border-danger/50'
            : outbound.status === 'unknown'
              ? 'border-warn/50'
              : undefined
        )}
      >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            title={statusLabel.title}
            data-testid="teams-outbound-status-badge"
            className={cn(
              'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-aux font-medium',
              badgeTone
            )}
          >
            {outbound.status === 'sending' && <Loader2 size={11} className="animate-spin" />}
            {outbound.status === 'queued' && <Clock size={11} aria-hidden="true" />}
            {outbound.status === 'sent' && <CheckCheck size={11} aria-hidden="true" />}
            {outbound.status === 'unknown' && <HelpCircle size={11} aria-hidden="true" />}
            {outbound.status === 'failed' && <AlertCircle size={11} aria-hidden="true" />}
            <span>{statusLabel.text}</span>
          </span>

          {outbound.status === 'queued' && (
            <span data-testid="teams-outbound-countdown" className="text-aux text-ink-fg-2">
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
              className="h-6 gap-1 px-2 text-aux"
            >
              <Undo2 size={11} aria-hidden="true" />
              <span>{t('teams.outbound.undo')}</span>
            </Button>
          )}

          {outbound.status === 'failed' && onRetry && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="teams-outbound-retry-btn"
              pending={retrying}
              disabled={discarding || (requiresAudienceConfirm && !retryAudienceConfirmed)}
              onClick={() =>
                onRetry(
                  outbound.outboundId,
                  requiresAudienceConfirm ? retryAudienceConfirmed : undefined
                )
              }
              className="h-6 gap-1 px-2 text-aux"
            >
              <RotateCcw size={11} aria-hidden="true" />
              <span>{t('teams.outbound.retry')}</span>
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
              className="h-6 gap-1 px-2 text-aux text-ink-fg-2"
            >
              <Trash2 size={11} aria-hidden="true" />
              <span>{t('teams.outbound.discard')}</span>
            </Button>
          )}

          <time className="font-mono text-micro text-ink-fg-3">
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
          className="mt-2 h-1 w-full overflow-hidden rounded-full bg-ink-4/70"
        >
          <div
            data-testid="teams-outbound-progress-fill"
            className="h-full w-full origin-left rounded-full bg-coral/100 transition-transform duration-100 ease-linear"
            style={{ transform: `scaleX(${progressRatio.toFixed(4)})` }}
          />
        </div>
      )}

      {(outbound.quotedMessageId !== null || outbound.replyRootId !== null) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-aux text-ink-fg-3">
          <CornerUpLeft size={11} className="shrink-0 text-coral/80" aria-hidden="true" />
          {outbound.quotedMessageId !== null && (
            <span className="max-w-full truncate">
              {t('teams.composer.replyingQuote', {
                sender: quotedMessage
                  ? cleanTeamsHumanLabel(quotedMessage.senderName) || t('teams.message.unknownSender')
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

      {renderedBodyHtml ? (
        <div
          data-testid="teams-outbound-body"
          className={cn(
            'mt-1.5 break-words text-body leading-relaxed text-ink-fg-1',
            TEAMS_RICH_HTML_CLASS
          )}
          dangerouslySetInnerHTML={{ __html: renderedBodyHtml }}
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
            <span
              key={`${m.mri}-${m.displayName}`}
              className="rounded bg-coral/12 px-1.5 py-0.5 text-aux text-coral"
            >
              @{m.displayName}
            </span>
          ))}
        </div>
      )}

      {outbound.attachments && outbound.attachments.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {outbound.attachments.map((att) => (
            <span
              key={att.stageId}
              data-testid="teams-outbound-attachment-chip"
              className="rounded border border-ink-border bg-ink-3 px-2 py-0.5 text-aux text-ink-fg-2"
            >
              {att.filename || att.stageId}
            </span>
          ))}
        </div>
      )}

      {outbound.status === 'unknown' && (
        <p data-testid="teams-outbound-unknown-hint" className="mt-1.5 text-aux text-warn">
          {t('teams.outbound.unknownReconcileHint')}
        </p>
      )}

      {outbound.status === 'failed' && requiresAudienceConfirm && onRetry && (
        <label className="mt-1.5 flex cursor-pointer items-center gap-1.5 rounded bg-warn/12 px-2 py-1 text-aux text-warn">
          <input
            type="checkbox"
            data-testid="teams-outbound-retry-audience-confirm"
            checked={retryAudienceConfirmed}
            onChange={(e) => setRetryAudienceConfirmed(e.target.checked)}
          />
          <span>{t('teams.outbound.retryAudienceConfirm')}</span>
        </label>
      )}

      {outbound.status === 'failed' && (outbound.errorMessage || outbound.errorCode) && (
        <p data-testid="teams-outbound-error" className="mt-1.5 text-aux text-danger">
          {[outbound.errorCode, outbound.errorMessage].filter(Boolean).join(': ')}
        </p>
      )}
      </article>
    </div>
  )
}
