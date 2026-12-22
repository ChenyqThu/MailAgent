import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  AtSign,
  Bold,
  Code,
  CornerUpLeft,
  Eye,
  EyeOff,
  FileCode2,
  FileDown,
  Heading2,
  Highlighter,
  Italic,
  Link2,
  List,
  ListOrdered,
  Loader2,
  MessageSquare,
  Paperclip,
  Quote,
  RemoveFormatting,
  SendHorizontal,
  ShieldAlert,
  Sparkles,
  Strikethrough,
  Trash2,
  Underline,
  X
} from 'lucide-react'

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
import { LibraryFilePickerDialog } from '@shared/components/library/LibraryFilePickerDialog'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { desktopMacEnabled } from '@shared/navigation/useNavGates'
import { startTeamsChatWithPrompt } from '@shared/state/ai-chat-panel'
import { toastFailure } from '@shared/lib/toastFailure'

import { TeamsEmojiPicker } from './TeamsEmojiPicker'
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
      stagingFile ||
      disabled
    ) {
      return
    }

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

    revokeAllPreviews()
    lastSavedTextRef.current = null
    setLocalDraft('')
    setSelectedMentions([])
    setActiveProposalId(null)
    setStagedAttachments([])
    setMentionTrigger(null)
    setLinkBarOpen(false)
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

  const formatButtonClass =
    'inline-flex h-6 w-6 items-center justify-center rounded text-ink-fg-2 transition-colors hover:bg-ink-3 hover:text-ink-fg disabled:pointer-events-none disabled:opacity-40'
  const actionIconClass =
    'inline-flex h-7 w-7 items-center justify-center rounded-[var(--r-ctl)] text-ink-fg-2 transition-colors hover:bg-ink-3 hover:text-ink-fg disabled:pointer-events-none disabled:opacity-40'

  const renderActionButtons = (): React.ReactElement => (
    <div className="flex shrink-0 items-center gap-0.5">
      <HoverTip asChild text={t('teams.composer.formatToggle')}>
        <button
          type="button"
          data-testid="teams-composer-format-toggle"
          aria-label={t('teams.composer.formatToggle')}
          aria-pressed={formatExpanded}
          disabled={sending}
          onClick={() => setFormatExpanded((v) => !v)}
          className={cn(
            actionIconClass,
            formatExpanded && 'bg-coral/15 text-coral hover:bg-coral/20 hover:text-coral'
          )}
        >
          <TeamsFormatIcon />
        </button>
      </HoverTip>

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
      <HoverTip
        asChild
        text={
          stagingFile
            ? t('teams.composer.uploadingAttachment')
            : imagesOnly
              ? t('teams.composer.channelAttachUnsupported')
              : t('teams.composer.attachFile')
        }
      >
        <button
          type="button"
          data-testid="teams-composer-attach-btn"
          disabled={stagingFile || sending}
          onClick={() => fileInputRef.current?.click()}
          aria-label={t('teams.composer.attachFile')}
          className={actionIconClass}
        >
          {stagingFile ? (
            <Loader2 size={14} className="animate-spin text-coral" aria-hidden="true" />
          ) : (
            <Paperclip size={14} aria-hidden="true" />
          )}
        </button>
      </HoverTip>

      {libraryPickerAvailable && (
        <HoverTip asChild text={t('library.compose.pickFromLibrary')}>
          <button
            type="button"
            data-testid="teams-composer-library-btn"
            disabled={stagingFile || sending}
            onClick={() => setLibraryPickerOpen(true)}
            aria-label={t('library.compose.pickFromLibrary')}
            className={actionIconClass}
          >
            <FileDown size={14} aria-hidden="true" />
          </button>
        </HoverTip>
      )}

      {members.length > 0 && (
        <HoverTip asChild text={t('teams.composer.mentionTrigger')}>
          <button
            type="button"
            data-testid="teams-composer-mention-trigger"
            disabled={sending}
            onClick={openMentionPicker}
            aria-label={t('teams.composer.mentionTrigger')}
            className={cn(
              actionIconClass,
              mentionTrigger && 'bg-coral/15 text-coral'
            )}
          >
            <AtSign size={14} aria-hidden="true" />
          </button>
        </HoverTip>
      )}

      {!compact && (
        <HoverTip asChild text={t('teams.composer.aiAssist')}>
          <button
            type="button"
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
            className="inline-flex h-7 items-center gap-1 rounded-[var(--r-ctl)] px-1.5 text-aux text-coral transition-colors hover:bg-coral/12 disabled:pointer-events-none disabled:opacity-40"
          >
            <Sparkles size={13} aria-hidden="true" />
            <span className="hidden sm:inline">{t('teams.composer.aiAssist')}</span>
          </button>
        </HoverTip>
      )}

      <span className="mx-1 h-4 w-px bg-ink-border-soft" aria-hidden="true" />

      {!compact && shortcutDisplay('composeSend') && (
        <span
          data-testid="teams-composer-send-hint"
          className="hidden select-none px-1 text-aux text-ink-fg-3 md:inline"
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
          type="submit"
          variant={canSend ? 'default' : 'ghost'}
          size="sm"
          data-testid="teams-composer-send-btn"
          aria-label={t('teams.composer.send')}
          pending={sending}
          disabled={!canSend}
          className={cn(
            'h-7 w-7 p-0',
            !canSend && 'text-ink-fg-3'
          )}
        >
          <SendHorizontal size={14} aria-hidden="true" />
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
          ? 'border-t border-ink-border-soft bg-ink-2 px-3 py-2'
          : 'mx-5 mb-3 mt-1 rounded-[var(--r-card)] border border-ink-border bg-ink-2 px-3 py-2 focus-within:border-coral/50',
        formatExpanded && !compact && 'border-b-2 border-b-coral/70',
        isDraggingFile && 'border-coral/60 bg-coral/[0.04] ring-1 ring-coral/40'
      )}
    >
      {/* Drag-and-Drop Visual Indicator */}
      {isDraggingFile && (
        <div className="pointer-events-none mb-1.5 flex items-center justify-center rounded border border-dashed border-coral/50 bg-coral/[0.06] py-1 text-aux text-coral">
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
                  data-mention-idx={idx}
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
          {/* Expanded Rich Formatting Toolbar (Screenshot 2) */}
          {formatExpanded && (
            <div
              data-testid="teams-composer-format-bar"
              className="mb-1.5 flex flex-wrap items-center justify-between gap-1 border-b border-ink-border-soft pb-1.5"
            >
              <div className="flex flex-wrap items-center gap-0.5">
                <HoverTip asChild text={t('teams.composer.bold')}>
                  <button
                    type="button"
                    data-testid="teams-composer-format-bold"
                    aria-label={t('teams.composer.bold')}
                    disabled={sending}
                    onClick={() => wrapSelection('**', '**', 'bold')}
                    className={formatButtonClass}
                  >
                    <Bold size={13} aria-hidden="true" />
                  </button>
                </HoverTip>
                <HoverTip asChild text={t('teams.composer.italic')}>
                  <button
                    type="button"
                    data-testid="teams-composer-format-italic"
                    aria-label={t('teams.composer.italic')}
                    disabled={sending}
                    onClick={() => wrapSelection('*', '*', 'italic')}
                    className={formatButtonClass}
                  >
                    <Italic size={13} aria-hidden="true" />
                  </button>
                </HoverTip>
                <HoverTip asChild text={t('teams.composer.underline')}>
                  <button
                    type="button"
                    data-testid="teams-composer-format-underline"
                    aria-label={t('teams.composer.underline')}
                    disabled={sending}
                    onClick={() => wrapSelection('<u>', '</u>', 'text')}
                    className={formatButtonClass}
                  >
                    <Underline size={13} aria-hidden="true" />
                  </button>
                </HoverTip>
                <HoverTip asChild text={t('teams.composer.strikethrough')}>
                  <button
                    type="button"
                    data-testid="teams-composer-format-strike"
                    aria-label={t('teams.composer.strikethrough')}
                    disabled={sending}
                    onClick={() => wrapSelection('~~', '~~', 'text')}
                    className={formatButtonClass}
                  >
                    <Strikethrough size={13} aria-hidden="true" />
                  </button>
                </HoverTip>

                <span className="mx-1 h-3.5 w-px bg-ink-border-soft" aria-hidden="true" />

                <HoverTip asChild text={t('teams.composer.bulletList')}>
                  <button
                    type="button"
                    data-testid="teams-composer-format-ul"
                    aria-label={t('teams.composer.bulletList')}
                    disabled={sending}
                    onClick={() => prefixSelectedLines('ul')}
                    className={formatButtonClass}
                  >
                    <List size={13} aria-hidden="true" />
                  </button>
                </HoverTip>
                <HoverTip asChild text={t('teams.composer.orderedList')}>
                  <button
                    type="button"
                    data-testid="teams-composer-format-ol"
                    aria-label={t('teams.composer.orderedList')}
                    disabled={sending}
                    onClick={() => prefixSelectedLines('ol')}
                    className={formatButtonClass}
                  >
                    <ListOrdered size={13} aria-hidden="true" />
                  </button>
                </HoverTip>

                <span className="mx-1 h-3.5 w-px bg-ink-border-soft" aria-hidden="true" />

                <HoverTip asChild text={t('teams.composer.highlight')}>
                  <button
                    type="button"
                    data-testid="teams-composer-format-highlight"
                    aria-label={t('teams.composer.highlight')}
                    disabled={sending}
                    onClick={() => wrapSelection('<mark>', '</mark>', 'highlight')}
                    className={formatButtonClass}
                  >
                    <Highlighter size={13} aria-hidden="true" />
                  </button>
                </HoverTip>
                <HoverTip asChild text={t('teams.composer.heading')}>
                  <button
                    type="button"
                    data-testid="teams-composer-format-heading"
                    aria-label={t('teams.composer.heading')}
                    disabled={sending}
                    onClick={() => prefixSelectedLines('heading')}
                    className={formatButtonClass}
                  >
                    <Heading2 size={13} aria-hidden="true" />
                  </button>
                </HoverTip>
                <HoverTip asChild text={t('teams.composer.clearFormat')}>
                  <button
                    type="button"
                    data-testid="teams-composer-format-clear"
                    aria-label={t('teams.composer.clearFormat')}
                    disabled={sending}
                    onClick={handleClearFormatting}
                    className={formatButtonClass}
                  >
                    <RemoveFormatting size={13} aria-hidden="true" />
                  </button>
                </HoverTip>

                <span className="mx-1 h-3.5 w-px bg-ink-border-soft" aria-hidden="true" />

                <HoverTip asChild text={t('teams.composer.quote')}>
                  <button
                    type="button"
                    data-testid="teams-composer-format-quote"
                    aria-label={t('teams.composer.quote')}
                    disabled={sending}
                    onClick={() => prefixSelectedLines('quote')}
                    className={formatButtonClass}
                  >
                    <Quote size={13} aria-hidden="true" />
                  </button>
                </HoverTip>
                <HoverTip asChild text={t('teams.composer.insertLink')}>
                  <button
                    type="button"
                    data-testid="teams-composer-format-link"
                    aria-label={t('teams.composer.insertLink')}
                    disabled={sending}
                    onClick={openInlineLinkBar}
                    className={cn(formatButtonClass, linkBarOpen && 'bg-coral/15 text-coral')}
                  >
                    <Link2 size={13} aria-hidden="true" />
                  </button>
                </HoverTip>
                <HoverTip asChild text={t('teams.composer.inlineCode')}>
                  <button
                    type="button"
                    data-testid="teams-composer-format-code"
                    aria-label={t('teams.composer.inlineCode')}
                    disabled={sending}
                    onClick={() => wrapSelection('`', '`', 'code')}
                    className={formatButtonClass}
                  >
                    <Code size={13} aria-hidden="true" />
                  </button>
                </HoverTip>
                <HoverTip asChild text={t('teams.composer.codeBlock')}>
                  <button
                    type="button"
                    data-testid="teams-composer-format-codeblock"
                    aria-label={t('teams.composer.codeBlock')}
                    disabled={sending}
                    onClick={insertCodeBlock}
                    className={formatButtonClass}
                  >
                    <FileCode2 size={13} aria-hidden="true" />
                  </button>
                </HoverTip>
              </div>

              <div className="flex items-center gap-1">
                <HoverTip asChild text={t('teams.composer.previewToggle')}>
                  <button
                    type="button"
                    data-testid="teams-composer-preview-toggle"
                    aria-label={t('teams.composer.previewToggle')}
                    aria-pressed={previewEnabled}
                    onClick={() => setPreviewEnabled((v) => !v)}
                    className={cn(
                      formatButtonClass,
                      previewEnabled && 'bg-ink-3 text-ink-fg'
                    )}
                  >
                    {previewEnabled ? (
                      <Eye size={13} aria-hidden="true" />
                    ) : (
                      <EyeOff size={13} aria-hidden="true" />
                    )}
                  </button>
                </HoverTip>
                <HoverTip asChild text={t('teams.composer.discardDraft')}>
                  <button
                    type="button"
                    data-testid="teams-composer-discard-draft"
                    aria-label={t('teams.composer.discardDraft')}
                    disabled={sending}
                    onClick={handleDiscardDraft}
                    className={cn(formatButtonClass, 'hover:text-danger')}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </HoverTip>
              </div>
            </div>
          )}

          {/* Inline Link Input Bar */}
          {linkBarOpen && (
            <div className="mb-1.5 flex flex-wrap items-center gap-1.5 rounded-[var(--r-ctl)] border border-ink-border-soft bg-ink-3/70 px-2 py-1">
              <input
                type="text"
                value={linkTextInput}
                onChange={(e) => setLinkTextInput(e.target.value)}
                placeholder={t('teams.composer.insertLink')}
                className="min-w-[100px] flex-1 bg-transparent text-aux text-ink-fg placeholder:text-ink-fg-3 focus:outline-none"
              />
              <input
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
                className="min-w-[160px] flex-[2] bg-transparent font-mono text-aux text-ink-fg placeholder:text-ink-fg-3 focus:outline-none"
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={applyInlineLink}
                className="h-6 px-2 text-aux"
              >
                OK
              </Button>
              <button
                type="button"
                aria-label={t('teams.composer.clearContext')}
                onClick={() => setLinkBarOpen(false)}
                className="rounded p-0.5 text-ink-fg-3 hover:bg-ink-4 hover:text-ink-fg"
              >
                <X size={12} />
              </button>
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
              disabled={sending}
              placeholder={t('teams.composer.placeholder')}
              onPaste={handlePaste}
              onChange={(e) => updateBodyText(e.target.value, e.target.selectionStart)}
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
                'w-full resize-none bg-transparent px-1 py-1 text-body leading-relaxed text-ink-fg placeholder:text-ink-fg-3 focus:outline-none',
                !formatExpanded && 'min-h-[34px] max-h-36 min-w-48 flex-1 overflow-y-auto py-1',
                formatExpanded && 'min-h-[88px] max-h-56 overflow-y-auto'
              )}
            />

            {!formatExpanded && renderActionButtons()}
          </div>

          {/* Live Formatted Markdown Preview Strip (Expanded mode) */}
          {livePreviewHtml && (
            <div
              data-testid="teams-composer-markdown-preview"
              className="mt-1.5 rounded-[var(--r-ctl)] border border-ink-border-soft bg-ink-3/50 px-2.5 py-1.5"
            >
              <div className="mb-0.5 text-aux font-medium text-ink-fg-3">
                {t('teams.composer.previewLabel')}
              </div>
              <div
                className={cn(
                  'max-h-32 overflow-y-auto break-words text-body leading-relaxed text-ink-fg-1',
                  TEAMS_RICH_HTML_CLASS
                )}
                dangerouslySetInnerHTML={{ __html: livePreviewHtml }}
              />
            </div>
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
                  <span
                    key={att.stageId}
                    data-testid="teams-staged-attachment-chip"
                    className="inline-flex items-center gap-1.5 rounded-[var(--r-ctl)] border border-ink-border bg-ink-3 px-2 py-1 text-aux text-ink-fg-1"
                  >
                    {thumbUrl ? (
                      <img
                        src={thumbUrl}
                        alt={att.filename}
                        data-testid="teams-staged-attachment-thumb"
                        className="h-7 w-7 shrink-0 rounded border border-ink-border-soft object-cover"
                      />
                    ) : (
                      <Paperclip size={11} className="shrink-0 text-coral" aria-hidden="true" />
                    )}
                    <span className="max-w-[180px] truncate">{att.filename ?? att.stageId}</span>
                    {typeof att.size === 'number' && (
                      <span className="font-mono text-micro text-ink-fg-3">
                        {formatBytesShort(att.size)}
                      </span>
                    )}
                    <button
                      type="button"
                      data-testid="teams-staged-attachment-remove"
                      aria-label={t('teams.composer.removeAttachment', { name: att.filename ?? att.stageId })}
                      onClick={() => removeStagedAttachment(att.stageId)}
                      className="rounded p-0.5 text-ink-fg-3 hover:bg-ink-4 hover:text-ink-fg"
                    >
                      <X size={11} />
                    </button>
                  </span>
                )
              })}
            </div>
          )}

          {/* Footer / Expanded Bottom Bar */}
          {(formatExpanded || draftState !== 'idle') && (
            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-aux text-ink-fg-3">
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
                {draftState === 'idle' && formatExpanded && !compact && (
                  <span className="text-aux text-ink-fg-3">
                    {t('teams.composer.sendUndoDelay', { seconds: 10 })}
                  </span>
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
