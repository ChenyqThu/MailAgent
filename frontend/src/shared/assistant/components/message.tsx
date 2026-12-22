// chat-panel P4 Phase 01 — assistant-ui message renderers (MailAgent token skin).
//
// Adopts the Phase 00 spike paradigm (headless MessagePrimitive + MailAgent
// tokens): user bubble on --c-accent, assistant bubble on bg-ink-3 + hairline.
// The assistant bubble renders parts through `assistantPartComponents`
// (text → Streamdown, reasoning → collapsible, tool-call → ToolTraceCard).
// User messages flip into the EditComposer on edit; assistant messages carry a
// hover Copy/Reload action bar. Theme three-state + 6 accents reskin for free —
// only CSS variables drive color.

import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, Archive, Paperclip, RotateCcw } from 'lucide-react'
import { useRouter } from '@tanstack/react-router'
import {
  ActionBarPrimitive,
  ComposerPrimitive,
  MessagePrimitive,
  useAuiState,
  type Attachment
} from '@assistant-ui/react'

import { cn } from '@shared/lib/cn'
import { ImageLightbox } from '@shared/components/email/EmailBodyFrame'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Kbd } from '@shared/components/ui/Kbd'
import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { navigateToLibraryFile } from '@shared/components/library/deeplink'
import type { ChatLibraryPartData } from '@shared/assistant/runtime/chatAttachmentAdapter'
import { parseQueuedFollowups } from '@shared/assistant/queuedFollowups'

import { getAssistantPartComponents } from '../tools/registerToolUIs'
import { AssistantParts } from './AssistantParts'
import { TurnPresence, TurnPresenceEmpty } from './TurnPresence'
import {
  classifyTurnError,
  turnErrorText,
  type TurnErrorKind
} from '@shared/assistant/turnErrorText'
import { AssistantActionBar, UserActionBar } from './action-bar'
import { FollowupSuggestions } from './FollowupSuggestions'
import { CompactCard, type CompactCardData } from './CompactCard'
import { useChatComposerControls } from './composerControlsContext'
import { useThreadReadOnly } from './threadReadOnlyContext'

/** Displayable image bytes of a sent attachment, or null for a non-image one. The AI SDK converter
 *  turns a user `file` part with an image/* mediaType into `{type:'image', image:<data URL>}` inside
 *  attachment.content (react-ai-sdk convertMessage.ts) — the only producer of these, so "no image
 *  part" means a genuinely non-image attachment and the caller falls back to the name pill. */
function attachmentImageSrc(attachment: Attachment): string | null {
  for (const part of attachment.content ?? []) {
    if (part.type === 'image' && typeof part.image === 'string') return part.image
  }
  return null
}

/** issue #61 Lane 3 (A2) — sent attachments under the user bubble. File parts on a user UIMessage
 *  surface as thread-message `attachments` (AISDKMessageConverter), both live and on session reload
 *  — without this row a sent image "disappears" again the moment the chip clears.
 *
 *  dogfood 07-27 (Lane D) — images render as a bounded thumbnail, not a paperclip pill: the pill
 *  showed only the filename, so a pasted screenshot still looked absent from the history (owner:
 *  「发出后，消息历史里没有显示图片」). assistant-ui has no image primitive for this —
 *  AttachmentPrimitive.unstable_Thumb renders the file EXTENSION as text — so the img element is ours.
 *  Sizes are capped (the src is a data URL up to CHAT_IMAGE_MAX_PAYLOAD_CHARS, and a 1568px-edge
 *  image at natural size would dwarf the bubble); multiple images wrap in the flex row.
 *
 *  🔴 Exported because there are TWO user-bubble renderers: this one (email panel) and
 *  AgentMessage.tsx's AgentUserMessage (general chat / Cmd+O, demo-fidelity layout). The general
 *  surface shipped with NO attachments row at all, so a sent image vanished there completely — the
 *  converter routes user `file` parts to `attachments` and DELETES them from `content`, so a
 *  Parts-only renderer drops them on the floor. One row, both surfaces: a third copy would just
 *  diverge again. Mount it as a sibling of the bubble under a `flex-col items-end` root. */
