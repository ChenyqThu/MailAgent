import { useRouter } from '@tanstack/react-router'
import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  resolveTeamsMediaUrl,
  type TeamsAttachmentDto,
  type TeamsMessageDto,
  type TeamsMessageLayout
} from '@shared/api/teams'
import {
  Briefcase,
  Check,
  Copy,
  CornerUpLeft,
  ExternalLink,
  FileText,
  ImageOff,
  Link2,
  Phone,
  Reply,
  Sparkles,
  Trash2
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Chip } from '@shared/components/ui/Chip'
import { CollapseChevron } from '@shared/components/ui/collapsible'
import { StatusText } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'
import { openExternalUrl } from '@shared/ipc/client'
import { cn } from '@shared/lib/cn'
import { enumLabel } from '@shared/lib/enumLabel'
import { toastSuccess } from '@shared/state/toast'

import { TeamsAvatar } from './TeamsAvatar'
import { TeamsIconButton } from './TeamsIconButton'
import {
  TeamsCreateMatterFromMessageDialog,
  TeamsLinkMessageToMatterDialog,
  type TeamsMatterActionTarget
} from './TeamsMessageMatterActions'
import {
  TEAMS_BUBBLE_MINE,
  TEAMS_BUBBLE_THEIRS,
  TEAMS_RICH_HTML_CLASS,
  cleanTeamsHumanLabel,
  formatTeamsTimeShort,
  formatTeamsTimestamp,
  parseTeamsReactions,
  renderTeamsMarkdownToHtml,
  sanitizeTeamsHtml
} from './teamsMessageHelpers'

const TOOL_BUTTON = 'size-6 rounded-[var(--r-tag)] [&_svg]:size-3.5'
/** 附件旁边的小按钮，和附件标签同高。 */
const ATTACHMENT_BUTTON = 'h-6 rounded-[var(--r-tag)] px-1.5 font-normal text-ink-fg-2'
const REPLIES_BUTTON = '-ml-1.5 h-6 px-1.5 text-ink-fg-2'

