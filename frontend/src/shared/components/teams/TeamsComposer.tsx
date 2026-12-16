import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AtSign, CornerUpLeft, Loader2, MessageSquare, Paperclip, Send, ShieldAlert, Sparkles, X } from 'lucide-react'

import {
  getTeamsApi,
  type TeamsChatType,
  type TeamsConversationMemberDto,
  type TeamsMessageDto,
  type TeamsOutboundMentionInput,
  type TeamsSendMessageBody,
  type TeamsStagedAttachmentDto
} from '@shared/api/teams'
import { Button } from '@shared/components/ui/button'
import { cn } from '@shared/lib/cn'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { startTeamsChatWithPrompt } from '@shared/state/ai-chat-panel'
import { toastFailure } from '@shared/lib/toastFailure'

import {
  MAX_TEAMS_ATTACHMENT_BYTES,
  arrayBufferToBase64,
  cleanTeamsHumanLabel,
  formatBytesShort
} from './teamsMessageHelpers'

export interface TeamsComposerProps {
  conversationId: string
  conversationTitle?: string
  chatType: TeamsChatType | string
  initialDraft: string | null
  draftOverride?: { text: string; nonce: number } | null
  members: readonly TeamsConversationMemberDto[]
  disabled?: boolean
  compact?: boolean
  quotedMessage: TeamsMessageDto | null
  replyRootId: number | null
  replyThreadPreview: string | null
  sending: boolean
  onClearQuoted: () => void
  onClearReplyRoot: () => void
  onSaveDraft: (draft: string | null) => Promise<void>
  onSend: (body: TeamsSendMessageBody) => Promise<void>
}

const DRAFT_DEBOUNCE_MS = 600

function memberLabel(member: TeamsConversationMemberDto, fallback: string): string {
  return cleanTeamsHumanLabel(member.displayName) || member.email?.trim() || fallback
}

function detectMentionTrigger(
  text: string,
  caret: number
): { query: string; start: number; end: number } | null {
  const before = text.slice(0, caret)
  const match = /(?:^|\s)@([^\s@]*)$/.exec(before)
  if (!match) return null
  const atOffset = before.lastIndexOf('@')
  if (atOffset < 0) return null
  return {
    query: match[1] ?? '',
    start: atOffset,
    end: caret
  }
}

