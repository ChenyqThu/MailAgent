// 对话输入框共用的外框：附件 chips 在最上、输入居中、工具条在最下，三层装在同一个圆角框里，
// 框随 chips 行数长高。AgentComposer（AI 对话）和 GroupComposer（团队对话）都用它。

import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Archive, Paperclip, X } from 'lucide-react'
import {
  AttachmentPrimitive,
  ComposerPrimitive,
  useAuiState,
  type Attachment
} from '@assistant-ui/react'

import { cn } from '@shared/lib/cn'
import { ImageLightbox } from '@shared/components/email/EmailBodyFrame'
import { formatAttachmentSize } from '@shared/lib/chat-attachments'

/** 和 `Chip` 同一副样子；图片附件要放缩略图，高度不固定，所以不直接用它。 */
const COMPOSER_CHIP =
  'inline-flex min-w-0 items-center gap-1.5 rounded-[var(--r-tag)] bg-ink-fg/[0.06] px-2 py-0.5 text-aux text-ink-fg-1'

/** One pending-attachment chip. An image chip swaps the paperclip for a thumbnail of the file
 *  itself (objectURL over attachment.file — the adapter's prepared data URL isn't exposed here),
 *  clickable to open the shared lightbox; every other chip is the paperclip pill unchanged.
 *  The objectURL is owned per chip: created when the File lands, revoked on unmount / removal. */
function ComposerAttachmentChip({
  attachment,
  maxWidthClass,
  onPreview
}: {
  attachment: Attachment
  maxWidthClass: string
  onPreview: (src: string) => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const file = attachment.type === 'image' ? attachment.file : undefined
  const thumbUrl = useMemo(() => (file ? URL.createObjectURL(file) : null), [file])
  // 拿到 URL 的那次 memo 之外没有别的持有者 —— chip 卸载/附件被移除/换了 File 时必须 revoke，
  // 否则每粘一张图都在 renderer 里留一份不会被 GC 的 blob。
  useEffect(() => {
    if (thumbUrl === null) return undefined
    return (): void => URL.revokeObjectURL(thumbUrl)
  }, [thumbUrl])
  return (
    <span className={cn(COMPOSER_CHIP, thumbUrl !== null && 'pl-0.5', maxWidthClass)}>
      {thumbUrl !== null ? (
        // 点击图本身放大（role/tabIndex，而不是外面套一层 <button>：chip 里已有 Remove 按钮，
        // 图再包一层会多一个嵌套的可聚焦盒子）。
        <img
          src={thumbUrl}
          alt=""
          role="button"
          tabIndex={0}
          aria-label={t('chat.attachment.preview', { defaultValue: 'Preview image' })}
          onClick={() => onPreview(thumbUrl)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              onPreview(thumbUrl)
            }
          }}
          className="h-9 w-9 shrink-0 cursor-zoom-in rounded-[var(--r-tag)] bg-ink-1 object-cover"
        />
      ) : (
        <Paperclip size={13} strokeWidth={2} className="shrink-0 text-ink-fg-3" />
      )}
      <span className="truncate">{attachment.name}</span>
      {attachment.file && (
        <span className="shrink-0 text-meta tabular-nums text-ink-fg-3">
          {formatAttachmentSize(attachment.file.size)}
        </span>
      )}
      <AttachmentPrimitive.Remove
        aria-label={t('chat.attachment.remove')}
        className="shrink-0 text-ink-fg-2 hover:text-ink-fg"
      >
        <X size={12} strokeWidth={2} />
      </AttachmentPrimitive.Remove>
    </span>
  )
}

/** issue #61 Lane 3 (A2) — attachment chips now render from the assistant-ui COMPOSER state (the
 *  adapter's pending attachments), so paperclip / paste / drop all get the same visible feedback.
 *  Styling is the former controls-driven chip, verbatim; the hand-rolled X becomes
 *  AttachmentPrimitive.Remove → composer.removeAttachment → adapter.remove → panel-state sync.
 *
 *  Internal since 0813: the two composers no longer mount this directly — they mount ComposerFrame,
 *  which owns the row (wrapper + empty gating) as well. The lightbox lives here so a chip thumbnail
 *  zooms on either surface. */
function ComposerAttachmentChips({
  chipMaxWidthClass = 'max-w-[200px]'
}: {
  chipMaxWidthClass?: string
} = {}): React.JSX.Element {
  const [previewSrc, setPreviewSrc] = useState<string | null>(null)
  return (
    <>
      <ComposerPrimitive.Attachments>
        {({ attachment }) => (
          <ComposerAttachmentChip
            attachment={attachment}
            maxWidthClass={chipMaxWidthClass}
            onPreview={setPreviewSrc}
          />
        )}
      </ComposerPrimitive.Attachments>
      {previewSrc !== null && (
        <ImageLightbox src={previewSrc} onClose={() => setPreviewSrc(null)} />
      )}
    </>
  )
}

/** P2-L5（design §1.4）—— 对话附件「发送即入库」的一次性告知。
 *
 *  隐私语义变了（此前附件只活在 renderer 内存里，现在原件会落到资料库并长期留存），这种变化
 *  必须出现在用户看得见的地方，而不是只写在文档里。挂在附件 chips 那一行的**上方**，只在真有
 *  待发附件时出现，点 × 之后永不再来。
 *
 *  localStorage 读写都 try/catch —— storage 被禁时提示每次都出，方向是多提醒不是漏提醒
 *  （抄 `connectors/consoleShared.ts` 的两处一次性提示同款姿态）。 */