export function UserMessageAttachments(): React.JSX.Element {
  const { t } = useTranslation()
  const [previewSrc, setPreviewSrc] = useState<string | null>(null)
  return (
    <div className="mt-1 flex max-w-[80%] flex-wrap justify-end gap-1">
      <MessagePrimitive.Attachments>
        {({ attachment }) => {
          const imageSrc = attachmentImageSrc(attachment)
          if (imageSrc !== null) {
            return (
              // 点击放大（role/tabIndex 加在图本身，而不是外面套一层 <button>：图是这条 flex-wrap
              // 行的直接子元素，包一层会改掉换行布局）。缩略图受限于气泡宽度，原图要看细节只能放大。
              <HoverTip asChild text={attachment.name}>
                <img
                  src={imageSrc}
                  alt={attachment.name}
                  role="button"
                  tabIndex={0}
                  aria-label={t('chat.attachment.preview', { defaultValue: 'Preview image' })}
                  onClick={() => setPreviewSrc(imageSrc)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setPreviewSrc(imageSrc)
                    }
                  }}
                  className="max-h-40 max-w-[min(240px,100%)] cursor-zoom-in rounded-lg border border-ink-border bg-ink-3"
                />
              </HoverTip>
            )
          }
          return (
            <span className="inline-flex max-w-[200px] items-center gap-1 rounded-md border border-ink-border bg-ink-3 px-2 py-0.5 text-micro text-ink-fg-2">
              <Paperclip size={10} strokeWidth={2} className="shrink-0 text-ink-fg-3" />
              <span className="truncate">{attachment.name}</span>
            </span>
          )
        }}
      </MessagePrimitive.Attachments>
      {previewSrc !== null && (
        <ImageLightbox src={previewSrc} onClose={() => setPreviewSrc(null)} />
      )}
    </div>
  )
}

/** P2-L5（design §1.4）—— 「已存入资料库 / 未归档」chip 行。
 *
 *  数据来自用户消息的 `data-library` part（`chatAttachmentAdapter.send()` 挂的）。为什么读
 *  `message.content` 而不是走 `MessagePrimitive.Parts` 的 `data.by_name` 槽：那个槽渲染在
 *  **气泡里**，而这行是气泡外的附件区；而且纯图发送时气泡整个不渲染（`hasBubbleContent`），
 *  chip 会跟着消失。react-ai-sdk 的 converter 把 `data-*` 转成 `{type:'data', name, data}` 并
 *  保留在 user content 里（只有 `file` part 被搬去 attachments），所以这里读得到。
 *
 *  🔴 与 `UserMessageAttachments` 一样，两个用户气泡渲染器（本文件 + AgentMessage.tsx）共用
 *  这一份；第三份副本只会再次分叉。 */
export function UserMessageLibraryChips(): React.JSX.Element | null {
  const { t } = useTranslation()
  // useRouter({ warn: false }) 而非 useNavigate()：本组件也出现在没有 router 的场地
  // （AssistantChatModal / 未来的独立窗口），同 ModelPicker 的既有理由。
  const router = useRouter({ warn: false })
  // 🔴 selector 只取**引用稳定**的 content 本身，filter 放到 useMemo 里：`useAuiState` 底下是
  // useSyncExternalStore，selector 每次返回一个新数组会让 getSnapshot 的缓存失效 → 无限重渲染
  // （React 的 "The result of getSnapshot should be cached" + Maximum update depth）。
  const content = useAuiState((s) => s.message.content)
  const chips = useMemo(
    () =>
      content.filter(
        (part): part is { type: 'data'; name: string; data: ChatLibraryPartData } =>
          part.type === 'data' && (part as { name?: string }).name === 'library'
      ),
    [content]
  )
  if (chips.length === 0) return null
  return (
    <div className="mt-1 flex max-w-[80%] flex-wrap justify-end gap-1">
      {chips.map((chip, index) => {
        const { archived, fileId, name } = chip.data
        const canOpen = archived && fileId != null
        return (
          <HoverTip
            key={`${name}-${index}`}
            asChild
            text={archived ? name : t('library.chip.notArchivedHint')}
          >
            <button
              type="button"
              // aria-disabled 而不是 disabled：没存进资料库时也要能悬停看到原因。
              aria-disabled={!canOpen || undefined}
              onClick={() => {
                if (canOpen) navigateToLibraryFile(router, fileId)
              }}
              className={cn(
                'inline-flex max-w-[220px] items-center gap-1 rounded-md border px-2 py-0.5 text-micro',
                canOpen
                  ? 'cursor-pointer border-ink-border bg-ink-3 text-ink-fg-2 hover:border-[rgb(var(--c-accent))] hover:text-ink-fg'
                  : 'cursor-default border-ink-border bg-ink-2 text-ink-fg-3'
              )}
            >
              {archived ? (
                <Archive size={10} strokeWidth={2} className="shrink-0 text-ink-fg-3" />
              ) : (
                <AlertCircle size={10} strokeWidth={2} className="shrink-0 text-ink-fg-3" />
              )}
              <span className="truncate">{name}</span>
              <span className="shrink-0 text-ink-fg-3">
                {archived ? t('library.chip.archived') : t('library.chip.notArchived')}
              </span>
            </button>
          </HoverTip>
        )
      })}
    </div>
  )
}