export function TeamsComposer({
  conversationId,
  conversationTitle,
  chatType,
  initialDraft,
  draftOverride = null,
  members,
  disabled = false,
  compact = false,
  quotedMessage,
  replyRootId,
  replyThreadPreview,
  sending,
  onClearQuoted,
  onClearReplyRoot,
  onSaveDraft,
  onSend
}: TeamsComposerProps): React.ReactElement {
  const { t } = useTranslation()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const draftTimerRef = useRef<number | null>(null)
  const lastSavedTextRef = useRef<string | null>(null)

  const [localDraft, setLocalDraft] = useState<string | null>(null)
  const [appliedOverrideNonce, setAppliedOverrideNonce] = useState<number>(0)
  if (draftOverride && draftOverride.nonce !== appliedOverrideNonce) {
    setAppliedOverrideNonce(draftOverride.nonce)
    setLocalDraft(draftOverride.text)
  }
  const [selectedMentions, setSelectedMentions] = useState<TeamsOutboundMentionInput[]>([])
  const [stagedAttachments, setStagedAttachments] = useState<TeamsStagedAttachmentDto[]>([])
  const [stagingFile, setStagingFile] = useState(false)
  const [mentionTrigger, setMentionTrigger] = useState<{
    query: string
    start: number
    end: number
  } | null>(null)
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const [draftState, setDraftState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')

  const body = localDraft ?? initialDraft ?? ''

  useEffect(() => {
    return () => {
      if (draftTimerRef.current !== null) {
        window.clearTimeout(draftTimerRef.current)
        draftTimerRef.current = null
      }
    }
  }, [conversationId])

  const filteredMembers = useMemo(() => {
    if (!mentionTrigger) return []
    const q = mentionTrigger.query.trim().toLowerCase()
    const matches = members.filter((m) => {
      if (!q) return true
      const name = (m.displayName ?? '').toLowerCase()
      const email = (m.email ?? '').toLowerCase()
      return name.includes(q) || email.includes(q)
    })
    return matches.slice(0, 8)
  }, [members, mentionTrigger])

  const scheduleDraftSave = (nextText: string): void => {
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current)
    }
    const normalized = nextText.trim().length > 0 ? nextText : null
    if (lastSavedTextRef.current === normalized) return
    setDraftState('saving')
    draftTimerRef.current = window.setTimeout(() => {
      draftTimerRef.current = null
      void onSaveDraft(normalized)
        .then(() => {
          lastSavedTextRef.current = normalized
          setDraftState('saved')
        })
        .catch(() => {
          setDraftState('error')
        })
    }, DRAFT_DEBOUNCE_MS)
  }

  const updateBodyText = (nextText: string, caretPos?: number): void => {
    setLocalDraft(nextText)
    scheduleDraftSave(nextText)
    if (typeof caretPos === 'number' && members.length > 0) {
      const trigger = detectMentionTrigger(nextText, caretPos)
      setMentionTrigger(trigger)
      setHighlightedIndex(0)
    } else {
      setMentionTrigger(null)
    }
  }

  const insertMemberMention = (member: TeamsConversationMemberDto): void => {
    const label = memberLabel(member, t('teams.message.unknownSender'))
    const insertion = `@${label} `
    let nextText: string
    let nextCaret: number

    if (mentionTrigger) {
      nextText =
        body.slice(0, mentionTrigger.start) + insertion + body.slice(mentionTrigger.end)
      nextCaret = mentionTrigger.start + insertion.length
    } else {
      const start = textareaRef.current?.selectionStart ?? body.length
      const end = textareaRef.current?.selectionEnd ?? body.length
      const needsSpace = start > 0 && !/\s/.test(body[start - 1] ?? '')
      const prefix = needsSpace ? ' ' : ''
      nextText = body.slice(0, start) + prefix + insertion + body.slice(end)
      nextCaret = start + prefix.length + insertion.length
    }

    setSelectedMentions((prev) => {
      if (prev.some((m) => m.mri === member.mri)) return prev
      return [
        ...prev,
        {
          mentionType: member.isBot ? 'bot' : 'person',
          mri: member.mri,
          displayName: label
        }
      ]
    })
    setLocalDraft(nextText)
    setMentionTrigger(null)
    setHighlightedIndex(0)
    scheduleDraftSave(nextText)

    window.requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(nextCaret, nextCaret)
    })
  }

  const openMentionPicker = (): void => {
    if (disabled || members.length === 0) return
    if (mentionTrigger) {
      setMentionTrigger(null)
      return
    }
    const caret = textareaRef.current?.selectionStart ?? body.length
    setMentionTrigger({ query: '', start: caret, end: caret })
    setHighlightedIndex(0)
    textareaRef.current?.focus()
  }

  const handleStageFile = async (file: File | undefined): Promise<void> => {
    if (!file || disabled) return
    if (file.size > MAX_TEAMS_ATTACHMENT_BYTES) {
      toastFailure({
        title: t('teams.composer.attachmentTooLarge'),
        error: new Error(t('teams.composer.attachmentTooLarge')),
        t
      })
      return
    }
    setStagingFile(true)
    try {
      const buf = await file.arrayBuffer()
      const contentBase64 = arrayBufferToBase64(buf)
      const staged = await getTeamsApi().stageAttachment({
        filename: file.name,
        contentBase64
      })
      setStagedAttachments((prev) => [...prev, staged])
    } catch (error) {
      toastFailure({ title: t('teams.composer.attachFailed'), error, t })
    } finally {
      setStagingFile(false)
    }
  }

  const submitSend = async (): Promise<void> => {
    const trimmed = body.trim()
    if ((!trimmed && stagedAttachments.length === 0) || sending || stagingFile || disabled) return

    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current)
      draftTimerRef.current = null
    }

    const activeMentions = selectedMentions.filter((m) => body.includes(`@${m.displayName}`))

    await onSend({
      bodyMarkdown: trimmed,
      replyRootId: replyRootId ?? undefined,
      quotedMessageId: quotedMessage?.messageId ?? undefined,
      mentions: activeMentions.length > 0 ? activeMentions : undefined,
      attachments:
        stagedAttachments.length > 0
          ? stagedAttachments.map((a) => ({ stageId: a.stageId }))
          : undefined
    })

    lastSavedTextRef.current = null
    setLocalDraft('')
    setSelectedMentions([])
    setStagedAttachments([])
    setMentionTrigger(null)
    setDraftState('idle')
    onClearQuoted()
    onClearReplyRoot()
  }

  const hasContextBanner = quotedMessage !== null || replyRootId !== null
  const canSend =
    !disabled &&
    !sending &&
    !stagingFile &&
    (body.trim().length > 0 || stagedAttachments.length > 0)

  return (
    <form
      data-testid="teams-composer"
      onSubmit={(e) => {
        e.preventDefault()
        void submitSend()
      }}
      className={cn(
        'relative shrink-0',
        compact
          ? 'border-t border-ink-border-soft bg-ink-2 px-3 py-2'
          : 'mx-5 mb-3 mt-1 rounded-[var(--r-card)] border border-ink-border bg-ink-2 px-3.5 py-2.5 transition-colors focus-within:border-coral/50'
      )}
    >
      {/* @ Mention Autocomplete Popover */}
      {mentionTrigger && !disabled && (
        <div
          role="listbox"
          data-testid="teams-mention-autocomplete"
          aria-label={t('teams.composer.mentionTitle')}
          className="glass-pop absolute bottom-full left-4 right-4 z-20 mb-1.5 max-h-56 overflow-y-auto rounded-[var(--r-ctl)] border border-ink-border-soft p-1"
        >
          {filteredMembers.length === 0 ? (
            <div className="px-2.5 py-2 text-aux text-ink-fg-3">
              {t('teams.composer.mentionEmpty')}
            </div>
          ) : (
            filteredMembers.map((m, idx) => {
              const label = memberLabel(m, t('teams.message.unknownSender'))
              const active = idx === highlightedIndex
              return (
                <button
                  key={m.mri}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-testid="teams-mention-option"
                  onMouseDown={(e) => {
                    e.preventDefault()
                    insertMemberMention(m)
                  }}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded px-2.5 py-1.5 text-left text-aux transition-colors',
                    active ? 'bg-coral/15 text-ink-fg' : 'text-ink-fg-1 hover:bg-ink-3'
                  )}
                >
                  <span className="min-w-0 truncate font-medium">@{label}</span>
                  <span className="flex shrink-0 items-center gap-1.5 text-ink-fg-3">
                    {m.email && <span className="max-w-[180px] truncate">{m.email}</span>}
                    {m.isExternal && (
                      <span className="rounded bg-warn/15 px-1 py-0.5 text-aux text-warn">
                        {t('teams.composer.mentionExternal')}
                      </span>
                    )}
                    {m.isBot && (
                      <span className="rounded bg-ink-4 px-1 py-0.5 text-aux text-ink-fg-2">
                        {t('teams.composer.mentionBot')}
                      </span>
                    )}
                  </span>
                </button>
              )
            })
          )}
        </div>
      )}

      {/* Quote Reply / Channel Thread Context Banner */}
      {hasContextBanner && (
        <div
          data-testid="teams-composer-context-banner"
          className="mb-2 flex items-start justify-between gap-2 rounded-md border-l-2 border-coral bg-ink-3/80 px-2.5 py-1.5 text-aux"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            {quotedMessage && (
              <div className="flex items-center gap-1.5 text-ink-fg-1">
                <CornerUpLeft size={12} className="shrink-0 text-coral" aria-hidden="true" />
                <span className="font-medium">
                  {t('teams.composer.replyingQuote', {
                    sender:
                      cleanTeamsHumanLabel(quotedMessage.senderName) ||
                      t('teams.message.unknownSender')
                  })}
                </span>
                <span className="truncate text-ink-fg-3">
                  {quotedMessage.contentText || t('teams.message.quotedFallback')}
                </span>
              </div>
            )}
            {replyRootId !== null && (
              <div className="flex items-center gap-1.5 text-ink-fg-2">
                <MessageSquare size={12} className="shrink-0 text-coral" aria-hidden="true" />
                <span>{t('teams.composer.replyingThread')}</span>
                {replyThreadPreview && (
                  <span className="truncate text-ink-fg-3">{replyThreadPreview}</span>
                )}
              </div>
            )}
          </div>
          <button
            type="button"
            data-testid="teams-composer-clear-context"
            aria-label={t('teams.composer.clearContext')}
            onClick={() => {
              onClearQuoted()
              onClearReplyRoot()
            }}
            className="rounded p-0.5 text-ink-fg-3 transition-colors hover:bg-ink-4 hover:text-ink-fg"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {disabled ? (
        <div className="flex items-center gap-2 rounded-[var(--r-ctl)] border border-warn/30 bg-warn/10 px-3 py-2 text-aux text-warn">
          <ShieldAlert size={13} aria-hidden="true" />
          <span>{t('teams.composer.readOnlyNotice')}</span>
        </div>
      ) : (
        <>
          <textarea
            ref={textareaRef}
            data-testid="teams-composer-input"
            aria-label={t('teams.composer.ariaLabel')}
            rows={compact ? 2 : 3}
            value={body}
            disabled={sending}
            placeholder={t('teams.composer.placeholder')}
            onChange={(e) => updateBodyText(e.target.value, e.target.selectionStart)}
            onKeyDown={(e) => {
              if (mentionTrigger && filteredMembers.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setHighlightedIndex((i) => (i + 1) % filteredMembers.length)
                  return
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setHighlightedIndex(
                    (i) => (i - 1 + filteredMembers.length) % filteredMembers.length
                  )
                  return
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault()
                  const picked = filteredMembers[highlightedIndex]
                  if (picked) insertMemberMention(picked)
                  return
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setMentionTrigger(null)
                  return
                }
              }
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault()
                void submitSend()
              }
            }}
            className={cn(
              'w-full resize-none bg-transparent px-1 py-1 text-body text-ink-fg placeholder:text-ink-fg-3 focus:outline-none',
              compact && 'py-0.5'
            )}
          />

          {stagedAttachments.length > 0 && (
            <div
              data-testid="teams-composer-staged-attachments"
              className="mt-2 flex flex-wrap gap-1.5"
            >
              {stagedAttachments.map((att) => (
                <span
                  key={att.stageId}
                  data-testid="teams-staged-attachment-chip"
                  className="inline-flex items-center gap-1.5 rounded-[var(--r-ctl)] border border-ink-border bg-ink-3 px-2 py-0.5 text-aux text-ink-fg-1"
                >
                  <Paperclip size={11} className="shrink-0 text-coral" aria-hidden="true" />
                  <span className="max-w-[180px] truncate">{att.filename}</span>
                  <span className="font-mono text-micro text-ink-fg-3">
                    {formatBytesShort(att.size)}
                  </span>
                  <button
                    type="button"
                    data-testid="teams-staged-attachment-remove"
                    aria-label={t('teams.composer.removeAttachment', { name: att.filename })}
                    onClick={() =>
                      setStagedAttachments((prev) =>
                        prev.filter((item) => item.stageId !== att.stageId)
                      )
                    }
                    className="rounded p-0.5 text-ink-fg-3 hover:bg-ink-4 hover:text-ink-fg"
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-aux text-ink-fg-3">
              <input
                ref={fileInputRef}
                type="file"
                data-testid="teams-composer-file-input"
                className="hidden"
                onChange={(e) => {
                  const picked = e.target.files?.[0]
                  e.target.value = ''
                  void handleStageFile(picked)
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="teams-composer-attach-btn"
                disabled={stagingFile}
                onClick={() => fileInputRef.current?.click()}
                aria-label={t('teams.composer.attachFile')}
                className="h-7 gap-1 px-2 text-aux text-ink-fg-2"
              >
                {stagingFile ? (
                  <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Paperclip size={12} aria-hidden="true" />
                )}
                <span>
                  {stagingFile
                    ? t('teams.composer.uploadingAttachment')
                    : t('teams.composer.attachFile')}
                </span>
              </Button>

              {members.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-testid="teams-composer-mention-trigger"
                  onClick={openMentionPicker}
                  aria-label={t('teams.composer.mentionTrigger')}
                  className="h-7 gap-1 px-2 text-aux text-ink-fg-2"
                >
                  <AtSign size={12} aria-hidden="true" />
                  <span>{t('teams.composer.mentionTitle')}</span>
                </Button>
              )}

              {!compact && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-testid="teams-composer-ai-btn"
                  onClick={() =>
                    startTeamsChatWithPrompt(
                      {
                        conversationId,
                        title: conversationTitle || conversationId,
                        chatType
                      },
                      t('teams.composer.aiAssistDraftPrompt'),
                      false
                    )
                  }
                  className="h-7 gap-1 px-2 text-aux text-coral hover:bg-coral/12"
                >
                  <Sparkles size={12} aria-hidden="true" />
                  <span>{t('teams.composer.aiAssist')}</span>
                </Button>
              )}

              {draftState === 'saving' && (
                <span data-testid="teams-draft-status">{t('teams.composer.savingDraft')}</span>
              )}
              {draftState === 'saved' && (
                <span data-testid="teams-draft-status">{t('teams.composer.draftSaved')}</span>
              )}
              {draftState === 'error' && (
                <span data-testid="teams-draft-status" className="text-danger">
                  {t('teams.composer.draftSaveFailed')}
                </span>
              )}
              {draftState === 'idle' && chatType === 'channel' && replyRootId === null && (
                <span className="hidden sm:inline">
                  {t('teams.composer.sendShortcutHint', { key: shortcutDisplay('composeSend') ?? '' })}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              {!compact && (
                <span className="text-aux text-ink-fg-3">
                  {t('teams.composer.sendUndoDelay', { seconds: 10 })}
                </span>
              )}
              <Button
                type="submit"
                variant="default"
                size="sm"
                data-testid="teams-composer-send-btn"
                pending={sending}
                disabled={!canSend}
                className="h-7 gap-1.5 px-3 text-aux"
              >
                <Send size={12} aria-hidden="true" />
                <span>{t('teams.composer.send')}</span>
              </Button>
            </div>
          </div>
        </>
      )}
    </form>
  )
}
