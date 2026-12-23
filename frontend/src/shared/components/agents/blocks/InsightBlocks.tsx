// Extracted from BlockRenderer.tsx — key points, callout, KOS context, action suggestion, and markdown blocks.

import type React from 'react'
import { useTranslation } from 'react-i18next'
import { Streamdown } from 'streamdown'
import 'streamdown/styles.css'

import type {
  ReportActionSuggestionBlock,
  ReportCalloutBlock,
  ReportKeyPointsBlock,
  ReportKosContextBlock,
  ReportMarkdownBlock,
  ReportTone
} from '@shared/api/types'
import { CircleAlert, DatabaseIcon, Info, TriangleAlert } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Surface } from '@shared/components/ui/Surface'
import { cn } from '@shared/lib/cn'
import { prefillChatPrompt } from '@shared/state/ai-chat-panel'
import { mdLite } from '../lib'
import { BLOCK_TITLE, REPORT_ROW } from './reportRow'

// ─── key_points ──────────────────────────────────────────────────────────────
export function KeyPointsBlock({ block }: { block: ReportKeyPointsBlock }): React.ReactElement {
  return (
    <div className="flex flex-col gap-2">
      {block.title && <h3 className={BLOCK_TITLE}>{block.title}</h3>}
      <ol className="flex flex-col gap-1.5">
        {block.items.map((it, i) => (
          <li key={i} className="flex gap-2.5 text-body leading-6 text-ink-fg-1">
            <span className="w-4 shrink-0 tabular-nums text-ink-fg-2">{i + 1}</span>
            <span className="min-w-0 text-pretty break-words">{mdLite(it)}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

// ─── callout ──────────────────────────────────────────────────────────────────
const CALLOUT_ICON: Partial<Record<ReportTone, React.ReactElement>> = {
  critical: <CircleAlert size={15} aria-hidden className="text-crit" />,
  warn: <TriangleAlert size={15} aria-hidden className="text-warn" />
}

export function CalloutBlock({ block }: { block: ReportCalloutBlock }): React.ReactElement {
  return (
    <Surface className="flex gap-2.5">
      <span className="mt-[4.5px] shrink-0">
        {CALLOUT_ICON[block.tone] ?? <Info size={15} aria-hidden className="text-ink-fg-2" />}
      </span>
      <div className="min-w-0">
        {block.title && (
          <div className="break-words text-body font-semibold leading-6 text-ink-fg">
            {block.title}
          </div>
        )}
        <div className="text-pretty break-words text-body leading-6 text-ink-fg-1">
          {mdLite(block.body)}
        </div>
      </div>
    </Surface>
  )
}

// ─── kos_context ──────────────────────────────────────────────────────────────
export function KosContextBlock({ block }: { block: ReportKosContextBlock }): React.ReactElement {
  return (
    <Surface className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <span className="flex shrink-0 text-ink-fg-2">
          <DatabaseIcon size={14} />
        </span>
        <span className="min-w-0 flex-1 truncate text-body font-semibold text-ink-fg">
          {block.title}
        </span>
        <span className="shrink-0 text-aux text-ink-fg-2">{block.source}</span>
      </div>
      <p className="text-pretty break-words text-body leading-6 text-ink-fg-1">{block.snippet}</p>
    </Surface>
  )
}

// ─── action_suggestion：报告不能直接执行，交给用户或通用 Agent ─────────────────
export function ActionSuggestionBlock({
  block,
  onSource
}: {
  block: ReportActionSuggestionBlock
  /** 建议指向的邮件在这份报告里时，打开它的溯源。 */
  onSource?: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div className={cn(REPORT_ROW, 'flex-wrap items-center gap-y-1.5 hover:bg-transparent')}>
      <div className="min-w-[12rem] flex-1">
        <div className="break-words text-body text-ink-fg">{block.title}</div>
        {block.detail && <div className="break-words text-aux text-ink-fg-1">{block.detail}</div>}
        <div className="text-aux text-ink-fg-2">{t('agents.block.manualAction')}</div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() =>
            prefillChatPrompt(
              t('agents.block.handOffPrompt', {
                suggestion: block.detail ? `${block.title}\n${block.detail}` : block.title
              })
            )
          }
        >
          {t('agents.block.handOff')}
        </Button>
        {onSource && (
          <Button type="button" variant="ghost" size="sm" onClick={onSource}>
            {t('agents.block.source')}
          </Button>
        )}
      </div>
    </div>
  )
}

// ─── general-purpose artifact blocks ───────────────────────────────────────
export function MarkdownBlock({ block }: { block: ReportMarkdownBlock }): React.ReactElement {
  return (
    <article className="break-words text-body leading-6 text-ink-fg-1 [&_h1]:text-subj [&_h2]:text-lead [&_h3]:text-body [&_h4]:text-body">
      {block.title && <h3 className={cn(BLOCK_TITLE, 'mb-2')}>{block.title}</h3>}
      <Streamdown mode="static" parseIncompleteMarkdown>
        {block.text}
      </Streamdown>
    </article>
  )
}
