// chat-panel P4 Phase 01 — assistant-ui text + reasoning part renderers.
//
// `Text` slot: reuses the legacy TranslatedBody (Streamdown) so markdown — GFM,
// code highlight, streaming caret + per-token fade-in — is the exact same
// pipeline the legacy MessageList uses (goal: "markdown 渲染复用现有 streamdown").
// `Reasoning` slot: collapsible extended-thinking block mirroring the legacy
// ThinkingBlock (expanded + shimmer while streaming, auto-collapses when done,
// click to re-read). Both are typed via their part-props (not the ComponentType
// alias) so eslint react/prop-types reads the prop shape; they stay assignable
// to the MessagePrimitive.Parts `components` slots structurally.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight } from 'lucide-react'
import type { ReasoningMessagePartProps, TextMessagePartProps } from '@assistant-ui/react'

import { useShimmerClaim } from '@shared/agent-activity/claims'
import { cn } from '@shared/lib/cn'
import { CollapsibleRegion } from '@shared/components/ui/collapsible'
import { ShimmerText } from '@shared/components/ShimmerText'
import { TranslatedBody } from '@shared/components/email/TranslatedBody'
import { settledDuration, useToolElapsed } from '@shared/assistant/tools/generic/useToolElapsed'
import { useInsideProcessTimeline } from '@shared/assistant/tools/generic/processTimelineContext'
import { extractReasoningHeading } from '@shared/assistant/runtime/reasoningSummary'
import { assistantMarkdownUrlTransform } from '@shared/assistant/tools/image/imageGenCard.lib'
import { openUrlInBuiltInBrowser } from '@shared/state/open-in-browser'

export function MarkdownText({ text, status }: TextMessagePartProps): React.JSX.Element {
  const insideTimeline = useInsideProcessTimeline()
  const body = (
    <TranslatedBody
      text={text}
      streaming={status?.type === 'running'}
      urlTransform={assistantMarkdownUrlTransform}
      onOpenLinkInBrowser={openUrlInBuiltInBrowser}
    />
  )
  if (insideTimeline) {
    return <div className="py-0.5 text-aux leading-relaxed text-ink-fg-2">{body}</div>
  }
  return body
}

export function ReasoningText({ text, status }: ReasoningMessagePartProps): React.JSX.Element {
  const { t, i18n } = useTranslation()
  const active = status?.type === 'running'
  const liveHeading = active ? extractReasoningHeading(text) : null
  // W3-① 折叠头耗时 —— 复用工具卡那口渲染器时钟（useToolElapsed）的三条契约，其中第一条最要紧：
  // 🔴 历史回放的 reasoning part 第一眼就是 settled，start 从未落过 → 返回 null → 折叠头保持静态
  // 「思考过程」，绝不显示编造的「思考了 0.0 秒」。运行中仍是 shimmer 的「思考中…」。
  const elapsed = useToolElapsed(active)
  // 全页同一时刻最多一处流光（回合头像行优先）：没认领到时标题是同样的字、静态。
  const shimmerOn = useShimmerClaim('reasoning', active)
  const [open, setOpen] = useState(active)
  const [prevActive, setPrevActive] = useState(active)
  // Adjust-on-prop-change (react.dev): active → expand; thinking done → collapse.
  if (prevActive !== active) {
    setPrevActive(active)
    setOpen(active)
  }
  const shown = open || active
  // 平滑折叠（用户反馈：思考/工具折叠张开/收起要动效，取代瞬时 hidden/block）走全仓统一原语
  // CollapsibleRegion —— grid-rows 0fr↔1fr 纯 CSS 高度过渡 + opacity，§8 standard 曲线 + base
  // 时长，reduced-motion 由它自带的 motion-reduce: 立即切。DESIGN §4.1「能 grid-rows 解决不上
  // GSAP」：无需测量高度/首挂载抑制，1fr 让流式思考文本继续自然增高，另白得 inert（折叠态子树
  // 退出 tab 序）。
  return (
    <div className="min-w-0">
      <button
        type="button"
        onClick={() => {
          if (!active) setOpen((o) => !o)
        }}
        className="flex max-w-full items-center gap-1.5 rounded-[var(--r-tag)] py-1 text-left text-ink-fg-2 transition-colors duration-fast hover:text-ink-fg"
        aria-expanded={shown}
      >
        <ChevronRight
          size={13}
          className={cn(
            'shrink-0 text-ink-fg-3 transition-transform duration-fast',
            shown && 'rotate-90'
          )}
        />
        {active ? (
          <>
            {shimmerOn ? (
              <ShimmerText text={t('chat.thinking.streaming')} className="shrink-0 text-aux" />
            ) : (
              <span className="shrink-0 text-aux">{t('chat.thinking.streaming')}</span>
            )}
            {liveHeading && (
              <span className="min-w-0 flex-1 truncate text-aux text-ink-fg-2">
                · {liveHeading}
              </span>
            )}
          </>
        ) : (
          <span className="text-aux tabular-nums">
            {elapsed === null
              ? t('chat.thinking.label')
              : t('chat.thinking.duration', { duration: settledDuration(elapsed, i18n.language) })}
          </span>
        )}
      </button>
      <CollapsibleRegion expanded={shown}>
        <pre className="scrollbar-thin whitespace-pre-wrap break-words pb-1.5 pl-[19px] font-sans text-aux leading-relaxed text-ink-fg-2">
          {text}
          {active && <span className="think-caret" aria-hidden="true" />}
        </pre>
      </CollapsibleRegion>
    </div>
  )
}
