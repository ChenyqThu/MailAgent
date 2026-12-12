// MailAgent agent-view message renderers — demo-fidelity layout (chat-panel demo parity).
//
// Demo paradigm, distinct from the email panel's bubble pair (assistant/components/message.tsx):
//   - Assistant: bubble-LESS, full-width prose centered in a 44rem column (reads better for long
//     agent replies + tool cards) with a hover Copy/Reload action bar in a height-reserved footer
//     (-mb / min-h prevents the layout jumping when the bar fades in). Parts reuse
//     getAssistantPartComponents() (text → Streamdown, reasoning → collapsible, tools → ToolTraceCard
//     + A2UI by_name) PLUS a working indicator on the Empty slot — a shimmer line while a streamed
//     reply has no content yet (the "thinking" moment before the first token).
//   - User: right-aligned subtle bubble (bg-ink-3), demo-neutral (not the accent fill).
// EditComposer / SystemMessage reuse the shared renderers (no demo-specific layout needed in Phase 7).
// Independent from the right pane: the runtime is provider-based (no singleton), so these render
// safely inside the same AssistantRuntimeProvider that AgentConversation mounts.

import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { ComposerPrimitive, MessagePrimitive, useAuiState } from '@assistant-ui/react'

import { MessageTiming } from '@shared/assistant/components/MessageTiming'
import { TurnPresence, TurnPresenceEmpty } from '@shared/assistant/components/TurnPresence'
import {
  AssistantMessageError,
  UserMessageAttachments,
  UserMessageBody,
  UserMessageLibraryChips
} from '@shared/assistant/components/message'
import { getAssistantPartComponents } from '@shared/assistant/tools/registerToolUIs'
import { AssistantParts } from '@shared/assistant/components/AssistantParts'
import { AssistantActionBar, UserActionBar } from '@shared/assistant/components/action-bar'
import { FollowupSuggestions } from '@shared/assistant/components/FollowupSuggestions'
import { useChatComposerControls } from '@shared/assistant/components/composerControlsContext'
import { useOfferBranchUndo } from '@shared/assistant/components/branchUndo'

// SystemMessage reuses the shared renderer; EditComposer is demo-fidelity in-place (defined below).
export { SystemMessage } from '@shared/assistant/components/message'

