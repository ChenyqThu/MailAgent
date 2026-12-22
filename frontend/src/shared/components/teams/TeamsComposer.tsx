import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent
} from 'react'
import { useTranslation } from 'react-i18next'

import {
  getTeamsApi,
  type TeamsChatType,
  type TeamsConversationMemberDto,
  type TeamsMessageDto,
  type TeamsOutboundAttachmentRef,
  type TeamsOutboundMentionInput,
  type TeamsSendMessageBody
} from '@shared/api/teams'
import type { LibraryFile } from '@shared/api/types/library'
import {
  AtSign,
  Bold,
  Code,
  CornerUpLeft,
  Eye,
  EyeOff,
  FileDownIcon,
  Heading2,
  Highlighter,
  Italic,
  Link2,
  List,
  ListOrdered,
  Loader2,
  MessageSquare,
  Paperclip,
  RemoveFormatting,
  SendIcon,
  ShieldAlert,
  Sparkles,
  SquareCode,
  Strikethrough,
  TextQuote,
  Trash2,
  Underline,
  X
} from '@shared/components/icons'
import { LibraryFilePickerDialog } from '@shared/components/library/LibraryFilePickerDialog'
import { Button } from '@shared/components/ui/button'
import { Chip } from '@shared/components/ui/Chip'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { StatusText } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'
import { cn } from '@shared/lib/cn'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { desktopMacEnabled } from '@shared/navigation/useNavGates'
import { startTeamsChatWithPrompt } from '@shared/state/ai-chat-panel'
import { toastFailure } from '@shared/lib/toastFailure'

import { TeamsEmojiPicker } from './TeamsEmojiPicker'
import { TeamsIconButton } from './TeamsIconButton'
import {
  MAX_TEAMS_ATTACHMENT_BYTES,
  TEAMS_RICH_HTML_CLASS,
  arrayBufferToBase64,
  cleanTeamsHumanLabel,
  formatBytesShort,
  renderTeamsMarkdownToHtml
} from './teamsMessageHelpers'

export interface TeamsComposerProps {
  conversationId: string
  conversationTitle?: string
  chatType: TeamsChatType | string
  memberCount?: number
  hasExternalMembers?: boolean
  rosterKnown?: boolean
  initialDraft: string | null
  draftOverride?: {
    text: string
    nonce: number
    mentions?: TeamsOutboundMentionInput[]
    attachments?: TeamsOutboundAttachmentRef[]
    proposedOutboundId?: string | null
    append?: boolean
  } | null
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

const FORMAT_BUTTON = '[&_svg]:size-[15px]'

const DRAFT_DEBOUNCE_MS = 600
const ACCEPTED_ATTACHMENT_TYPES =
  'image/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.md,.csv,.json,.zip,.tar,.gz'

/** Types Teams shows inside the message (mirrors INLINE_IMAGE_MIMES in src/teams/outbound.py). */
const INLINE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

/** The composer remounts per conversation; files not sent yet wait here for the user's return. */
const unsentAttachments = new Map<string, TeamsOutboundAttachmentRef[]>()

function TeamsFormatIcon({ className }: { className?: string }): React.ReactElement {
  return (
    <svg
      viewBox="0 0 18 18"
      width={15}
      height={15}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M2.5 13 6 4.5 9.5 13" />
      <path d="M3.7 10.2h4.6" />
      <path d="m11 14 4.2-4.2a1.2 1.2 0 0 0-1.7-1.7L9.3 12.3 8.8 14.5 11 14Z" />
    </svg>
  )
}

function memberLabel(member: TeamsConversationMemberDto, fallback: string): string {
  return cleanTeamsHumanLabel(member.displayName) || member.email?.trim() || fallback
}

function detectMentionTrigger(
  text: string,
  caret: number
): { query: string; start: number; end: number } | null {
  const before = text.slice(0, caret)
  const lastNewline = before.lastIndexOf('\n')
  const atOffset = before.lastIndexOf('@')
  if (atOffset < 0 || atOffset < lastNewline) return null
  if (atOffset > 0 && /[A-Za-z0-9._+-]/.test(before[atOffset - 1] ?? '')) {
    return null
  }
  const query = before.slice(atOffset + 1)
  if (query.length > 40 || (query.match(/\s/g)?.length ?? 0) > 2) return null
  return {
    query,
    start: atOffset,
    end: caret
  }
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function resolveMentionsForSend(
  body: string,
  selected: readonly TeamsOutboundMentionInput[],
  members: readonly TeamsConversationMemberDto[],
  unknownFallback: string
): TeamsOutboundMentionInput[] {
  const resolved: TeamsOutboundMentionInput[] = []
  const seenMris = new Set<string>()
  const addMention = (mention: TeamsOutboundMentionInput): void => {
    if (seenMris.has(mention.mri)) return
    seenMris.add(mention.mri)
    resolved.push(mention)
  }

  for (const m of selected) {
    if (m.displayName && body.toLowerCase().includes(`@${m.displayName.toLowerCase()}`)) {
      addMention(m)
    }
  }

  const sortedMembers = [...members].sort((a, b) => {
    const la = memberLabel(a, unknownFallback).length
    const lb = memberLabel(b, unknownFallback).length
    return lb - la
  })
  for (const member of sortedMembers) {
    if (seenMris.has(member.mri)) continue
    const label = memberLabel(member, unknownFallback).trim()
    if (!label) continue
    const re = new RegExp(`@${escapeRegExpLiteral(label)}(?=$|[\\s\\p{P}])`, 'iu')
    if (re.test(body)) {
      addMention({
        mentionType: member.isBot ? 'bot' : 'person',
        mri: member.mri,
        displayName: label
      })
    }
  }

  return resolved
}

function makeClipboardFilename(file: File): string {
  const rawName = (file.name || '').trim()
  if (rawName && rawName !== 'image.png' && rawName !== 'blob') return rawName
  const mime = (file.type || '').toLowerCase()
  const extMap: Record<string, string> = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/webp': '.webp',
    'image/gif': '.gif'
  }
  const ext = extMap[mime] ?? '.png'
  const now = new Date()
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    '-',
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0')
  ].join('')
  return `screenshot-${stamp}${ext}`
}