/** 用户气泡的正文。普通消息走 `MessagePrimitive.Parts`；`<queued_followups>` 信封拆成几条
 *  正常的消息行 —— 那个 XML 是发给模型的载体，不是给人看的。
 *
 *  🔴 两处用户气泡（本文件的邮件面板版 + components/agents/AgentMessage.tsx 的 agent 视图版）
 *  必须都用它。dogfood 0903 owner 在事项跟进里看到的就是没走这条路的那份：气泡里原样打着
 *  `<queued_followups><message>…</message></queued_followups>`。样式差异留在各自气泡壳上，
 *  正文只有这一份。 */
export function UserMessageBody(): React.JSX.Element {
  const { t } = useTranslation()
  // 🔴 与 UserMessageLibraryChips 同一条纪律（那边的长注释是这条的出处）：selector 只取
  // 引用稳定的 content，解析放 useMemo。parseQueuedFollowups 命中时返回**新数组**，放在
  // selector 里会让 useAuiState 底下 useSyncExternalStore 的 getSnapshot 每次都变 → 整页
  // 崩在 Maximum update depth exceeded。未命中返回 null（稳定）所以只有带
  // `<queued_followups>` 信封的会话会炸 —— 0903 dogfood 实测：团队 → 事项跟进一点就白屏。
  const content = useAuiState((s) => s.message.content)
  const queued = useMemo(
    () =>
      parseQueuedFollowups(
        content
          .filter((part) => part.type === 'text')
          .map((part) => ('text' in part ? part.text : ''))
          .join('')
      ),
    [content]
  )
  if (queued === null) return <MessagePrimitive.Parts />
  return (
    <div className="space-y-1.5">
      <div className="text-micro font-medium opacity-75">
        {t('chat.queuedInput.dispatchedLabel')}
      </div>
      {queued.map((message, index) => (
        <p key={index}>{message}</p>
      ))}
    </div>
  )
}

export function UserMessage(): React.JSX.Element {
  const hasAttachments = useAuiState((s) => (s.message.attachments?.length ?? 0) > 0)
  // An image-only send has no text part — skip the accent bubble instead of painting an empty pill.
  const hasBubbleContent = useAuiState((s) => s.message.content.length > 0)
  return (
    <MessagePrimitive.Root className="group mb-4 flex w-full flex-col items-end">
      {hasBubbleContent && (
        // overflow-wrap:anywhere — 与 AgentMessage.tsx 的用户气泡同规: 长 URL 是单个无空格
        // token, 不给断点就会撑破 max-w-[80%] 横向溢出。两处气泡是同一缺陷的两份副本, 改一处
        // 必改另一处(该文件顶部注释已记过这两个 surface 容易分叉)。
        <div className="chat-user-enter max-w-[80%] rounded-2xl rounded-br-md bg-[rgb(var(--c-accent))] px-3.5 py-2 text-body leading-relaxed text-[rgb(var(--c-accent-fg))] shadow-sm [overflow-wrap:anywhere]">
          <UserMessageBody />
        </div>
      )}
      {hasAttachments && <UserMessageAttachments />}
      <UserMessageLibraryChips />
      <UserActionBar />
    </MessagePrimitive.Root>
  )
}

