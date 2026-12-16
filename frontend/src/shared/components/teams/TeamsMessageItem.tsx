import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  BookmarkPlus,
  Briefcase,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CornerUpLeft,
  ExternalLink,
  FileText,
  ImageOff,
  Link2,
  Loader2,
  MessageSquare,
  Phone,
  Reply,
  Sparkles,
  Trash2,
  Wand2
} from 'lucide-react'

import {
  getTeamsApi,
  resolveTeamsMediaUrl,
  type TeamsAttachmentDto,
  type TeamsMessageDto,
  type TeamsMessageLayout
} from '@shared/api/teams'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { openExternalUrl } from '@shared/ipc/client'
import { cn } from '@shared/lib/cn'
import { enumLabel } from '@shared/lib/enumLabel'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'

import { TeamsAvatar } from './TeamsAvatar'
import {
  TeamsCreateMatterFromMessageDialog,
  TeamsLinkMessageToMatterDialog,
  type TeamsMatterActionTarget
} from './TeamsMessageMatterActions'
import {
  cleanTeamsHumanLabel,
  formatTeamsTimeShort,
  formatTeamsTimestamp,
  parseTeamsReactions,
  sanitizeTeamsHtml
} from './teamsMessageHelpers'

function SaveToLibraryButton({
  attachmentId
}: {
  attachmentId: number
}): React.ReactElement {
  const { t } = useTranslation()
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  const handleSave = async (e: React.MouseEvent): Promise<void> => {
    e.preventDefault()
    e.stopPropagation()
    if (saving || saved) return
    const api = getTeamsApi()
    if (typeof api.saveAttachmentToLibrary !== 'function') return
    setSaving(true)
    try {
      const res = await api.saveAttachmentToLibrary(attachmentId)
      setSaved(true)
      toastSuccess(
        res.alreadyArchived
          ? t('teams.attachment.alreadyInLibraryToast')
          : t('teams.attachment.savedToLibraryToast')
      )
    } catch (error) {
      toastFailure({ title: t('teams.attachment.saveToLibraryFailed'), error, t })
    } finally {
      setSaving(false)
    }
  }

  return (
    <button
      type="button"
      data-testid="teams-att-save-library-btn"
      disabled={saving || saved}
      onClick={(e) => {
        void handleSave(e)
      }}
      className={cn(
        'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-aux transition-colors',
        saved
          ? 'bg-ok/15 text-ok'
          : 'bg-ink-3/80 text-ink-fg-2 hover:bg-coral/15 hover:text-coral disabled:opacity-60'
      )}
    >
      {saving ? (
        <Loader2 size={11} className="animate-spin" aria-hidden="true" />
      ) : saved ? (
        <Check size={11} aria-hidden="true" />
      ) : (
        <BookmarkPlus size={11} aria-hidden="true" />
      )}
      <span>
        {saved ? t('teams.attachment.savedToLibrary') : t('teams.attachment.saveToLibrary')}
      </span>
    </button>
  )
}

function TeamsLazyImage({
  attachment
}: {
  attachment: TeamsAttachmentDto
}): React.ReactElement {
  const { t } = useTranslation()
  const [failed, setFailed] = useState(false)

  if (attachment.cacheState === 'gone' || failed) {
    return (
      <div className="inline-flex items-center gap-1.5 rounded-md border border-dashed border-ink-border bg-ink-2/60 px-2.5 py-1.5 text-aux text-ink-fg-3">
        <ImageOff size={13} aria-hidden="true" />
        <span>{t('teams.message.mediaGone')}</span>
      </div>
    )
  }

  const src = resolveTeamsMediaUrl(attachment.mediaUrl, attachment.id)
  return (
    <div className="inline-flex flex-col items-start gap-1">
      <a
        href={src}
        target="_blank"
        rel="noopener noreferrer"
        className="block max-w-sm overflow-hidden rounded-md border border-ink-border bg-ink-2"
      >
        <img
          src={src}
          alt={attachment.name ?? t('teams.message.imageAlt')}
          loading="lazy"
          onError={() => setFailed(true)}
          className="max-h-72 w-auto object-contain"
        />
      </a>
      <SaveToLibraryButton attachmentId={attachment.id} />
    </div>
  )
}