export function AgentUserMessage(): React.JSX.Element {
  // dogfood 07-27 (Lane D) — 本渲染器**整个缺了附件那一行**：只画 MessagePrimitive.Parts，而
  // AISDKMessageConverter 把 user 的 file part 从 content 里剔除、只留在 message.attachments 里
  // （convertMessage.ts:200）→ 发出去的图在通用对话（Cmd+O / 本渲染器）里连个文件名都不剩，直接
  // 人间蒸发。owner 复现的正是这条（真机 session 113 = general，「图片内容识别请求」）。邮件面板
  // 那份至少还有一枚回形针药丸，所以两处症状不同、但根子都在这一行的有无。附件行与 UserActionBar
  // 的 absolute 定位互不干扰：它是 .relative 气泡盒的**兄弟**，挂在 items-end 的 flex-col 根下。
  const hasAttachments = useAuiState((s) => (s.message.attachments?.length ?? 0) > 0)
  // 纯图发送没有 text part → content 为空，再画气泡就是一枚空药丸（与邮件面板同规）。
  const hasBubbleContent = useAuiState((s) => s.message.content.length > 0)
  return (
    // 0804 dogfood WP5 — turnAnchor="top"（AgentThread.tsx）把这条 Root 的 offsetTop 当滚动目标，
    // 短消息下算出的 scrollTop 精确等于 offsetTop（0px 贴边）。上游走命令式 viewport.scrollTo(...)
    // 而非 scrollIntoView，所以 scroll-margin-top 不参与；给 Root 加 margin-top 也无效——offsetTop
    // 本身含外边距，目标值会等量变大，净效果为零。padding 是唯一能在不改变 offsetTop 的前提下增加
    // 可视顶部留白的手段：pt-2.5 撑出视觉间隙，-mt-2.5 把撑高抵消掉，让消息流里的纵向间距逐像素不变。
    // 🔴 这两个 class 必须成对存在——删掉任意一个都会打破"留白但不改变行间距"的平衡，别当作冗余清理掉。
    <MessagePrimitive.Root className="group mx-auto flex w-full max-w-[var(--thread-max-width)] flex-col items-end pt-2.5 -mt-2.5">
      <div className="relative max-w-[80%]">
        {hasBubbleContent && (
          // 长 URL / 无空格长串必须能在词内断行, 否则撑破 max-w-[80%] 溢出聊天框(dogfood 08-14
          // owner 报: 粘一条 reddit 链接直接横向出界)。用 overflow-wrap:anywhere 而非 break-words:
          // 后者(break-word)不参与 min-content 计算, 在被 flex/max-w 约束的盒子里对单个超长 token
          // 仍会溢出; anywhere 会, 这正是这里需要的。break-all 不可用——它对中英文正文一律逐字断。
          <div className="chat-user-enter rounded-2xl rounded-br-md border border-[var(--hairline)] bg-ink-3 px-3.5 py-2 text-body leading-relaxed text-ink-fg [overflow-wrap:anywhere]">
            {/* dogfood 0903 —— 正文走共用的 UserMessageBody 而不是裸 Parts：run 期间入队的追问
                是一条 `<queued_followups>` 信封消息，裸 Parts 会把那段 XML 原样打在气泡里
                （owner 在事项跟进里撞到的就是这个）。 */}
            <UserMessageBody />
          </div>
        )}
        {/* edit 按钮悬浮在气泡左侧外(demo idiom：absolute -translate-x-full)，hover 才出现(dogfood-2)。 */}
        <div className="absolute left-0 top-1/2 -translate-x-full -translate-y-1/2 pr-2">
          <UserActionBar />
        </div>
      </div>
      {hasAttachments && <UserMessageAttachments />}
      <UserMessageLibraryChips />
    </MessagePrimitive.Root>
  )
}

export function AgentAssistantMessage(): React.JSX.Element {
  // part components (generic ToolTraceCard fallback; A2UI by_name rich cards always on since S3;
  // consecutive tool calls folded by ToolGroupCard via getAssistantPartComponents). living-bot-
  // avatar WP5 — the turn status surface moved OUT of the Empty slot into TurnPresence above the
  // content (the avatar must persist through writing/tool phases; Empty unmounts on the first
  // part). Empty is explicit null so the no-content phase draws nothing. Memoized once per mount
  // so the reference stays stable.
  const partComponents = useMemo(
    () => ({ ...getAssistantPartComponents(), Empty: TurnPresenceEmpty }),
    []
  )
  return (
    <MessagePrimitive.Root className="group relative mx-auto w-full max-w-[var(--thread-max-width)]">
      {/* WP5 — in-flow presence row, latest assistant message only (TurnPresence's own
          isLast/readOnly gates). No config on purpose: every LIVE session on this surface is an
          interactive one with no bound agent — agent-bound sessions (origin='agent') render only
          through AgentRecordConversation, whose read-only thread makes TurnPresence return null,
          so an agent-avatar config would have nothing to show on. Official assistant look it is;
          no new data channel for a structurally unreachable case. */}
      <TurnPresence className="mb-1.5 px-1" />
      <div className="min-w-0 px-1 text-body leading-relaxed text-ink-fg">
        <AssistantParts components={partComponents} />
        <MessagePrimitive.Error>
          <AssistantMessageError />
        </MessagePrimitive.Error>
      </div>
      {/* dogfood round-7 — footer：copy/reload + 「答复时间」badge 现在同在 ONE ActionBarPrimitive.Root 内
          （MessageTiming 作为 trailing 传入）→ 与按钮共享 items-center 对齐（不再偏上几 px）+ 共享 opacity
          gating（最新常显、非最新 hover 才显，hover 行为一致）。-mb-7 现移到这层外壳 —— 当
          FollowupSuggestions 为 null（绝大多数消息：非最新 / 无 followups）时壳高度＝action row 的
          min-h-7，-mb-7 照旧把这份高度从列表间距里抵消掉（逐字节维持 round-7 前的行为）；仅当最新一条
          助手消息带 followups 时壳会长出 chips 的高度，-mb-7 只吃掉其中 7 个单位，多出的部分才在
          gap-y-5 列表里占实际空间——即 0804 dogfood 1d 要的“chips 跟在 action bar 之后”新增高度。 */}
      <div className="-mb-7">
        <div className="ml-1 flex min-h-7 items-center pr-1">
          <AssistantActionBar inlineOnHover trailing={<MessageTiming />} />
        </div>
        <FollowupSuggestions className="ml-1 mt-1.5" />
      </div>
    </MessagePrimitive.Root>
  )
}