const CHAT_ATTACHMENT_LIBRARY_NOTICE_KEY = 'mailagent.chat.attachmentLibraryNotice.v1'

function readLibraryNoticeAck(): boolean {
  try {
    return window.localStorage.getItem(CHAT_ATTACHMENT_LIBRARY_NOTICE_KEY) === '1'
  } catch {
    return false
  }
}

function ChatAttachmentLibraryNotice(): React.JSX.Element | null {
  const { t } = useTranslation()
  const [acked, setAcked] = useState(readLibraryNoticeAck)
  if (acked) return null
  return (
    // w-full：这是 flex-wrap 行里的一员，占满一行才不会和 chips 挤在一起（框跟着长高的
    // 结构因此保持不变，见下面 ComposerFrame 的注释）。
    <div className="flex w-full items-center gap-1.5 text-aux text-ink-fg-3">
      <Archive size={13} strokeWidth={2} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">{t('library.chip.composerNotice')}</span>
      <button
        type="button"
        aria-label={t('common.close')}
        onClick={() => {
          try {
            window.localStorage.setItem(CHAT_ATTACHMENT_LIBRARY_NOTICE_KEY, '1')
          } catch {
            /* storage 不可用 → 下次还会提示，可接受 */
          }
          setAcked(true)
        }}
        className="shrink-0 text-ink-fg-3 hover:text-ink-fg"
      >
        <X size={11} strokeWidth={2.5} />
      </button>
    </div>
  )
}

/** 输入区上面那一行：会话上下文 chip（当前邮件 / 当前事项，宿主传进来）和待发附件 chip，在同一条
 *  flex-wrap 里一起换行；两样都没有时整行不渲染。 */
function ComposerChipRow({
  leadingChips,
  chipMaxWidthClass,
  className
}: {
  /** 宿主给的会话上下文 chips（邮件 / 事项），排在最前。🔴 必须是**直接子节点**而不是再包一层
   *  div：包一层的话它们会自成一个换行上下文，与附件 chips 各自换各自的行；平铺才是 owner 要的
   *  「多个时一起换行、框跟着长高」。空态由宿主保证（没 chip 时传 null，不是传空容器）。 */
  leadingChips?: React.ReactNode
  chipMaxWidthClass?: string
  /** 🔴 唯一的正当用途：把 chips 的左缘对齐到**本场地输入区**的文字内缩。两个输入组件
   *  （textarea vs Lexical contenteditable）的水平 padding 本来就不同，这一个值是它俩剩下的
   *  全部差异 —— 别拿它塞别的样式，否则两面又会漂开。 */
  className?: string
}): React.JSX.Element | null {
  const attachmentCount = useAuiState((s) => s.composer.attachments.length)
  if (leadingChips == null && attachmentCount === 0) return null
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      {attachmentCount > 0 && <ChatAttachmentLibraryNotice />}
      {leadingChips}
      <ComposerAttachmentChips chipMaxWidthClass={chipMaxWidthClass} />
    </div>
  )
}

/** 0813 owner（参照 Notion 输入框）：附件 chips 要在**对话框的边框之内**、位于输入区上方，
 *  而且框的高度随 chips 行数长高。这一层就是那个「框的内胆」，两个 composer 共用：
 *
 *      ┌─ 皮肤（border / bg / 圆角）由调用方给 ─────────┐
 *      │  chips（上下文 → 附件；换行、可多行）          │  ← ComposerChipRow
 *      │  输入区                                       │  ← children
 *      │  工具条                                       │  ← children
 *      └──────────────────────────────────────────────┘
 *
 *  三层是**同一个 flex-col 的兄弟节点**且容器不设任何 `h-*` —— 所以 chips 多一行框就高一行，
 *  而不是在固定高度里挤压输入区；chips 区也**不单独滚动**（不设 max-h / overflow：附件条数的
 *  真实上限来自 gateway 的 8MiB body 与 adapter 的逐份护栏，界面这层再加一个数字只会是猜的）。
 *  输入区自己的 `max-h-32` 是文本溢出的老行为，与本层无关、原样保留。
 *
 *  这一层同时是**文件入口**：AttachmentDropzone 拥有 drag handlers + `data-dragging` 高亮属性
 *  （粘贴：团队对话由 ComposerPrimitive.Input 内置，AI 对话把 onPaste 挂在这个 dropzone 上）。 */
export function ComposerFrame({
  className,
  leadingChips,
  chipMaxWidthClass,
  chipRowClassName,
  children,
  ...dropzone
}: React.ComponentPropsWithoutRef<typeof ComposerPrimitive.AttachmentDropzone> & {
  leadingChips?: React.ReactNode
  chipMaxWidthClass?: string
  chipRowClassName?: string
}): React.JSX.Element {
  return (
    <ComposerPrimitive.AttachmentDropzone
      {...dropzone}
      className={cn(
        'flex w-full flex-col gap-1.5 p-2 transition-colors duration-fast data-[dragging=true]:bg-coral/5',
        className
      )}
    >
      <ComposerChipRow
        leadingChips={leadingChips}
        chipMaxWidthClass={chipMaxWidthClass}
        className={chipRowClassName}
      />
      {children}
    </ComposerPrimitive.AttachmentDropzone>
  )
}