const TURN_ERROR_TITLE: Record<TurnErrorKind, string> = {
  auth: 'chat.error.noKey',
  quota: 'chat.error.quota',
  network: 'chat.error.network',
  busy: 'chat.error.busy',
  unknown: 'chat.aiSdk.turnError'
}

/** issue #61 Lane 3 (A2/C) — stream-error footer. A failed turn (message status incomplete/error)
 *  previously rendered NOTHING here (no ErrorPrimitive anywhere), so an upstream reject — e.g. a
 *  non-vision model 400ing on an image file part — looked like the answer silently vanished. The
 *  gateway already forwards the real error text (server.ts onError); surface it, plus a plain-words
 *  hint when the conversation carries image attachments (no provider capability table yet — batch 2). */
export function AssistantMessageError(): React.JSX.Element | null {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const detailsId = useId()
  const readOnly = useThreadReadOnly()
  const sendDisabled = useChatComposerControls()?.sendDisabled === true
  const isLast = useAuiState((s) => s.message.isLast)
  const error = useAuiState((s) =>
    s.message.status?.type === 'incomplete' && s.message.status.reason === 'error'
      ? s.message.status.error
      : undefined
  )
  const threadHasImage = useAuiState((s) =>
    s.thread.messages.some(
      (m) => m.role === 'user' && (m.attachments ?? []).some((a) => a.type === 'image')
    )
  )
  if (error === undefined) return null
  const detail = turnErrorText(error) ?? ''
  return (
    <div className="rounded-md border border-fail/30 bg-fail/10 px-2.5 py-1.5 text-aux text-fail">
      <div className="font-medium">{t(TURN_ERROR_TITLE[classifyTurnError(detail)])}</div>
      {threadHasImage && (
        <div className="mt-1 text-micro text-ink-fg-2">{t('chat.aiSdk.visionHint')}</div>
      )}
      <div className="mt-1 flex flex-wrap items-center gap-2">
        {/* 从更早的一条重新生成会丢掉它后面的消息，所以只在最后一条上给。 */}
        {!readOnly && isLast && (
          <ActionBarPrimitive.Reload asChild disabled={sendDisabled}>
            <Button variant="secondary" size="sm">
              <RotateCcw strokeWidth={2} />
              {t('chat.messageActions.regenerate')}
            </Button>
          </ActionBarPrimitive.Reload>
        )}
        {detail.length > 0 && (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen(!open)}
            className="inline-flex items-center gap-1 rounded-md text-aux text-ink-fg-2 transition-colors duration-fast hover:text-ink-fg"
          >
            {t('chat.approvalShell.details')}
            <CollapseChevron expanded={open} />
          </button>
        )}
      </div>
      {detail.length > 0 && (
        <CollapsibleRegion expanded={open} id={detailsId} unmountOnExit bodyClassName="pt-1">
          <div className="scrollbar-thin max-h-40 overflow-y-auto break-words font-mono text-micro opacity-80">
            {detail}
          </div>
          <CopyDetailsButton details={detail} />
        </CollapsibleRegion>
      )}
    </div>
  )
}