/** dogfood-3 — demo-fidelity 原位编辑（取代 re-export 的 shared EditComposer，后者无 MessagePrimitive.Root
 *  包裹 + self-end 导致编辑框脱离消息原位、跑到顶部）。复刻 demo base.tsx:898：MessagePrimitive.Root
 *  包裹让 assistant-ui 在该 user message 的原位渲染编辑框；内部 ComposerPrimitive ml-auto max-w-[85%]
 *  右对齐成气泡形态（与 AgentUserMessage 对齐）+ footer 取消/更新。re-stream 走 runtime 的 onEdit
 *  适配器（与 shared EditComposer 同一条链路），仅布局换成原位 demo 形态。 */
export function EditComposer(): React.JSX.Element {
  const { t } = useTranslation()
  const sendDisabled = useChatComposerControls()?.sendDisabled === true
  const offerEditUndo = useOfferBranchUndo('edit')
  return (
    <MessagePrimitive.Root className="mx-auto flex w-full max-w-[var(--thread-max-width)] flex-col px-2">
      <ComposerPrimitive.Root
        // 回车走表单提交，点「更新」走按钮：两条都要给撤销。
        onSubmit={(e) => {
          if (sendDisabled) e.preventDefault()
          else offerEditUndo()
        }}
        className="ml-auto flex w-full max-w-[85%] flex-col rounded-2xl border border-[var(--hairline)] bg-ink-2 shadow-[0_4px_16px_-8px_rgba(0,0,0,0.18),0_1px_2px_rgba(0,0,0,0.06)]"
      >
        <ComposerPrimitive.Input
          submitMode={sendDisabled ? 'none' : 'enter'}
          autoFocus
          className="scrollbar-thin max-h-40 min-h-14 w-full resize-none bg-transparent px-4 pb-1 pt-3 text-body leading-relaxed text-ink-fg outline-none"
        />
        <div className="mx-2.5 mb-2.5 flex items-center gap-1.5 self-end">
          <ComposerPrimitive.Cancel className="h-8 rounded-full px-3.5 text-meta font-medium text-ink-fg-1 transition-colors duration-fast hover:bg-ink-3">
            {t('chat.composer.cancel', { defaultValue: 'Cancel' })}
          </ComposerPrimitive.Cancel>
          <ComposerPrimitive.Send
            disabled={sendDisabled}
            onClick={offerEditUndo}
            className="h-8 rounded-full bg-[rgb(var(--c-accent))] px-3.5 text-meta font-medium text-[rgb(var(--c-accent-fg))] transition-opacity duration-fast hover:opacity-90 disabled:opacity-40"
          >
            {t('chat.message.update', { defaultValue: 'Update' })}
          </ComposerPrimitive.Send>
        </div>
      </ComposerPrimitive.Root>
    </MessagePrimitive.Root>
  )
}
