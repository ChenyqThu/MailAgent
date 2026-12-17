import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'
import DOMPurify, { type Config as DOMPurifyConfig } from 'dompurify'
import { MessageSquareMore } from 'lucide-react'

import type { TeamsSearchHitDto } from '@shared/api/teams'
import { RowHint } from '@shared/components/command/PaletteRowHint'
import {
  cleanTeamsHumanLabel,
  redactTeamsSensitiveUrls
} from '@shared/components/teams/teamsMessageHelpers'
import { formatRelativeTime } from '@shared/format'
import { cn } from '@shared/lib/cn'
import { enumLabel } from '@shared/lib/enumLabel'
import { highlightTerms } from '@shared/lib/highlight_terms'
import { useTeamsWorkspace } from '@shared/state/teams'

const SNIPPET_PURIFY: DOMPurifyConfig = { ALLOWED_TAGS: ['mark'], ALLOWED_ATTR: [] }

function formatTeamsHitTime(sentAtMs: number | null | undefined, locale: string): string {
  if (!sentAtMs || !Number.isFinite(sentAtMs)) return ''
  try {
    return formatRelativeTime(new Date(sentAtMs).toISOString(), locale)
  } catch {
    return ''
  }
}

export interface TeamsHitRowProps {
  hit: TeamsSearchHitDto
  flatIdx: number
  selected: boolean
  setHighlight(idx: number): void
  queryTerms: ReadonlyArray<string>
  onActivate?(): void
}

export function TeamsHitRow({
  hit,
  flatIdx,
  selected,
  setHighlight,
  queryTerms,
  onActivate
}: TeamsHitRowProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const locale = i18n.resolvedLanguage ?? i18n.language ?? 'zh-CN'

  const safeTitle =
    cleanTeamsHumanLabel(hit.conversationDisplayName) || t('palette.teams.unknownConversation')
  const safeSender = cleanTeamsHumanLabel(hit.senderName) || t('palette.teams.unknownSender')
  const safeSubject = cleanTeamsHumanLabel(hit.subject)
  const chatTypeLabel = enumLabel(t, 'teams.chatType', hit.chatType, { onUnknown: 'generic' })
  const time = formatTeamsHitTime(hit.sentAtMs, locale)

  const titleHtml = useMemo(
    () => DOMPurify.sanitize(highlightTerms(safeTitle, queryTerms), SNIPPET_PURIFY),
    [safeTitle, queryTerms]
  )

  const snippetHtml = useMemo(() => {
    const raw = redactTeamsSensitiveUrls((hit.snippet || hit.contentText || '').trim())
    if (!raw) return ''
    if (/<\/?mark>/i.test(raw)) {
      return DOMPurify.sanitize(raw, SNIPPET_PURIFY)
    }
    return DOMPurify.sanitize(highlightTerms(raw, queryTerms), SNIPPET_PURIFY)
  }, [hit.snippet, hit.contentText, queryTerms])

  const handleClick = (): void => {
    if (onActivate) {
      onActivate()
      return
    }
    useTeamsWorkspace.getState().selectConversation(hit.conversationId, {
      title: safeTitle,
      focusMessageId: hit.messageId
    })
    void navigate({ to: '/teams' })
  }

  return (
    <li
      role="option"
      id={`palette-opt-${flatIdx}`}
      data-flat-idx={flatIdx}
      aria-selected={selected}
      onMouseEnter={() => setHighlight(flatIdx)}
      onClick={handleClick}
      className={cn('pal-row items-start', selected && 'is-selected')}
    >
      <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center text-ink-fg-2">
        <MessageSquareMore size={14} strokeWidth={1.75} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span
            className="min-w-0 truncate text-body font-medium text-ink-fg [&_mark]:rounded [&_mark]:bg-coral/25 [&_mark]:px-0.5 [&_mark]:text-ink-fg"
            dangerouslySetInnerHTML={{ __html: titleHtml || safeTitle }}
          />
          {chatTypeLabel.text && (
            <span
              title={chatTypeLabel.title}
              className="shrink-0 rounded-[3px] border border-ink-border-soft bg-ink-fg/[0.04] px-1 py-px text-[10px] leading-none text-ink-fg-2"
            >
              {chatTypeLabel.text}
            </span>
          )}
          <span className="min-w-0 truncate text-aux text-ink-fg-2">{safeSender}</span>
          {time && (
            <span className="ml-auto shrink-0 font-mono text-meta tabular-nums text-ink-fg-2">
              {time}
            </span>
          )}
        </div>
        {safeSubject && (
          <div className="mt-0.5 truncate text-aux text-ink-fg-1">{safeSubject}</div>
        )}
        {snippetHtml && (
          <div
            className="mt-1 line-clamp-2 text-meta text-ink-fg-2 [&_mark]:rounded [&_mark]:bg-coral/15 [&_mark]:px-0.5 [&_mark]:text-ink-fg-1"
            dangerouslySetInnerHTML={{ __html: snippetHtml }}
          />
        )}
      </div>
      <RowHint label={t('palette.kbd.open')} />
    </li>
  )
}