function TeamsAttachmentChip({
  attachment
}: {
  attachment: TeamsAttachmentDto
}): React.ReactElement {
  const { t } = useTranslation()
  const isGone = attachment.cacheState === 'gone'
  const kindLabel = enumLabel(t, 'teams.attachment.kind', attachment.kind, {
    onUnknown: 'generic'
  })
  return (
    <div
      className={cn(
        'inline-flex items-center gap-1.5 rounded-[var(--r-ctl)] border px-2.5 py-1 text-aux',
        isGone
          ? 'border-dashed border-ink-border text-ink-fg-3'
          : 'border-ink-border bg-ink-2 text-ink-fg-1'
      )}
    >
      <FileText size={12} className="shrink-0 text-ink-fg-3" aria-hidden="true" />
      <span className="max-w-[200px] truncate">{attachment.name ?? kindLabel.text}</span>
      {isGone ? (
        <span className="text-ink-fg-3">({t('teams.message.mediaGone')})</span>
      ) : (
        <SaveToLibraryButton attachmentId={attachment.id} />
      )}
    </div>
  )
}

export function TeamsSystemEventsGroup({
  events
}: {
  events: readonly TeamsMessageDto[]
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const hasCall = events.some((e) => e.kind === 'call')
  const Icon = hasCall ? Phone : Sparkles

  if (events.length === 1) {
    const ev = events[0]
    return (
      <div className="flex justify-center px-5 py-1.5">
        <div
          data-testid="teams-system-single"
          className="inline-flex max-w-[85%] items-center gap-1.5 rounded-full border border-ink-border-soft/60 bg-ink-2/70 px-3 py-0.5 text-aux text-ink-fg-3"
        >
          <Icon size={11} className="shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">{ev.contentText || ev.messageType}</span>
          <span className="shrink-0 font-mono text-micro tabular-nums opacity-75">
            {formatTeamsTimeShort(ev.sentAtMs, i18n.language)}
          </span>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col items-center px-5 py-1.5">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="inline-flex items-center gap-1.5 rounded-full border border-ink-border-soft bg-ink-2/70 px-3 py-0.5 text-aux text-ink-fg-2 transition-colors hover:bg-ink-3 hover:text-ink-fg"
      >
        {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <Icon size={12} aria-hidden="true" />
        <span>{t('teams.message.systemGroup', { count: events.length })}</span>
      </button>
      {expanded && (
        <div className="mt-1.5 w-full max-w-lg space-y-1 rounded-[var(--r-ctl)] border border-ink-border-soft/70 bg-ink-2/50 px-3 py-2">
          {events.map((ev) => (
            <div
              key={ev.messageId}
              className="flex items-baseline justify-between gap-2 text-aux text-ink-fg-3"
            >
              <span className="min-w-0 break-words">{ev.contentText || ev.messageType}</span>
              <span className="shrink-0 font-mono text-micro tabular-nums">
                {formatTeamsTimestamp(ev.sentAtMs, i18n.language)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export interface TeamsMessageItemProps {
  message: TeamsMessageDto
  isChannelPost: boolean
  isHighlighted?: boolean
  groupedWithPrev?: boolean
  compact?: boolean
  messageLayout?: TeamsMessageLayout
  avatarRefreshNonce?: number
  onJumpToMessage?: (messageId: number) => void
  onQuoteReply?: (message: TeamsMessageDto) => void
  onThreadReply?: (rootMessageId: number, preview: string) => void
  onAiDraftReply?: (message: TeamsMessageDto) => void
  onRecallMessage?: (message: TeamsMessageDto) => void
  onCreateMatter?: (message: TeamsMessageDto) => void
  onLinkMatter?: (message: TeamsMessageDto) => void
}

export function TeamsMessageItem({
  message,
  isChannelPost,
  isHighlighted = false,
  groupedWithPrev = false,
  compact = false,
  messageLayout = 'split',
  avatarRefreshNonce = 0,
  onJumpToMessage,
  onQuoteReply,
  onThreadReply,
  onAiDraftReply,
  onRecallMessage,
  onCreateMatter,
  onLinkMatter
}: TeamsMessageItemProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const [repliesExpanded, setRepliesExpanded] = useState(false)
  const [fallbackMatterAction, setFallbackMatterAction] = useState<{
    mode: 'create' | 'link'
    target: TeamsMatterActionTarget
  } | null>(null)

  const buildFallbackTarget = (msg: TeamsMessageDto): TeamsMatterActionTarget => ({
    conversationId: msg.conversationId,
    conversationTitle: msg.conversationId,
    messageId: msg.messageId,
    senderMri: msg.senderMri,
    senderName: msg.senderName,
    contentText: msg.contentText,
    subject: msg.subject,
    teamsWebUrl: msg.teamsWebUrl
  })

  const sanitizedHtml = useMemo(() => {
    if (message.deletedAtMs !== null || !message.contentHtml) return null
    const clean = sanitizeTeamsHtml(message.contentHtml, message.attachments)
    return clean.length > 0 ? clean : null
  }, [message.deletedAtMs, message.contentHtml, message.attachments])

  const reactions = useMemo(() => parseTeamsReactions(message.reactions), [message.reactions])

  const imageAttachments = message.attachments.filter((a) => a.kind === 'image')
  const nonImageAttachments = message.attachments.filter((a) => a.kind !== 'image')
  const htmlHasImages = sanitizedHtml !== null && sanitizedHtml.includes('<img')
  const standaloneImages = htmlHasImages ? [] : imageAttachments

  const isDeleted = message.deletedAtMs !== null
  const isEdited = !isDeleted && message.editedAtMs !== null
  const replyCount = message.replies?.length || message.replyCount || 0
  const senderLabel = cleanTeamsHumanLabel(message.senderName) || t('teams.message.unknownSender')

  const extraMentions = useMemo(() => {
    if (!message.mentions || message.mentions.length === 0) return []
    const textLower = message.contentText.toLowerCase()
    return message.mentions.filter((m) => {
      const label = (m.displayText || '').trim().toLowerCase()
      if (!label) return false
      return !textLower.includes(`@${label}`) && !textLower.includes(label)
    })
  }, [message.mentions, message.contentText])

  const isSplit = messageLayout === 'split'
  const alignRight = isSplit && message.isFromMe

  const messageContent = (
    <>
      {isChannelPost && message.subject && !isDeleted && (
        <h4 className="mt-1 text-lead font-semibold text-ink-fg">{message.subject}</h4>
      )}

      {isDeleted ? (
        <div
          data-testid="teams-tombstone-marker"
          className="mt-0.5 inline-flex items-center gap-1.5 text-aux italic text-ink-fg-3"
        >
          <Trash2 size={12} aria-hidden="true" />
          <span>{t('teams.message.deleted')}</span>
        </div>
      ) : (
        <>
          {message.quotedMessageId !== null && (
            <button
              type="button"
              data-testid="teams-quote-jump"
              onClick={() => onJumpToMessage?.(message.quotedMessageId as number)}
              className={cn(
                'mb-1.5 flex w-full items-start gap-2 rounded-[var(--r-ctl)] border border-l-2 border-l-coral/70 px-3 py-1.5 text-left text-aux text-ink-fg-2 transition-colors hover:text-ink-fg',
                alignRight
                  ? 'border-coral/25 bg-ink-2/75 hover:bg-ink-2'
                  : 'border-ink-border-soft bg-ink-3/70 hover:bg-ink-4/60'
              )}
            >
              <CornerUpLeft size={12} className="mt-0.5 shrink-0 text-coral/80" />
              <span className="line-clamp-2 min-w-0 break-words">
                {message.quotedPreview || t('teams.message.quotedFallback')}
              </span>
            </button>
          )}

          {sanitizedHtml ? (
            <div
              className="break-words text-body leading-relaxed text-ink-fg-1 [&_a]:text-coral [&_a]:underline [&_blockquote]:my-1.5 [&_blockquote]:rounded-[var(--r-ctl)] [&_blockquote]:border-l-2 [&_blockquote]:border-ink-border [&_blockquote]:bg-ink-2/80 [&_blockquote]:px-3 [&_blockquote]:py-1.5 [&_ol]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-0.5 [&_pre]:my-1.5 [&_pre]:overflow-x-auto [&_pre]:rounded-[var(--r-ctl)] [&_pre]:border [&_pre]:border-ink-border-soft [&_pre]:bg-ink-2 [&_pre]:p-2.5 [&_pre]:text-micro [&_ul]:my-1 [&_ul]:list-disc [&_ul]:pl-5"
              dangerouslySetInnerHTML={{ __html: sanitizedHtml }}
            />
          ) : (
            <p className="whitespace-pre-wrap break-words text-body leading-relaxed text-ink-fg-1">
              {message.contentText}
            </p>
          )}

          {extraMentions.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {extraMentions.map((m) => (
                <span
                  key={`${m.ordinal}-${m.targetMri ?? m.displayText}`}
                  className={cn(
                    'rounded px-1.5 py-0.5 text-aux',
                    m.mentionType === 'everyone' ||
                      m.mentionType === 'team' ||
                      m.mentionType === 'channel'
                      ? 'bg-warn/15 text-warn'
                      : 'bg-coral/12 text-coral'
                  )}
                >
                  @{m.displayText}
                </span>
              ))}
            </div>
          )}

          {standaloneImages.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {standaloneImages.map((att) => (
                <TeamsLazyImage key={att.id} attachment={att} />
              ))}
            </div>
          )}

          {nonImageAttachments.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {nonImageAttachments.map((att) => (
                <TeamsAttachmentChip key={att.id} attachment={att} />
              ))}
            </div>
          )}

          {reactions.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {reactions.map((r) => (
                <span
                  key={r.key}
                  data-testid="teams-reaction-pill"
                  className="inline-flex items-center gap-1 rounded-full border border-ink-border-soft bg-ink-2 px-2 py-0.5 text-aux text-ink-fg-1"
                >
                  <span>{r.emoji}</span>
                  <span className="font-mono text-micro tabular-nums text-ink-fg-2">
                    {r.count}
                  </span>
                </span>
              ))}
            </div>
          )}
        </>
      )}
    </>
  )

  return (
    <article
      data-teams-message-id={message.messageId}
      data-align={alignRight ? 'right' : 'left'}
      className={cn(
        'group relative transition-colors duration-fast',
        !isSplit && 'hover:bg-ink-2/60',
        compact
          ? groupedWithPrev
            ? 'px-3 py-1'
            : 'px-3 pt-2.5 pb-1.5'
          : groupedWithPrev
            ? 'px-5 py-1'
            : 'px-5 pt-3 pb-1.5',
        isChannelPost && !groupedWithPrev && 'border-t border-ink-border-soft/50 pt-3.5',
        !isSplit && message.mentionsMe && !isDeleted && 'border-l-2 border-l-coral bg-coral/[0.04]',
        isHighlighted && 'bg-coral/[0.12] ring-1 ring-inset ring-coral/40'
      )}
    >
      {/* Floating hover action toolbar */}
      {(!isDeleted || Boolean(message.teamsWebUrl)) && (
        <div
          className={cn(
            'absolute top-1.5 z-10 flex items-center gap-0.5 rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-1 py-0.5 shadow-xs',
            alignRight ? 'left-4' : 'right-4',
            'opacity-0 transition-opacity duration-fast group-hover:opacity-100 focus-within:opacity-100'
          )}
        >
          {!isDeleted && onQuoteReply && (
            <HoverTip asChild text={t('teams.message.quoteReply')}>
              <button
                type="button"
                data-testid="teams-msg-quote-btn"
                aria-label={t('teams.message.quoteReply')}
                onClick={() => onQuoteReply(message)}
                className="rounded p-1 text-ink-fg-2 transition-colors hover:bg-ink-3 hover:text-ink-fg"
              >
                <CornerUpLeft size={12} />
              </button>
            </HoverTip>
          )}
          {!isDeleted && isChannelPost && message.threadRootId === null && onThreadReply && (
            <HoverTip asChild text={t('teams.message.replyInThread')}>
              <button
                type="button"
                data-testid="teams-msg-thread-reply-btn"
                aria-label={t('teams.message.replyInThread')}
                onClick={() =>
                  onThreadReply(
                    message.messageId,
                    message.subject || message.contentText || t('teams.message.quotedFallback')
                  )
                }
                className="rounded p-1 text-ink-fg-2 transition-colors hover:bg-ink-3 hover:text-ink-fg"
              >
                <Reply size={12} />
              </button>
            </HoverTip>
          )}
          {!isDeleted && onAiDraftReply && (
            <HoverTip asChild text={t('teams.message.aiDraftReply')}>
              <button
                type="button"
                data-testid="teams-msg-ai-reply-btn"
                aria-label={t('teams.message.aiDraftReply')}
                onClick={() => onAiDraftReply(message)}
                className="rounded p-1 text-coral transition-colors hover:bg-coral/15"
              >
                <Wand2 size={12} />
              </button>
            </HoverTip>
          )}
          {!isDeleted && (
            <>
              <HoverTip asChild text={t('teams.matterLink.createMatterAction')}>
                <button
                  type="button"
                  data-testid="teams-msg-create-matter-btn"
                  aria-label={t('teams.matterLink.createMatterAction')}
                  onClick={() => {
                    if (onCreateMatter) onCreateMatter(message)
                    else
                      setFallbackMatterAction({
                        mode: 'create',
                        target: buildFallbackTarget(message)
                      })
                  }}
                  className="rounded p-1 text-ink-fg-2 transition-colors hover:bg-ink-3 hover:text-ink-fg"
                >
                  <Briefcase size={12} />
                </button>
              </HoverTip>
              <HoverTip asChild text={t('teams.matterLink.linkExistingAction')}>
                <button
                  type="button"
                  data-testid="teams-msg-link-matter-btn"
                  aria-label={t('teams.matterLink.linkExistingAction')}
                  onClick={() => {
                    if (onLinkMatter) onLinkMatter(message)
                    else
                      setFallbackMatterAction({
                        mode: 'link',
                        target: buildFallbackTarget(message)
                      })
                  }}
                  className="rounded p-1 text-ink-fg-2 transition-colors hover:bg-ink-3 hover:text-ink-fg"
                >
                  <Link2 size={12} />
                </button>
              </HoverTip>
            </>
          )}
          {!isDeleted && message.isFromMe && onRecallMessage && (
            <HoverTip asChild text={t('teams.message.recall')}>
              <button
                type="button"
                data-testid="teams-msg-recall-btn"
                aria-label={t('teams.message.recall')}
                onClick={() => onRecallMessage(message)}
                className="rounded p-1 text-ink-fg-2 transition-colors hover:bg-danger/15 hover:text-danger"
              >
                <Trash2 size={12} />
              </button>
            </HoverTip>
          )}
          {message.teamsWebUrl && (
            <HoverTip asChild text={t('teams.message.openInTeams')}>
              <button
                type="button"
                aria-label={t('teams.message.openInTeams')}
                onClick={() => openExternalUrl(message.teamsWebUrl)}
                className="rounded p-1 text-ink-fg-2 transition-colors hover:bg-ink-3 hover:text-ink-fg"
              >
                <ExternalLink size={12} />
              </button>
            </HoverTip>
          )}
        </div>
      )}

      {alignRight ? (
        <div className="flex flex-col items-end">
          {!groupedWithPrev && (
            <div className="mb-1 flex flex-wrap items-baseline justify-end gap-2">
              {message.importance === 'high' || message.importance === 'urgent' ? (
                <span className="rounded bg-warn/15 px-1.5 py-0.5 font-mono text-micro font-medium text-warn">
                  {message.importance.toUpperCase()}
                </span>
              ) : null}
              {isEdited && (
                <span data-testid="teams-edited-marker" className="text-aux text-ink-fg-3">
                  {t('teams.message.edited')}
                </span>
              )}
              <time className="font-mono text-micro tabular-nums text-ink-fg-3">
                {formatTeamsTimestamp(message.sentAtMs, i18n.language)}
              </time>
              {message.isFromMe && !isDeleted && (
                <span
                  data-testid="teams-msg-sent-badge"
                  className="inline-flex items-center gap-0.5 text-aux text-ok"
                >
                  <CheckCheck size={11} aria-hidden="true" />
                  <span>{t('teams.outbound.status.sent')}</span>
                </span>
              )}
            </div>
          )}

          {groupedWithPrev && (
            <div className="mb-0.5 flex items-center justify-end gap-1.5">
              {isEdited && (
                <span data-testid="teams-edited-marker" className="text-aux text-ink-fg-3">
                  {t('teams.message.edited')}
                </span>
              )}
              <span className="font-mono text-micro tabular-nums text-ink-fg-3 opacity-0 transition-opacity duration-fast group-hover:opacity-100">
                {formatTeamsTimeShort(message.sentAtMs, i18n.language)}
              </span>
            </div>
          )}

          <div className="max-w-[78%] rounded-2xl rounded-tr-sm border border-coral/25 bg-coral/[0.10] px-3.5 py-2 text-ink-fg shadow-2xs">
            {messageContent}
          </div>

          {isChannelPost && replyCount > 0 && (
            <div className="mt-2 max-w-[78%] border-t border-ink-border-soft/60 pt-2">
              <button
                type="button"
                data-testid="teams-channel-replies-toggle"
                onClick={() => setRepliesExpanded((v) => !v)}
                aria-expanded={repliesExpanded}
                className="inline-flex items-center gap-1.5 text-aux font-medium text-coral hover:underline"
              >
                {repliesExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <MessageSquare size={12} />
                <span>
                  {repliesExpanded
                    ? t('teams.channel.hideReplies', { count: replyCount })
                    : t('teams.channel.showReplies', { count: replyCount })}
                </span>
              </button>
              {repliesExpanded && message.replies && (
                <div className="mt-2 space-y-1 rounded-[var(--r-card)] border border-ink-border-soft bg-ink-2/50 py-1 text-left">
                  {message.replies.map((reply) => (
                    <TeamsMessageItem
                      key={reply.messageId}
                      message={reply}
                      isChannelPost={false}
                      compact
                      messageLayout="left"
                      avatarRefreshNonce={avatarRefreshNonce}
                      onJumpToMessage={onJumpToMessage}
                      onQuoteReply={onQuoteReply}
                      onAiDraftReply={onAiDraftReply}
                      onRecallMessage={onRecallMessage}
                      onCreateMatter={onCreateMatter}
                      onLinkMatter={onLinkMatter}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="flex items-start gap-2.5">
          {groupedWithPrev ? (
            <div className="flex w-8 shrink-0 justify-end pt-1">
              <span className="font-mono text-micro tabular-nums text-ink-fg-3 opacity-0 transition-opacity duration-fast group-hover:opacity-100">
                {formatTeamsTimeShort(message.sentAtMs, i18n.language)}
              </span>
            </div>
          ) : (
            <TeamsAvatar
              name={senderLabel}
              seed={message.senderMri || senderLabel}
              mri={message.senderMri}
              chatType="oneOnOne"
              size="sm"
              refreshNonce={avatarRefreshNonce}
              className="mt-0.5"
            />
          )}

          <div className="min-w-0 flex-1">
            {!groupedWithPrev && (
              <div className="mb-0.5 flex flex-wrap items-baseline gap-2">
                <span
                  className={cn(
                    'truncate text-body font-semibold',
                    message.isFromMe ? 'text-coral' : 'text-ink-fg'
                  )}
                >
                  {senderLabel}
                </span>
                {message.isFromMe && (
                  <span className="rounded bg-coral/12 px-1.5 py-0.5 text-aux font-medium text-coral">
                    {t('teams.message.meBadge')}
                  </span>
                )}
                {message.kind === 'bot' && (
                  <span className="rounded bg-ink-3 px-1.5 py-0.5 font-mono text-micro text-ink-fg-3">
                    BOT
                  </span>
                )}
                {message.mentionsMe && !isDeleted && (
                  <span
                    data-testid="teams-mention-me-badge"
                    className="rounded bg-coral/15 px-1.5 py-0.5 text-aux font-medium text-coral"
                  >
                    {t('teams.message.mentionsMeBadge')}
                  </span>
                )}
                {message.importance === 'high' || message.importance === 'urgent' ? (
                  <span className="rounded bg-warn/15 px-1.5 py-0.5 font-mono text-micro font-medium text-warn">
                    {message.importance.toUpperCase()}
                  </span>
                ) : null}
                <time className="font-mono text-micro tabular-nums text-ink-fg-3">
                  {formatTeamsTimestamp(message.sentAtMs, i18n.language)}
                </time>
                {message.isFromMe && !isDeleted && (
                  <span
                    data-testid="teams-msg-sent-badge"
                    className="inline-flex items-center gap-0.5 text-aux text-ok"
                  >
                    <CheckCheck size={11} aria-hidden="true" />
                    <span>{t('teams.outbound.status.sent')}</span>
                  </span>
                )}
                {isEdited && (
                  <span data-testid="teams-edited-marker" className="text-aux text-ink-fg-3">
                    {t('teams.message.edited')}
                  </span>
                )}
              </div>
            )}

            {groupedWithPrev && isEdited && (
              <span data-testid="teams-edited-marker" className="mr-1.5 text-aux text-ink-fg-3">
                {t('teams.message.edited')}
              </span>
            )}

            {isSplit ? (
              <div
                className={cn(
                  'inline-block max-w-[78%] rounded-2xl rounded-tl-sm border px-3.5 py-2 shadow-2xs',
                  message.mentionsMe && !isDeleted
                    ? 'border-coral/40 bg-coral/[0.06]'
                    : 'border-ink-border-soft bg-ink-2/95'
                )}
              >
                {messageContent}
              </div>
            ) : (
              messageContent
            )}

            {isChannelPost && replyCount > 0 && (
              <div className="mt-2.5 border-t border-ink-border-soft/60 pt-2">
                <button
                  type="button"
                  data-testid="teams-channel-replies-toggle"
                  onClick={() => setRepliesExpanded((v) => !v)}
                  aria-expanded={repliesExpanded}
                  className="inline-flex items-center gap-1.5 text-aux font-medium text-coral hover:underline"
                >
                  {repliesExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  <MessageSquare size={12} />
                  <span>
                    {repliesExpanded
                      ? t('teams.channel.hideReplies', { count: replyCount })
                      : t('teams.channel.showReplies', { count: replyCount })}
                  </span>
                </button>
                {repliesExpanded && message.replies && (
                  <div className="mt-2 space-y-1 rounded-[var(--r-card)] border border-ink-border-soft bg-ink-2/50 py-1">
                    {message.replies.map((reply) => (
                      <TeamsMessageItem
                        key={reply.messageId}
                        message={reply}
                        isChannelPost={false}
                        compact
                        messageLayout="left"
                        avatarRefreshNonce={avatarRefreshNonce}
                        onJumpToMessage={onJumpToMessage}
                        onQuoteReply={onQuoteReply}
                        onAiDraftReply={onAiDraftReply}
                        onRecallMessage={onRecallMessage}
                        onCreateMatter={onCreateMatter}
                        onLinkMatter={onLinkMatter}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {fallbackMatterAction?.mode === 'create' && (
        <TeamsCreateMatterFromMessageDialog
          target={fallbackMatterAction.target}
          onClose={() => setFallbackMatterAction(null)}
        />
      )}
      {fallbackMatterAction?.mode === 'link' && (
        <TeamsLinkMessageToMatterDialog
          target={fallbackMatterAction.target}
          onClose={() => setFallbackMatterAction(null)}
        />
      )}
    </article>
  )
}