function InLibraryBadge({
  libraryFileId,
  onOpenLibraryFile
}: {
  libraryFileId: string
  onOpenLibraryFile?: (fileId: string) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const router = useRouter({ warn: false })

  const handleOpen = (e: React.MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    if (onOpenLibraryFile) {
      onOpenLibraryFile(libraryFileId)
      return
    }
    void router?.navigate({ to: '/library', search: { file: libraryFileId } as never })
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      data-testid="teams-att-open-library-btn"
      onClick={handleOpen}
      className={ATTACHMENT_BUTTON}
    >
      <Check aria-hidden="true" />
      {t('teams.attachment.inLibrary')}
    </Button>
  )
}

function TeamsLazyImage({
  attachment,
  onPreviewImage,
  onOpenLibraryFile
}: {
  attachment: TeamsAttachmentDto
  onPreviewImage?: (src: string, alt: string) => void
  onOpenLibraryFile?: (fileId: string) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const [failed, setFailed] = useState(false)

  if (attachment.cacheState === 'gone' || failed) {
    return <StatusText icon={<ImageOff />}>{t('teams.message.mediaGone')}</StatusText>
  }

  const src = resolveTeamsMediaUrl(attachment.mediaUrl, attachment.id)
  const alt = attachment.name ?? t('teams.message.imageAlt')
  return (
    <div className="inline-flex flex-col items-start gap-1">
      <Button
        type="button"
        variant="ghost"
        data-testid="teams-img-preview-btn"
        onClick={() => onPreviewImage?.(src, alt)}
        className="block h-auto max-w-sm cursor-zoom-in overflow-hidden p-0"
      >
        <img
          src={src}
          alt={alt}
          loading="lazy"
          onError={() => setFailed(true)}
          className="max-h-72 w-auto object-contain"
        />
      </Button>
      {attachment.libraryFileId != null && (
        <InLibraryBadge
          libraryFileId={String(attachment.libraryFileId)}
          onOpenLibraryFile={onOpenLibraryFile}
        />
      )}
    </div>
  )
}

function TeamsAttachmentChip({
  attachment,
  teamsWebUrl,
  onOpenLibraryFile
}: {
  attachment: TeamsAttachmentDto
  teamsWebUrl?: string | null
  onOpenLibraryFile?: (fileId: string) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const isGone = attachment.cacheState === 'gone'
  const kindLabel = enumLabel(t, 'teams.attachment.kind', attachment.kind, {
    onUnknown: 'generic'
  })
  return (
    <div className="inline-flex min-w-0 max-w-full items-center gap-0.5">
      <Chip leading={<FileText />} className="max-w-[240px]">
        {attachment.name ?? kindLabel.text}
      </Chip>
      {isGone ? (
        <span className="px-1.5 text-aux text-ink-fg-2">{t('teams.message.mediaGone')}</span>
      ) : attachment.libraryFileId != null ? (
        <InLibraryBadge
          libraryFileId={String(attachment.libraryFileId)}
          onOpenLibraryFile={onOpenLibraryFile}
        />
      ) : teamsWebUrl ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="teams-att-open-teams-btn"
          onClick={() => openExternalUrl(teamsWebUrl)}
          className={ATTACHMENT_BUTTON}
        >
          <ExternalLink aria-hidden="true" />
          {t('teams.message.openInTeams')}
        </Button>
      ) : null}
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
  const callIcon = events.some((e) => e.kind === 'call') ? (
    <Phone size={14} className="shrink-0" aria-hidden="true" />
  ) : null

  if (events.length === 1) {
    const ev = events[0]
    return (
      <div className="flex justify-center px-5 py-1.5">
        <div
          data-testid="teams-system-single"
          className="inline-flex max-w-[85%] items-center gap-1.5 text-aux text-ink-fg-2"
        >
          {callIcon}
          <span className="min-w-0 truncate">{ev.contentText || ev.messageType}</span>
          <span className="shrink-0 tabular-nums">
            {formatTeamsTimeShort(ev.sentAtMs, i18n.language)}
          </span>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col items-center px-5 py-1.5">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="font-normal text-ink-fg-2"
      >
        <CollapseChevron expanded={expanded} />
        {callIcon}
        {t('teams.message.systemGroup', { count: events.length })}
      </Button>
      {expanded && (
        <Surface padding="none" className="mt-1 w-full max-w-lg space-y-1 px-3 py-2">
          {events.map((ev) => (
            <div
              key={ev.messageId}
              className="flex items-baseline justify-between gap-2 text-aux text-ink-fg-2"
            >
              <span className="min-w-0 break-words">{ev.contentText || ev.messageType}</span>
              <span className="shrink-0 tabular-nums">
                {formatTeamsTimestamp(ev.sentAtMs, i18n.language)}
              </span>
            </div>
          ))}
        </Surface>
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
  /** 频道回复是否展开。列表滚动时会卸载这一条，所以由会话页记着。 */
  repliesExpanded?: boolean
  onToggleReplies?: (messageId: number) => void
  onJumpToMessage?: (messageId: number) => void
  onQuoteReply?: (message: TeamsMessageDto) => void
  onThreadReply?: (rootMessageId: number, preview: string) => void
  onAiDraftReply?: (message: TeamsMessageDto) => void
  onRecallMessage?: (message: TeamsMessageDto) => void
  onCreateMatter?: (message: TeamsMessageDto) => void
  onLinkMatter?: (message: TeamsMessageDto) => void
  onPreviewImage?: (src: string, alt: string) => void
  onOpenLibraryFile?: (fileId: string) => void
}

export function TeamsMessageItem({
  message,
  isChannelPost,
  isHighlighted = false,
  groupedWithPrev = false,
  compact = false,
  messageLayout = 'split',
  avatarRefreshNonce = 0,
  repliesExpanded = false,
  onToggleReplies,
  onJumpToMessage,
  onQuoteReply,
  onThreadReply,
  onAiDraftReply,
  onRecallMessage,
  onCreateMatter,
  onLinkMatter,
  onPreviewImage,
  onOpenLibraryFile
}: TeamsMessageItemProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const [fallbackMatterAction, setFallbackMatterAction] = useState<{
    mode: 'create' | 'link'
    target: TeamsMatterActionTarget
  } | null>(null)

  const buildFallbackTarget = (msg: TeamsMessageDto): TeamsMatterActionTarget => ({
    conversationId: msg.conversationId,
    conversationTitle: t('teams.untitled.default'),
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

  const displayHtml = useMemo(() => {
    if (message.deletedAtMs !== null) return null
    if (sanitizedHtml) return sanitizedHtml
    if (!message.contentText) return null
    const mdHtml = renderTeamsMarkdownToHtml(message.contentText)
    return mdHtml.length > 0 ? mdHtml : null
  }, [message.deletedAtMs, sanitizedHtml, message.contentText])
  // 对象要留住：React 19 每拿到一个新对象就重写 innerHTML，会话页几秒刷新一次，选中的文字会丢。
  const displayMarkup = useMemo(
    () => (displayHtml === null ? null : { __html: displayHtml }),
    [displayHtml]
  )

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

  const toolbarRef = useRef<HTMLDivElement>(null)
  const bubbleRef = useRef<HTMLDivElement>(null)
  const [toolbarSpot, setToolbarSpot] = useState<{ left: number; top: number }>()
  /** 操作条放在自己气泡的左边。左边放不下就放到气泡上方、整行最左，不盖住右边的时间。 */
  const placeToolbar = (): void => {
    const toolbar = toolbarRef.current
    const bubble = bubbleRef.current
    if (!toolbar || !bubble) return
    const beside = bubble.offsetLeft - toolbar.offsetWidth - 6
    const edge = compact ? 12 : 20
    setToolbarSpot(
      beside >= edge
        ? { left: beside, top: bubble.offsetTop }
        : { left: edge, top: bubble.offsetTop - toolbar.offsetHeight - 2 }
    )
  }

  const messageContent = (
    <>
      {isChannelPost && message.subject && !isDeleted && (
        <h4 className="mt-1 text-lead font-semibold text-ink-fg">{message.subject}</h4>
      )}

      {isDeleted ? (
        <StatusText data-testid="teams-tombstone-marker" icon={<Trash2 />}>
          {t('teams.message.deleted')}
        </StatusText>
      ) : (
        <>
          {message.quotedMessageId !== null && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="teams-quote-jump"
              onClick={() => onJumpToMessage?.(message.quotedMessageId as number)}
              className="mb-1.5 h-auto w-full items-start justify-start gap-2 whitespace-normal bg-ink-fg/[0.05] px-2.5 py-1.5 text-left font-normal text-ink-fg-2 hover:bg-ink-fg/[0.09] active:bg-ink-fg/[0.12] [&_svg]:size-3.5"
            >
              <CornerUpLeft className="mt-[3px]" aria-hidden="true" />
              <span className="line-clamp-2 min-w-0 break-words">
                {message.quotedPreview || t('teams.message.quotedFallback')}
              </span>
            </Button>
          )}

          {displayMarkup ? (
            <div
              className={cn(
                'break-words text-body leading-relaxed text-ink-fg-1',
                TEAMS_RICH_HTML_CLASS
              )}
              onClick={(e) => {
                const target = e.target as HTMLElement | null
                const img = target?.closest('img')
                if (!img) return
                e.preventDefault()
                const src = img.currentSrc || img.getAttribute('src') || ''
                if (src) {
                  onPreviewImage?.(src, img.getAttribute('alt') ?? t('teams.message.imageAlt'))
                }
              }}
              dangerouslySetInnerHTML={displayMarkup}
            />
          ) : (
            <p className="whitespace-pre-wrap break-words text-body leading-relaxed text-ink-fg-1">
              {message.contentText}
            </p>
          )}

          {extraMentions.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {extraMentions.map((m) => (
                <Chip key={`${m.ordinal}-${m.targetMri ?? m.displayText}`}>@{m.displayText}</Chip>
              ))}
            </div>
          )}

          {standaloneImages.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {standaloneImages.map((att) => (
                <TeamsLazyImage
                  key={att.id}
                  attachment={att}
                  onPreviewImage={onPreviewImage}
                  onOpenLibraryFile={onOpenLibraryFile}
                />
              ))}
            </div>
          )}

          {nonImageAttachments.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {nonImageAttachments.map((att) => (
                <TeamsAttachmentChip
                  key={att.id}
                  attachment={att}
                  teamsWebUrl={message.teamsWebUrl}
                  onOpenLibraryFile={onOpenLibraryFile}
                />
              ))}
            </div>
          )}

          {reactions.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {reactions.map((r) => (
                <span
                  key={r.key}
                  data-testid="teams-reaction-pill"
                  className="inline-flex h-6 items-center gap-1 rounded-full bg-ink-fg/[0.06] px-2 text-aux tabular-nums text-ink-fg-1"
                >
                  <span>{r.emoji}</span>
                  <span>{r.count}</span>
                </span>
              ))}
            </div>
          )}
        </>
      )}
    </>
  )

  const importanceMark =
    message.importance === 'high' || message.importance === 'urgent' ? (
      <StatusText tone="warn" className="self-center">
        {t(message.importance === 'urgent' ? 'teams.message.urgent' : 'teams.message.important')}
      </StatusText>
    ) : null
  const editedMark = isEdited ? (
    <span data-testid="teams-edited-marker" className="text-aux text-ink-fg-2">
      {t('teams.message.edited')}
    </span>
  ) : null
  const sentAt = (
    <time className="text-aux tabular-nums text-ink-fg-2">
      {formatTeamsTimestamp(message.sentAtMs, i18n.language)}
    </time>
  )
  const sentMark =
    message.isFromMe && !isDeleted ? (
      <StatusText data-testid="teams-msg-sent-badge" icon={<Check />} className="gap-1 self-center">
        {t('teams.outbound.status.sent')}
      </StatusText>
    ) : null
  /** 连续消息不再写名字和时间，悬停时才显示几点几分。 */
  const hoverTime = (
    <span className="text-micro tabular-nums text-ink-fg-2 opacity-0 transition-opacity duration-fast group-hover:opacity-100">
      {formatTeamsTimeShort(message.sentAtMs, i18n.language)}
    </span>
  )

  const repliesBlock =
    isChannelPost && replyCount > 0 ? (
      <div className={cn('mt-1.5', alignRight && 'max-w-[78%]')}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="teams-channel-replies-toggle"
          onClick={() => onToggleReplies?.(message.messageId)}
          aria-expanded={repliesExpanded}
          className={REPLIES_BUTTON}
        >
          <CollapseChevron expanded={repliesExpanded} />
          {repliesExpanded
            ? t('teams.channel.hideReplies', { count: replyCount })
            : t('teams.channel.showReplies', { count: replyCount })}
        </Button>
        {repliesExpanded && message.replies && (
          <Surface padding="none" className="mt-1 py-1 text-left">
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
                onPreviewImage={onPreviewImage}
                onOpenLibraryFile={onOpenLibraryFile}
              />
            ))}
          </Surface>
        )}
      </div>
    ) : null

  return (
    <article
      onPointerEnter={placeToolbar}
      onFocus={placeToolbar}
      data-teams-message-id={message.messageId}
      data-align={alignRight ? 'right' : 'left'}
      className={cn(
        'group relative transition-colors duration-fast',
        !isSplit && 'hover:bg-ink-fg/[0.03]',
        compact
          ? groupedWithPrev
            ? 'px-3 py-1'
            : 'px-3 pt-2.5 pb-1.5'
          : groupedWithPrev
            ? 'px-5 py-1'
            : 'px-5 pt-3 pb-1.5',
        isChannelPost && !groupedWithPrev && 'border-t pt-3.5 [border-color:var(--hairline)]',
        isHighlighted && 'bg-coral/10'
      )}
    >
      {/* Floating hover action toolbar */}
      {(!isDeleted || Boolean(message.teamsWebUrl)) && (
        <div
          ref={toolbarRef}
          style={alignRight ? toolbarSpot : undefined}
          className={cn(
            'glass-pop absolute top-1.5 z-10 flex items-center gap-0.5 rounded-[var(--r-ctl)] p-0.5',
            alignRight ? 'left-4' : 'right-4',
            'opacity-0 transition-opacity duration-fast group-hover:opacity-100 focus-within:opacity-100'
          )}
        >
          {!isDeleted && onQuoteReply && (
            <TeamsIconButton
              data-testid="teams-msg-quote-btn"
              label={t('teams.message.quoteReply')}
              onClick={() => onQuoteReply(message)}
              className={TOOL_BUTTON}
            >
              <CornerUpLeft />
            </TeamsIconButton>
          )}
          {!isDeleted && isChannelPost && message.threadRootId === null && onThreadReply && (
            <TeamsIconButton
              data-testid="teams-msg-thread-reply-btn"
              label={t('teams.message.replyInThread')}
              onClick={() =>
                onThreadReply(
                  message.messageId,
                  message.subject || message.contentText || t('teams.message.quotedFallback')
                )
              }
              className={TOOL_BUTTON}
            >
              <Reply />
            </TeamsIconButton>
          )}
          {!isDeleted && (message.contentText || message.subject) && (
            <TeamsIconButton
              data-testid="teams-msg-copy-btn"
              label={t('teams.message.copy')}
              onClick={() => {
                const text = [message.subject, message.contentText].filter(Boolean).join('\n\n')
                if (!text) return
                void navigator.clipboard?.writeText(text).then(() => {
                  toastSuccess(t('teams.message.copiedToast'))
                })
              }}
              className={TOOL_BUTTON}
            >
              <Copy />
            </TeamsIconButton>
          )}
          {!isDeleted && onAiDraftReply && (
            <TeamsIconButton
              data-testid="teams-msg-ai-reply-btn"
              label={t('teams.message.aiDraftReply')}
              onClick={() => onAiDraftReply(message)}
              className={TOOL_BUTTON}
            >
              <Sparkles />
            </TeamsIconButton>
          )}
          {!isDeleted && (
            <>
              <TeamsIconButton
                data-testid="teams-msg-create-matter-btn"
                label={t('teams.matterLink.createMatterAction')}
                onClick={() => {
                  if (onCreateMatter) onCreateMatter(message)
                  else
                    setFallbackMatterAction({
                      mode: 'create',
                      target: buildFallbackTarget(message)
                    })
                }}
                className={TOOL_BUTTON}
              >
                <Briefcase />
              </TeamsIconButton>
              <TeamsIconButton
                data-testid="teams-msg-link-matter-btn"
                label={t('teams.matterLink.linkExistingAction')}
                onClick={() => {
                  if (onLinkMatter) onLinkMatter(message)
                  else
                    setFallbackMatterAction({
                      mode: 'link',
                      target: buildFallbackTarget(message)
                    })
                }}
                className={TOOL_BUTTON}
              >
                <Link2 />
              </TeamsIconButton>
            </>
          )}
          {!isDeleted && message.isFromMe && onRecallMessage && (
            <TeamsIconButton
              data-testid="teams-msg-recall-btn"
              label={t('teams.message.recall')}
              onClick={() => onRecallMessage(message)}
              className={cn(TOOL_BUTTON, 'hover:text-fail')}
            >
              <Trash2 />
            </TeamsIconButton>
          )}
          {message.teamsWebUrl && (
            <TeamsIconButton
              label={t('teams.message.openInTeams')}
              onClick={() => openExternalUrl(message.teamsWebUrl)}
              className={TOOL_BUTTON}
            >
              <ExternalLink />
            </TeamsIconButton>
          )}
        </div>
      )}

      {alignRight ? (
        <div className="flex flex-col items-end">
          {groupedWithPrev ? (
            <div className="mb-0.5 flex items-center justify-end gap-1.5">
              {editedMark}
              {hoverTime}
            </div>
          ) : (
            <div className="mb-1 flex flex-wrap items-baseline justify-end gap-2">
              {importanceMark}
              {editedMark}
              {sentAt}
              {sentMark}
            </div>
          )}

          <div ref={bubbleRef} className={TEAMS_BUBBLE_MINE}>
            {messageContent}
          </div>

          {repliesBlock}
        </div>
      ) : (
        <div className="flex items-start gap-2.5">
          {groupedWithPrev ? (
            <div className="flex w-8 shrink-0 justify-end pt-1">{hoverTime}</div>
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
              <div className="mb-1 flex flex-wrap items-baseline gap-2">
                <span className="truncate text-body font-semibold text-ink-fg">{senderLabel}</span>
                {message.isFromMe && (
                  <span className="text-aux text-ink-fg-2">{t('teams.message.meBadge')}</span>
                )}
                {message.kind === 'bot' && (
                  <span className="text-aux text-ink-fg-2">{t('teams.message.bot')}</span>
                )}
                {message.mentionsMe && !isDeleted && (
                  <span
                    data-testid="teams-mention-me-badge"
                    className="text-aux font-semibold text-coral"
                  >
                    {t('teams.message.mentionsMeBadge')}
                  </span>
                )}
                {importanceMark}
                {sentAt}
                {sentMark}
                {editedMark}
              </div>
            )}

            {groupedWithPrev && editedMark && <span className="mr-1.5">{editedMark}</span>}

            {isSplit ? (
              <div className={cn('inline-block', TEAMS_BUBBLE_THEIRS)}>{messageContent}</div>
            ) : (
              messageContent
            )}

            {repliesBlock}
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