function isImageAttachment(mime: string | null | undefined, filename: string): boolean {
  if (mime && mime.toLowerCase().startsWith('image/')) return true
  return /\.(?:png|jpe?g|gif|webp|bmp|svg)$/i.test(filename)
}

function stripInlineMarkdown(input: string): string {
  return input
    .replace(/<\/?(?:u|mark)>/gi, '')
    .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_m, a?: string, b?: string) => a ?? b ?? '')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*]\s+|\d+[.)]\s+)/gm, '')
}

/** 发送期间又打的字。只在一处加了字时去掉已发的部分；改动过已发内容就整段留下。 */
function typedSinceSend(sent: string, now: string): string {
  let head = 0
  while (head < sent.length && sent[head] === now[head]) head += 1
  const tail = sent.slice(head)
  return now.length >= sent.length && now.endsWith(tail)
    ? now.slice(head, now.length - tail.length)
    : now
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
  const mentionListRef = useRef<HTMLDivElement>(null)
  const draftTimerRef = useRef<number | null>(null)
  const lastSavedTextRef = useRef<string | null>(null)
  const pendingDraftRef = useRef<string | null>(null)
  const onSaveDraftRef = useRef(onSaveDraft)
  const previewUrlsRef = useRef<Record<string, string>>({})
  const sendButtonRef = useRef<HTMLButtonElement>(null)
  const bodyRef = useRef('')
  /** `sending` 晚一次渲染才变，连按两下发送键时靠它挡住第二下。 */
  const inFlightRef = useRef(false)
  const composingRef = useRef(false)
  const clearSentRef = useRef<(() => void) | null>(null)

  const [prevConversationId, setPrevConversationId] = useState(conversationId)
  const [localDraft, setLocalDraft] = useState<string | null>(null)
  const [selectedMentions, setSelectedMentions] = useState<TeamsOutboundMentionInput[]>([])
  const [stagedAttachments, setStagedAttachments] = useState<TeamsOutboundAttachmentRef[]>(
    () => unsentAttachments.get(conversationId) ?? []
  )
  const [libraryPickerOpen, setLibraryPickerOpen] = useState(false)
  const [activeProposalId, setActiveProposalId] = useState<string | null>(null)
  const [appliedOverrideNonce, setAppliedOverrideNonce] = useState<number>(0)
  if (prevConversationId !== conversationId) {
    setPrevConversationId(conversationId)
    setActiveProposalId(null)
    setSelectedMentions([])
  }
  if (draftOverride && draftOverride.nonce !== appliedOverrideNonce) {
    setAppliedOverrideNonce(draftOverride.nonce)
    if (draftOverride.append) {
      const currentBody = localDraft ?? initialDraft ?? ''
      const needsSpace = currentBody.length > 0 && !/\s$/.test(currentBody)
      const nextBody = `${currentBody}${needsSpace ? ' ' : ''}${draftOverride.text}`
      setLocalDraft(nextBody)
    } else {
      setLocalDraft(draftOverride.text)
      setActiveProposalId(draftOverride.proposedOutboundId ?? null)
      if (draftOverride.attachments?.length) setStagedAttachments(draftOverride.attachments)
      else if (activeProposalId) setStagedAttachments([])
    }
    if (draftOverride.mentions && draftOverride.mentions.length > 0) {
      setSelectedMentions((prev) => {
        if (!draftOverride.append) return [...draftOverride.mentions!]
        const next = [...prev]
        for (const item of draftOverride.mentions!) {
          if (!next.some((m) => m.mri === item.mri)) next.push(item)
        }
        return next
      })
    }
  }
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({})
  const [stagingFile, setStagingFile] = useState(false)
  const [isDraggingFile, setIsDraggingFile] = useState(false)
  const [formatExpanded, setFormatExpanded] = useState(false)
  const [previewEnabled, setPreviewEnabled] = useState(true)
  const [linkBarOpen, setLinkBarOpen] = useState(false)
  const [linkUrlInput, setLinkUrlInput] = useState('https://')
  const [linkTextInput, setLinkTextInput] = useState('')
  const [mentionTrigger, setMentionTrigger] = useState<{
    query: string
    start: number
    end: number
  } | null>(null)
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const [draftState, setDraftState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')

  const body = localDraft ?? initialDraft ?? ''
  useLayoutEffect(() => {
    bodyRef.current = body
  }, [body])
  const imagesOnly = chatType === 'channel'
  const libraryPickerAvailable = desktopMacEnabled()

  useEffect(() => {
    if (stagedAttachments.length > 0) unsentAttachments.set(conversationId, stagedAttachments)
    else unsentAttachments.delete(conversationId)
  }, [conversationId, stagedAttachments])

  const revokeAllPreviews = (): void => {
    for (const url of Object.values(previewUrlsRef.current)) {
      if (typeof URL.revokeObjectURL === 'function') {
        try {
          URL.revokeObjectURL(url)
        } catch {
          // ignore
        }
      }
    }
    previewUrlsRef.current = {}
    setPreviewUrls({})
  }

  // Leaving the conversation must not drop what was typed within the debounce window.
  useEffect(() => {
    return () => {
      if (draftTimerRef.current !== null) {
        window.clearTimeout(draftTimerRef.current)
        draftTimerRef.current = null
        void onSaveDraftRef.current(pendingDraftRef.current).catch(() => {})
      }
    }
  }, [conversationId])

  useEffect(() => {
    return () => {
      for (const url of Object.values(previewUrlsRef.current)) {
        if (typeof URL.revokeObjectURL === 'function') {
          try {
            URL.revokeObjectURL(url)
          } catch {
            // ignore
          }
        }
      }
    }
  }, [])

  useEffect(() => {
    onSaveDraftRef.current = onSaveDraft
  }, [onSaveDraft])

  // Keep textarea height synced nicely with content when not manually dragged
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    const minPx = formatExpanded ? 88 : compact ? 38 : 34
    const nextHeight = Math.max(minPx, Math.min(el.scrollHeight, formatExpanded ? 220 : 144))
    el.style.height = `${nextHeight}px`
  }, [body, formatExpanded, compact])

  const filteredMembers = useMemo(() => {
    if (!mentionTrigger) return []
    const q = mentionTrigger.query.trim().toLowerCase()
    const matches = members.filter((m) => {
      if (!q) return true
      const name = (m.displayName ?? '').toLowerCase()
      const email = (m.email ?? '').toLowerCase()
      return name.includes(q) || email.includes(q)
    })
    return matches
  }, [members, mentionTrigger])

  useEffect(() => {
    if (!mentionTrigger) return
    const el = mentionListRef.current?.querySelector<HTMLElement>(
      `[data-mention-idx="${highlightedIndex}"]`
    )
    el?.scrollIntoView?.({ block: 'nearest' })
  }, [highlightedIndex, mentionTrigger])

  const livePreviewHtml = useMemo(() => {
    if (!formatExpanded || !previewEnabled || !body.trim()) return ''
    return renderTeamsMarkdownToHtml(body)
  }, [formatExpanded, previewEnabled, body])

  const saveDraftNow = (normalized: string | null): void => {
    void onSaveDraft(normalized)
      .then(() => {
        lastSavedTextRef.current = normalized
        setDraftState('saved')
      })
      .catch(() => {
        setDraftState('error')
      })
  }

  const scheduleDraftSave = (nextText: string): void => {
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current)
    }
    const normalized = nextText.trim().length > 0 ? nextText : null
    if (lastSavedTextRef.current === normalized) return
    setDraftState('saving')
    pendingDraftRef.current = normalized
    draftTimerRef.current = window.setTimeout(() => {
      draftTimerRef.current = null
      saveDraftNow(normalized)
    }, DRAFT_DEBOUNCE_MS)
  }

  const updateBodyText = (nextText: string, caretPos?: number): void => {
    setLocalDraft(nextText)
    scheduleDraftSave(nextText)
    if (typeof caretPos === 'number' && members.length > 0) {
      const trigger = detectMentionTrigger(nextText, caretPos)
      if (trigger && trigger.query.includes(' ')) {
        const q = trigger.query.trim().toLowerCase()
        const anyMatch = members.some(
          (m) =>
            (m.displayName ?? '').toLowerCase().includes(q) ||
            (m.email ?? '').toLowerCase().includes(q)
        )
        setMentionTrigger(anyMatch ? trigger : null)
      } else {
        setMentionTrigger(trigger)
      }
      setHighlightedIndex(0)
    } else {
      setMentionTrigger(null)
    }
  }

  const applySelectionEdit = (
    nextText: string,
    selStart: number,
    selEnd: number = selStart
  ): void => {
    setLocalDraft(nextText)
    scheduleDraftSave(nextText)
    setMentionTrigger(null)
    window.requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(selStart, selEnd)
    })
  }

  const wrapSelection = (
    prefix: string,
    suffix: string,
    placeholder: string
  ): void => {
    if (disabled || sending) return
    const start = textareaRef.current?.selectionStart ?? body.length
    const end = textareaRef.current?.selectionEnd ?? body.length
    const selected = body.slice(start, end)
    if (selected.startsWith(prefix) && selected.endsWith(suffix) && selected.length >= prefix.length + suffix.length) {
      const unwrapped = selected.slice(prefix.length, selected.length - suffix.length)
      const next = body.slice(0, start) + unwrapped + body.slice(end)
      applySelectionEdit(next, start, start + unwrapped.length)
      return
    }
    const inner = selected || placeholder
    const inserted = `${prefix}${inner}${suffix}`
    const next = body.slice(0, start) + inserted + body.slice(end)
    applySelectionEdit(next, start + prefix.length, start + prefix.length + inner.length)
  }

  const prefixSelectedLines = (mode: 'ul' | 'ol' | 'quote' | 'heading'): void => {
    if (disabled || sending) return
    const start = textareaRef.current?.selectionStart ?? body.length
    const end = textareaRef.current?.selectionEnd ?? body.length
    const lineStart = body.lastIndexOf('\n', Math.max(0, start - 1)) + 1
    const rawLineEnd = body.indexOf('\n', end)
    const lineEnd = rawLineEnd === -1 ? body.length : rawLineEnd
    const block = body.slice(lineStart, lineEnd)
    const lines = block.split('\n')

    const prefixFor = (idx: number): string => {
      if (mode === 'ul') return '- '
      if (mode === 'ol') return `${idx + 1}. `
      if (mode === 'quote') return '> '
      return '### '
    }

    const updatedLines = lines.map((line, idx) => {
      if (mode === 'ul' && /^\s*[-*]\s+/.test(line)) return line.replace(/^\s*[-*]\s+/, '')
      if (mode === 'ol' && /^\s*\d+[.)]\s+/.test(line)) return line.replace(/^\s*\d+[.)]\s+/, '')
      if (mode === 'quote' && /^\s*>\s?/.test(line)) return line.replace(/^\s*>\s?/, '')
      if (mode === 'heading' && /^\s*#{1,6}\s+/.test(line)) return line.replace(/^\s*#{1,6}\s+/, '')
      return `${prefixFor(idx)}${line}`
    })
    const replaced = updatedLines.join('\n')
    const next = body.slice(0, lineStart) + replaced + body.slice(lineEnd)
    applySelectionEdit(next, lineStart, lineStart + replaced.length)
  }

  const insertCodeBlock = (): void => {
    if (disabled || sending) return
    const start = textareaRef.current?.selectionStart ?? body.length
    const end = textareaRef.current?.selectionEnd ?? body.length
    const selected = body.slice(start, end)
    const needLeadingNewline = start > 0 && body[start - 1] !== '\n' ? '\n' : ''
    const inner = selected || 'code'
    const inserted = `${needLeadingNewline}\`\`\`\n${inner}\n\`\`\`\n`
    const next = body.slice(0, start) + inserted + body.slice(end)
    const innerStart = start + needLeadingNewline.length + 4
    applySelectionEdit(next, innerStart, innerStart + inner.length)
  }

  const handleClearFormatting = (): void => {
    if (disabled || sending) return
    const start = textareaRef.current?.selectionStart ?? 0
    const end = textareaRef.current?.selectionEnd ?? 0
    if (start === end) {
      const cleaned = stripInlineMarkdown(body)
      applySelectionEdit(cleaned, cleaned.length)
      return
    }
    const selected = body.slice(start, end)
    const cleaned = stripInlineMarkdown(selected)
    const next = body.slice(0, start) + cleaned + body.slice(end)
    applySelectionEdit(next, start, start + cleaned.length)
  }

  const openInlineLinkBar = (): void => {
    if (disabled || sending) return
    const start = textareaRef.current?.selectionStart ?? body.length
    const end = textareaRef.current?.selectionEnd ?? body.length
    const selected = body.slice(start, end).trim()
    setFormatExpanded(true)
    setLinkTextInput(selected)
    setLinkUrlInput('https://')
    setLinkBarOpen((prev) => !prev)
  }

  const applyInlineLink = (): void => {
    const trimmedUrl = linkUrlInput.trim()
    if (!trimmedUrl) return
    const label = linkTextInput.trim() || trimmedUrl
    const start = textareaRef.current?.selectionStart ?? body.length
    const end = textareaRef.current?.selectionEnd ?? body.length
    const snippet = `[${label}](${trimmedUrl})`
    const next = body.slice(0, start) + snippet + body.slice(end)
    setLinkBarOpen(false)
    setLinkTextInput('')
    setLinkUrlInput('https://')
    applySelectionEdit(next, start + snippet.length)
  }

  const insertEmojiAtCursor = (emoji: string): void => {
    if (disabled || sending) return
    const start = textareaRef.current?.selectionStart ?? body.length
    const end = textareaRef.current?.selectionEnd ?? body.length
    const next = body.slice(0, start) + emoji + body.slice(end)
    applySelectionEdit(next, start + emoji.length)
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

  /** Also reaches the stash, so a file that finishes staging after a chat switch is kept. */
  const addStagedAttachment = (staged: TeamsOutboundAttachmentRef): void => {
    unsentAttachments.set(conversationId, [
      ...(unsentAttachments.get(conversationId) ?? []),
      staged
    ])
    setStagedAttachments((prev) => [...prev, staged])
  }

  /** Channels take inline images only; everything else is dropped with a notice. */
  const rejectUnsupported = <T,>(items: readonly T[], mimeOf: (item: T) => string | null): T[] => {
    if (!imagesOnly) return [...items]
    const accepted = items.filter((item) => INLINE_IMAGE_TYPES.includes(mimeOf(item) ?? ''))
    if (accepted.length < items.length) {
      toastFailure({
        title: t('teams.composer.channelAttachUnsupported'),
        error: new Error(t('teams.composer.channelAttachUnsupported')),
        t
      })
    }
    return accepted
  }

  const handleStageLibraryFiles = async (files: readonly LibraryFile[]): Promise<void> => {
    const accepted = rejectUnsupported(files, (file) => file.mime)
    if (accepted.length === 0) return
    setStagingFile(true)
    try {
      for (const file of accepted) {
        addStagedAttachment(
          await getTeamsApi().stageExistingFile(
            file.id !== null
              ? { libraryFileId: file.id }
              : { emailAttachmentId: file.attachment_id }
          )
        )
      }
    } catch (error) {
      toastFailure({ title: t('teams.composer.attachFailed'), error, t })
    } finally {
      setStagingFile(false)
    }
  }

  const handleStageFiles = async (files: readonly File[]): Promise<void> => {
    if (files.length === 0 || disabled) return

    const validFiles: File[] = []
    for (const file of rejectUnsupported(files, (item) => item.type)) {
      if (file.size > MAX_TEAMS_ATTACHMENT_BYTES) {
        toastFailure({
          title: t('teams.composer.attachmentTooLarge'),
          error: new Error(t('teams.composer.attachmentTooLarge')),
          t
        })
        continue
      }
      validFiles.push(file)
    }
    if (validFiles.length === 0) return

    setStagingFile(true)
    try {
      for (const file of validFiles) {
        const buf = await file.arrayBuffer()
        const contentBase64 = arrayBufferToBase64(buf)
        const staged = await getTeamsApi().stageAttachment({
          filename: file.name,
          contentBase64
        })
        let localPreview: string | undefined
        if (
          isImageAttachment(staged.mime ?? file.type, staged.filename || file.name) &&
          typeof URL.createObjectURL === 'function'
        ) {
          try {
            localPreview = URL.createObjectURL(file)
          } catch {
            localPreview = undefined
          }
        }
        if (localPreview) {
          previewUrlsRef.current = {
            ...previewUrlsRef.current,
            [staged.stageId]: localPreview
          }
          setPreviewUrls((prev) => ({ ...prev, [staged.stageId]: localPreview }))
        }
        addStagedAttachment(staged)
      }
    } catch (error) {
      toastFailure({ title: t('teams.composer.attachFailed'), error, t })
    } finally {
      setStagingFile(false)
    }
  }

  const removeStagedAttachment = (stageId: string): void => {
    const existingPreview = previewUrlsRef.current[stageId]
    if (existingPreview && typeof URL.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(existingPreview)
      } catch {
        // ignore
      }
    }
    const { [stageId]: _removed, ...restPreviews } = previewUrlsRef.current
    previewUrlsRef.current = restPreviews
    setPreviewUrls(restPreviews)
    setStagedAttachments((prev) => prev.filter((item) => item.stageId !== stageId))
  }

  const handleDiscardDraft = (): void => {
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current)
      draftTimerRef.current = null
    }
    revokeAllPreviews()
    lastSavedTextRef.current = null
    setLocalDraft('')
    setSelectedMentions([])
    setStagedAttachments([])
    setMentionTrigger(null)
    setLinkBarOpen(false)
    setDraftState('idle')
    onClearQuoted()
    onClearReplyRoot()
    void onSaveDraft(null).catch(() => {})
    textareaRef.current?.focus()
  }

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    if (disabled || sending) return
    const items = Array.from(e.clipboardData?.items ?? [])
    const extracted: File[] = []
    let hasImage = false
    for (const item of items) {
      if (item.kind !== 'file') continue
      const f = item.getAsFile()
      if (!f) continue
      if ((f.type || '').toLowerCase().startsWith('image/')) {
        hasImage = true
      }
      const normalizedName = makeClipboardFilename(f)
      const namedFile =
        normalizedName === f.name
          ? f
          : new File([f], normalizedName, { type: f.type || 'image/png' })
      extracted.push(namedFile)
    }
    if (extracted.length === 0) return
    if (hasImage) {
      e.preventDefault()
    }
    void handleStageFiles(extracted)
  }

  const handleDragOver = (e: DragEvent<HTMLFormElement>): void => {
    if (disabled || sending) return
    const types = Array.from(e.dataTransfer?.types ?? [])
    if (!types.includes('Files')) return
    e.preventDefault()
    if (!isDraggingFile) setIsDraggingFile(true)
  }

  const handleDragLeave = (e: DragEvent<HTMLFormElement>): void => {
    if (!isDraggingFile) return
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
    setIsDraggingFile(false)
  }

  const handleDrop = (e: DragEvent<HTMLFormElement>): void => {
    if (!isDraggingFile) setIsDraggingFile(false)
    setIsDraggingFile(false)
    if (disabled || sending) return
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (files.length === 0) return
    e.preventDefault()
    void handleStageFiles(files)
  }

  const submitSend = async (): Promise<void> => {
    const trimmed = body.trim()
    if (
      (!trimmed && stagedAttachments.length === 0) ||
      sending ||
      inFlightRef.current ||
      stagingFile ||
      disabled
    ) {
      return
    }
    inFlightRef.current = true
    // 发送按钮随后会禁用，焦点留在它上面会掉到页面外。
    if (document.activeElement === sendButtonRef.current) textareaRef.current?.focus()

    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current)
      draftTimerRef.current = null
    }

    const activeMentions = resolveMentionsForSend(
      trimmed,
      selectedMentions,
      members,
      t('teams.message.unknownSender')
    )

    try {
      await onSend({
        bodyMarkdown: trimmed,
        replyRootId: replyRootId ?? undefined,
        quotedMessageId: quotedMessage?.messageId ?? undefined,
        mentions: activeMentions.length > 0 ? activeMentions : undefined,
        attachments:
          stagedAttachments.length > 0
            ? stagedAttachments.map((a) => ({ stageId: a.stageId }))
            : undefined,
        ...(activeProposalId ? { consumedProposalId: activeProposalId } : {})
      })
    } catch {
      // 失败提示由调用方弹，这里只把内容留住。
      inFlightRef.current = false
      return
    }

    revokeAllPreviews()
    setActiveProposalId(null)
    setStagedAttachments([])
    onClearQuoted()
    onClearReplyRoot()

    const clearSent = (): void => {
      clearSentRef.current = null
      inFlightRef.current = false
      const rest = typedSinceSend(body, bodyRef.current)
      const restDraft = rest.trim().length > 0 ? rest : null
      if (draftTimerRef.current !== null) {
        window.clearTimeout(draftTimerRef.current)
        draftTimerRef.current = null
      }
      lastSavedTextRef.current = null
      setLocalDraft(rest)
      if (restDraft === null) setSelectedMentions([])
      setMentionTrigger(null)
      setLinkBarOpen(false)
      setDraftState('idle')
      // 服务端收下消息时会清掉草稿；发送期间存过的草稿里还带着已发的内容，要重存。
      if (bodyRef.current !== body) saveDraftNow(restDraft)
    }
    // 组词途中改输入框的值会打断输入法。
    if (composingRef.current) clearSentRef.current = clearSent
    else clearSent()
  }

  const hasContextBanner = quotedMessage !== null || replyRootId !== null
  const canSend =
    !disabled &&
    !sending &&
    !stagingFile &&
    (body.trim().length > 0 || stagedAttachments.length > 0)

  const renderActionButtons = (): React.ReactElement => (
    <div className="flex shrink-0 items-center gap-0.5">
      <TeamsIconButton
        data-testid="teams-composer-format-toggle"
        label={t('teams.composer.formatToggle')}
        aria-pressed={formatExpanded}
        active={formatExpanded}
        disabled={sending}
        onClick={() => setFormatExpanded((v) => !v)}
      >
        <TeamsFormatIcon />
      </TeamsIconButton>

      <TeamsEmojiPicker disabled={sending} onSelectEmoji={insertEmojiAtCursor} />

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={imagesOnly ? INLINE_IMAGE_TYPES.join(',') : ACCEPTED_ATTACHMENT_TYPES}
        data-testid="teams-composer-file-input"
        className="hidden"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? [])
          e.target.value = ''
          void handleStageFiles(picked)
        }}
      />
      <TeamsIconButton
        data-testid="teams-composer-attach-btn"
        label={t('teams.composer.attachFile')}
        tip={
          stagingFile
            ? t('teams.composer.uploadingAttachment')
            : imagesOnly
              ? t('teams.composer.channelAttachUnsupported')
              : t('teams.composer.attachFile')
        }
        disabled={stagingFile || sending}
        onClick={() => fileInputRef.current?.click()}
      >
        {stagingFile ? <Loader2 className="animate-spin" /> : <Paperclip />}
      </TeamsIconButton>

      {libraryPickerAvailable && (
        <TeamsIconButton
          data-testid="teams-composer-library-btn"
          label={t('library.compose.pickFromLibrary')}
          disabled={stagingFile || sending}
          onClick={() => setLibraryPickerOpen(true)}
        >
          <FileDownIcon />
        </TeamsIconButton>
      )}

      {members.length > 0 && (
        <TeamsIconButton
          data-testid="teams-composer-mention-trigger"
          label={t('teams.composer.mentionTrigger')}
          active={mentionTrigger !== null}
          disabled={sending}
          onClick={openMentionPicker}
        >
          <AtSign />
        </TeamsIconButton>
      )}

      {!compact && (
        <HoverTip asChild text={t('teams.composer.aiAssist')}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="teams-composer-ai-btn"
            disabled={sending}
            onClick={() =>
              startTeamsChatWithPrompt(
                {
                  conversationId,
                  title: conversationTitle || conversationId,
                  chatType
                },
                t('teams.composer.aiAssistDraftPrompt'),
                true,
                { preferSidebar: true }
              )
            }
            aria-label={t('teams.composer.aiAssist')}
            className="px-2 text-ink-fg-2"
          >
            <Sparkles />
            <span className="hidden sm:inline">{t('teams.composer.aiAssist')}</span>
          </Button>
        </HoverTip>
      )}

      <span className="mx-1 h-4 w-px bg-[var(--hairline-strong)]" aria-hidden="true" />

      {!compact && shortcutDisplay('composeSend') && (
        <span
          data-testid="teams-composer-send-hint"
          className="hidden select-none px-1 text-aux text-ink-fg-2 md:inline"
        >
          {t('teams.composer.sendShortcutHint', { key: shortcutDisplay('composeSend') })}
        </span>
      )}

      <HoverTip
        asChild
        text={
          shortcutDisplay('composeSend')
            ? `${t('teams.composer.send')} (${shortcutDisplay('composeSend')})`
            : t('teams.composer.send')
        }
      >
        <Button
          ref={sendButtonRef}
          type="submit"
          variant={canSend ? 'default' : 'ghost'}
          size="sm"
          data-testid="teams-composer-send-btn"
          aria-label={t('teams.composer.send')}
          pending={sending}
          disabled={!canSend}
          className="w-7 px-0"
        >
          <SendIcon />
        </Button>
      </HoverTip>
    </div>
  )

  return (
    <form
      data-testid="teams-composer"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onSubmit={(e) => {
        e.preventDefault()
        void submitSend()
      }}
      className={cn(
        'relative shrink-0 transition-colors',
        compact
          ? 'border-t px-3 py-2 [border-color:var(--hairline)]'
          : 'input-surface mx-5 mb-3 mt-1 rounded-[var(--r-card)] border border-ink-border px-3 py-2 focus-within:border-coral/60',
        isDraggingFile && 'bg-ink-fg/[0.06]'
      )}
    >
      {/* Drag-and-Drop Visual Indicator */}
      {isDraggingFile && (
        <div className="pointer-events-none mb-1.5 py-1 text-center text-aux text-ink-fg-1">
          {t('teams.composer.dropFilesHint')}
        </div>
      )}

      {/* @ Mention Autocomplete Popover */}
      {mentionTrigger && !disabled && (
        <div
          ref={mentionListRef}
          role="listbox"
          data-testid="teams-mention-autocomplete"
          aria-label={t('teams.composer.mentionTitle')}
          className="glass-pop absolute bottom-full left-4 right-4 z-20 mb-1.5 max-h-56 overflow-y-auto p-1 scrollbar-thin"
        >
          {filteredMembers.length === 0 ? (
            <div className="px-2.5 py-2 text-aux text-ink-fg-2">
              {t('teams.composer.mentionEmpty')}
            </div>
          ) : (
            filteredMembers.map((m, idx) => {
              const label = memberLabel(m, t('teams.message.unknownSender'))
              const active = idx === highlightedIndex
              return (
                <Button
                  key={m.mri}
                  type="button"
                  variant="ghost"
                  size="sm"
                  role="option"
                  aria-selected={active}
                  data-mention-idx={idx}
                  data-testid="teams-mention-option"
                  onMouseDown={(e) => {
                    e.preventDefault()
                    insertMemberMention(m)
                  }}
                  className={cn('w-full justify-between', active && 'bg-ink-fg/[0.08] text-ink-fg')}
                >
                  <span className="min-w-0 truncate">@{label}</span>
                  <span className="flex min-w-0 items-center gap-2 font-normal text-ink-fg-2">
                    {m.email && <span className="max-w-[180px] truncate">{m.email}</span>}
                    {m.isExternal && (
                      <StatusText tone="warn" icon={<ShieldAlert />} className="shrink-0">
                        {t('teams.composer.mentionExternal')}
                      </StatusText>
                    )}
                    {m.isBot && <span className="shrink-0">{t('teams.composer.mentionBot')}</span>}
                  </span>
                </Button>
              )
            })
          )}
        </div>
      )}

      {/* Quote Reply / Channel Thread Context Banner */}
      {hasContextBanner && (
        <div
          data-testid="teams-composer-context-banner"
          className="mb-2 flex items-start justify-between gap-2 rounded-[var(--r-ctl)] bg-ink-fg/[0.05] py-1 pl-2.5 pr-1 text-aux"
        >
          <div className="min-w-0 flex-1 space-y-0.5 py-0.5">
            {quotedMessage && (
              <div className="flex items-center gap-1.5 text-ink-fg-1">
                <CornerUpLeft size={14} className="shrink-0 text-ink-fg-2" aria-hidden="true" />
                <span className="shrink-0 font-medium">
                  {t('teams.composer.replyingQuote', {
                    sender:
                      cleanTeamsHumanLabel(quotedMessage.senderName) ||
                      t('teams.message.unknownSender')
                  })}
                </span>
                <span className="min-w-0 truncate text-ink-fg-2">
                  {quotedMessage.contentText || t('teams.message.quotedFallback')}
                </span>
              </div>
            )}
            {replyRootId !== null && (
              <div className="flex items-center gap-1.5 text-ink-fg-1">
                <MessageSquare size={14} className="shrink-0 text-ink-fg-2" aria-hidden="true" />
                <span className="shrink-0 font-medium">{t('teams.composer.replyingThread')}</span>
                {replyThreadPreview && (
                  <span className="min-w-0 truncate text-ink-fg-2">{replyThreadPreview}</span>
                )}
              </div>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="teams-composer-clear-context"
            aria-label={t('teams.composer.clearContext')}
            onClick={() => {
              onClearQuoted()
              onClearReplyRoot()
            }}
            className="size-6 px-0 text-ink-fg-2 [&_svg]:size-3.5"
          >
            <X aria-hidden />
          </Button>
        </div>
      )}

      {disabled ? (
        <p className="flex items-start gap-1.5 py-1 text-aux text-warn">
          <ShieldAlert size={14} className="mt-[3px] shrink-0" aria-hidden="true" />
          {t('teams.composer.readOnlyNotice')}
        </p>
      ) : (
        <>
          {/* Expanded Rich Formatting Toolbar (Screenshot 2) */}
          {formatExpanded && (
            <div
              data-testid="teams-composer-format-bar"
              className="mb-1.5 flex flex-wrap items-center justify-between gap-1 border-b pb-1.5 [border-color:var(--hairline)]"
            >
              <div className="flex flex-wrap items-center gap-0.5">
                <TeamsIconButton
                  data-testid="teams-composer-format-bold"
                  label={t('teams.composer.bold')}
                  disabled={sending}
                  onClick={() => wrapSelection('**', '**', 'bold')}
                  className={FORMAT_BUTTON}
                >
                  <Bold />
                </TeamsIconButton>
                <TeamsIconButton
                  data-testid="teams-composer-format-italic"
                  label={t('teams.composer.italic')}
                  disabled={sending}
                  onClick={() => wrapSelection('*', '*', 'italic')}
                  className={FORMAT_BUTTON}
                >
                  <Italic />
                </TeamsIconButton>
                <TeamsIconButton
                  data-testid="teams-composer-format-underline"
                  label={t('teams.composer.underline')}
                  disabled={sending}
                  onClick={() => wrapSelection('<u>', '</u>', 'text')}
                  className={FORMAT_BUTTON}
                >
                  <Underline />
                </TeamsIconButton>
                <TeamsIconButton
                  data-testid="teams-composer-format-strike"
                  label={t('teams.composer.strikethrough')}
                  disabled={sending}
                  onClick={() => wrapSelection('~~', '~~', 'text')}
                  className={FORMAT_BUTTON}
                >
                  <Strikethrough />
                </TeamsIconButton>

                <span className="mx-1 h-4 w-px bg-[var(--hairline-strong)]" aria-hidden="true" />

                <TeamsIconButton
                  data-testid="teams-composer-format-ul"
                  label={t('teams.composer.bulletList')}
                  disabled={sending}
                  onClick={() => prefixSelectedLines('ul')}
                  className={FORMAT_BUTTON}
                >
                  <List />
                </TeamsIconButton>
                <TeamsIconButton
                  data-testid="teams-composer-format-ol"
                  label={t('teams.composer.orderedList')}
                  disabled={sending}
                  onClick={() => prefixSelectedLines('ol')}
                  className={FORMAT_BUTTON}
                >
                  <ListOrdered />
                </TeamsIconButton>

                <span className="mx-1 h-4 w-px bg-[var(--hairline-strong)]" aria-hidden="true" />

                <TeamsIconButton
                  data-testid="teams-composer-format-highlight"
                  label={t('teams.composer.highlight')}
                  disabled={sending}
                  onClick={() => wrapSelection('<mark>', '</mark>', 'highlight')}
                  className={FORMAT_BUTTON}
                >
                  <Highlighter />
                </TeamsIconButton>
                <TeamsIconButton
                  data-testid="teams-composer-format-heading"
                  label={t('teams.composer.heading')}
                  disabled={sending}
                  onClick={() => prefixSelectedLines('heading')}
                  className={FORMAT_BUTTON}
                >
                  <Heading2 />
                </TeamsIconButton>
                <TeamsIconButton
                  data-testid="teams-composer-format-clear"
                  label={t('teams.composer.clearFormat')}
                  disabled={sending}
                  onClick={handleClearFormatting}
                  className={FORMAT_BUTTON}
                >
                  <RemoveFormatting />
                </TeamsIconButton>

                <span className="mx-1 h-4 w-px bg-[var(--hairline-strong)]" aria-hidden="true" />

                <TeamsIconButton
                  data-testid="teams-composer-format-quote"
                  label={t('teams.composer.quote')}
                  disabled={sending}
                  onClick={() => prefixSelectedLines('quote')}
                  className={FORMAT_BUTTON}
                >
                  <TextQuote />
                </TeamsIconButton>
                <TeamsIconButton
                  data-testid="teams-composer-format-link"
                  label={t('teams.composer.insertLink')}
                  disabled={sending}
                  onClick={openInlineLinkBar}
                  active={linkBarOpen}
                  className={FORMAT_BUTTON}
                >
                  <Link2 />
                </TeamsIconButton>
                <TeamsIconButton
                  data-testid="teams-composer-format-code"
                  label={t('teams.composer.inlineCode')}
                  disabled={sending}
                  onClick={() => wrapSelection('`', '`', 'code')}
                  className={FORMAT_BUTTON}
                >
                  <Code />
                </TeamsIconButton>
                <TeamsIconButton
                  data-testid="teams-composer-format-codeblock"
                  label={t('teams.composer.codeBlock')}
                  disabled={sending}
                  onClick={insertCodeBlock}
                  className={FORMAT_BUTTON}
                >
                  <SquareCode />
                </TeamsIconButton>
              </div>

              <div className="flex items-center gap-1">
                <TeamsIconButton
                  data-testid="teams-composer-preview-toggle"
                  label={t('teams.composer.previewToggle')}
                  aria-pressed={previewEnabled}
                  onClick={() => setPreviewEnabled((v) => !v)}
                  active={previewEnabled}
                  className={FORMAT_BUTTON}
                >
                  {previewEnabled ? <Eye /> : <EyeOff />}
                </TeamsIconButton>
                <TeamsIconButton
                  data-testid="teams-composer-discard-draft"
                  label={t('teams.composer.discardDraft')}
                  disabled={sending}
                  onClick={handleDiscardDraft}
                  className={cn(FORMAT_BUTTON, 'hover:text-fail')}
                >
                  <Trash2 />
                </TeamsIconButton>
              </div>
            </div>
          )}

          {/* Inline Link Input Bar */}
          {linkBarOpen && (
            <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
              <Input
                type="text"
                value={linkTextInput}
                onChange={(e) => setLinkTextInput(e.target.value)}
                placeholder={t('teams.composer.insertLink')}
                className="w-auto min-w-[100px] flex-1"
              />
              <Input
                type="url"
                value={linkUrlInput}
                onChange={(e) => setLinkUrlInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    applyInlineLink()
                  } else if (e.key === 'Escape') {
                    e.preventDefault()
                    setLinkBarOpen(false)
                  }
                }}
                placeholder={t('teams.composer.linkPrompt')}
                className="w-auto min-w-[160px] flex-[2]"
              />
              <Button type="button" size="sm" variant="secondary" onClick={applyInlineLink}>
                {t('teams.composer.insertLinkConfirm')}
              </Button>
              <TeamsIconButton
                label={t('teams.composer.clearContext')}
                onClick={() => setLinkBarOpen(false)}
              >
                <X />
              </TeamsIconButton>
            </div>
          )}

          {/* Main Input Row (Compact Bar OR Expanded Multi-line Area) */}
          <div className={cn(formatExpanded ? 'block' : 'flex flex-wrap items-end justify-end gap-1.5')}>
            <textarea
              ref={textareaRef}
              data-testid="teams-composer-input"
              aria-label={t('teams.composer.ariaLabel')}
              rows={formatExpanded ? 4 : 1}
              value={body}
              placeholder={t('teams.composer.placeholder')}
              onPaste={handlePaste}
              onChange={(e) => updateBodyText(e.target.value, e.target.selectionStart)}
              onCompositionStart={() => {
                composingRef.current = true
              }}
              onCompositionEnd={(e) => {
                composingRef.current = false
                bodyRef.current = e.currentTarget.value
                clearSentRef.current?.()
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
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
                const mod = e.metaKey || e.ctrlKey
                if (mod && e.key === 'Enter') {
                  e.preventDefault()
                  void submitSend()
                  return
                }
                if (mod && !e.shiftKey && e.key.toLowerCase() === 'b') {
                  e.preventDefault()
                  wrapSelection('**', '**', 'bold')
                  return
                }
                if (mod && !e.shiftKey && e.key.toLowerCase() === 'i') {
                  e.preventDefault()
                  wrapSelection('*', '*', 'italic')
                  return
                }
                if (mod && !e.shiftKey && e.key.toLowerCase() === 'u') {
                  e.preventDefault()
                  wrapSelection('<u>', '</u>', 'text')
                  return
                }
                if (mod && e.shiftKey && e.key.toLowerCase() === 'x') {
                  e.preventDefault()
                  wrapSelection('~~', '~~', 'text')
                  return
                }
                if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') {
                  e.preventDefault()
                  openInlineLinkBar()
                }
              }}
              className={cn(
                'w-full resize-none bg-transparent px-1 py-1 text-body leading-relaxed text-ink-fg placeholder:text-ink-fg-2 focus:outline-none',
                !formatExpanded && 'min-h-[34px] max-h-36 min-w-48 flex-1 overflow-y-auto py-1',
                formatExpanded && 'min-h-[88px] max-h-56 overflow-y-auto'
              )}
            />

            {!formatExpanded && renderActionButtons()}
          </div>

          {/* Live Formatted Markdown Preview Strip (Expanded mode) */}
          {livePreviewHtml && (
            <Surface
              padding="none"
              data-testid="teams-composer-markdown-preview"
              className="mt-1.5 px-2.5 py-1.5"
            >
              <div className="mb-0.5 text-aux text-ink-fg-2">
                {t('teams.composer.previewLabel')}
              </div>
              <div
                className={cn(
                  'max-h-32 overflow-y-auto break-words text-body leading-relaxed text-ink-fg-1',
                  TEAMS_RICH_HTML_CLASS
                )}
                dangerouslySetInnerHTML={{ __html: livePreviewHtml }}
              />
            </Surface>
          )}

          {/* Staged Attachment & Image Chips */}
          {stagedAttachments.length > 0 && (
            <div
              data-testid="teams-composer-staged-attachments"
              className="mt-2 flex flex-wrap gap-1.5"
            >
              {stagedAttachments.map((att) => {
                const thumbUrl = previewUrls[att.stageId]
                return (
                  <Chip
                    key={att.stageId}
                    data-testid="teams-staged-attachment-chip"
                    leading={
                      thumbUrl ? (
                        <img
                          src={thumbUrl}
                          alt={att.filename}
                          data-testid="teams-staged-attachment-thumb"
                          className="size-7 rounded-[var(--r-small)] object-cover"
                        />
                      ) : (
                        <Paperclip />
                      )
                    }
                    trailing={
                      typeof att.size === 'number' && (
                        <span className="tabular-nums text-ink-fg-2">
                          {formatBytesShort(att.size)}
                        </span>
                      )
                    }
                    onRemove={() => removeStagedAttachment(att.stageId)}
                    removeLabel={t('teams.composer.removeAttachment', {
                      name: att.filename ?? att.stageId
                    })}
                    className={cn('max-w-[280px]', thumbUrl && 'h-9')}
                  >
                    {att.filename ?? att.stageId}
                  </Chip>
                )
              })}
            </div>
          )}

          {/* Footer / Expanded Bottom Bar */}
          {(formatExpanded || draftState !== 'idle') && (
            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-aux text-ink-fg-2">
                {draftState === 'saving' && (
                  <span data-testid="teams-draft-status">{t('teams.composer.savingDraft')}</span>
                )}
                {draftState === 'saved' && (
                  <span data-testid="teams-draft-status">{t('teams.composer.draftSaved')}</span>
                )}
                {draftState === 'error' && (
                  <span data-testid="teams-draft-status" className="text-fail">
                    {t('teams.composer.draftSaveFailed')}
                  </span>
                )}
                {draftState === 'idle' && formatExpanded && !compact && (
                  <span>{t('teams.composer.sendUndoDelay', { seconds: 10 })}</span>
                )}
              </div>

              {formatExpanded && renderActionButtons()}
            </div>
          )}
        </>
      )}
      {libraryPickerAvailable && (
        <LibraryFilePickerDialog
          open={libraryPickerOpen}
          onOpenChange={setLibraryPickerOpen}
          onConfirm={(files) => void handleStageLibraryFiles(files)}
        />
      )}
    </form>
  )
}