export function AssistantMessage(): React.JSX.Element {
  // Phase 04a — flag-aware part components (generic ToolTraceCard fallback always; A2UI
  // per-tool cards added as tools.by_name — rich cards always on since S3; consecutive tool
  // calls folded by ToolGroupCard). living-bot-avatar WP5 — the turn status surface moved OUT
  // of the Empty slot into TurnPresence above the bubble (the avatar must persist through
  // writing/tool phases; Empty unmounts on the first part). Empty is explicit null so the
  // no-content phase draws nothing inside the bubble. Memoized once per mount so the object
  // reference stays stable across re-renders.
  const partComponents = useMemo(
    () => ({ ...getAssistantPartComponents(), Empty: TurnPresenceEmpty }),
    []
  )
  // Pre-first-token (and empty aborted history rows) the bubble has zero parts — skip the shell
  // instead of painting an empty bordered pill (TurnPresence above narrates the run). An errored
  // turn can also have zero parts but must keep the shell: the error footer lives inside it.
  const hasBubbleContent = useAuiState(
    (s) =>
      s.message.content.length > 0 ||
      (s.message.status?.type === 'incomplete' && s.message.status.reason === 'error')
  )
  return (
    <MessagePrimitive.Root className="group mb-4 flex w-full flex-col items-start">
      {/* WP5 — in-flow presence row: animated avatar + (stage-gated) status text, latest
          assistant message only (TurnPresence's own isLast/readOnly gates). Interactive email
          panel has no bound agent → official assistant look (no config). */}
      <TurnPresence className="mb-1.5" />
      {hasBubbleContent && (
        <div className="min-w-0 max-w-[85%] space-y-1.5 rounded-2xl rounded-bl-md border border-[var(--hairline)] bg-ink-3 px-3.5 py-2 text-body leading-relaxed text-ink-fg">
          <AssistantParts components={partComponents} />
          <MessagePrimitive.Error>
            <AssistantMessageError />
          </MessagePrimitive.Error>
          <AssistantActionBar inlineOnHover />
        </div>
      )}
      {/* 0804 dogfood 1d — follow-up chips moved out of the thread-level row (above the composer)
          into THIS message, right after the action bar and outside the bubble (left-aligned with
          it via the Root's items-start). Only the LAST assistant message ever renders anything
          here (FollowupSuggestions' own isLast/isRunning/readOnly gates). */}
      <FollowupSuggestions className="mt-2" />
    </MessagePrimitive.Root>
  )
}

export function SystemMessage(): React.JSX.Element {
  // 压缩标记回放后是「一段摘要文本 + metadata.custom.compact」（uiMessage.ts normalizeCompactMarker）。
  // 🔴 selector 只取引用稳定的对象本身，不在里面加工（React #185 前科，见上方 content 的注释）。
  const compact = useAuiState(
    (s) => (s.message.metadata.custom as { compact?: CompactCardData }).compact
  )
  return (
    <MessagePrimitive.Root className="mb-3 flex w-full items-center justify-center px-3">
      <div className="w-full max-w-[92%] text-micro font-mono uppercase tracking-wider text-ink-fg-3">
        {compact ? <CompactCard data={compact} /> : <MessagePrimitive.Parts />}
      </div>
    </MessagePrimitive.Root>
  )
}

/** Rendered by assistant-ui when a user message is being edited (ActionBar Edit).
 *  Re-stream is wired through the adapter `onEdit` (legacy editMessage). */
export function EditComposer(): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <ComposerPrimitive.Root className="mb-4 flex w-full flex-col gap-2 self-end rounded-2xl border border-[var(--hairline)] bg-ink-2 px-3 py-2.5">
      <ComposerPrimitive.Input
        className="scrollbar-thin max-h-40 w-full resize-none bg-transparent text-body leading-snug text-ink-fg outline-none"
        rows={3}
        autoFocus
      />
      <div className="flex items-center justify-end gap-2">
        <ComposerPrimitive.Cancel
          className={cn(
            'h-7 rounded px-3 text-aux',
            'border border-ink-border-soft bg-ink-2 text-ink-fg',
            'transition-colors duration-fast hover:bg-ink-3'
          )}
        >
          {t('chat.message.cancel')}
          <Kbd keys="Esc" className="ml-1.5 text-ink-fg-3" />
        </ComposerPrimitive.Cancel>
        <ComposerPrimitive.Send
          className={cn(
            'h-7 rounded px-3 text-aux font-medium',
            'bg-[rgb(var(--c-accent))] text-[rgb(var(--c-accent-fg))]',
            'transition-opacity duration-fast hover:opacity-90 disabled:opacity-40'
          )}
        >
          {t('chat.message.save')}
          <Kbd
            shortcut="sendChat"
            className="ml-1.5 border-transparent bg-black/20 text-[rgb(var(--c-accent-fg))]"
          />
        </ComposerPrimitive.Send>
      </div>
    </ComposerPrimitive.Root>
  )
}
