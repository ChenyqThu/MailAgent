// Extracted from BlockRenderer.tsx — timeline, checklist, progress, quote, metric delta, and image blocks.

import type React from 'react'
import type {
  ReportChecklistBlock,
  ReportImageBlock,
  ReportMetricDeltaBlock,
  ReportProgressBlock,
  ReportQuoteBlock,
  ReportTimelineBlock,
  ReportTone
} from '@shared/api/types'
import { Check, ChevronDown, ChevronUpIcon } from '@shared/components/icons'
import { ProgressiveImage } from '@shared/components/media/ProgressiveImage'
import { Surface } from '@shared/components/ui/Surface'
import { cn } from '@shared/lib/cn'
import { ReportIcon } from '../primitives'
import { BLOCK_TITLE } from './reportRow'

/** 只有出错和要留意的上色。 */
const ALERT_TEXT: Partial<Record<ReportTone, string>> = {
  critical: 'text-crit',
  warn: 'text-warn'
}
const ALERT_FILL: Partial<Record<ReportTone, string>> = {
  critical: 'bg-crit',
  warn: 'bg-warn'
}

export function TimelineBlock({ block }: { block: ReportTimelineBlock }): React.ReactElement {
  return (
    <div>
      {block.title && <h3 className={cn(BLOCK_TITLE, 'mb-2')}>{block.title}</h3>}
      <div className="flex flex-col">
        {block.events.map((event, index) => {
          const last = index === block.events.length - 1
          return (
            <div
              key={`${event.time}-${index}`}
              className="grid grid-cols-[76px_18px_minmax(0,1fr)]"
            >
              <time className="break-words text-aux leading-6 tabular-nums text-ink-fg-2">
                {event.time}
              </time>
              <span className="relative flex justify-center">
                {!last && (
                  <span className="absolute -bottom-2.5 top-3.5 w-px bg-[var(--hairline)]" />
                )}
                <span
                  className={cn(
                    'relative mt-2 size-2 rounded-full',
                    ALERT_FILL[event.tone ?? 'neutral'] ?? 'bg-ink-fg-3'
                  )}
                />
              </span>
              <div className={cn('min-w-0 break-words', !last && 'pb-3')}>
                <div className="flex items-center gap-1.5">
                  {event.icon && <ReportIcon name={event.icon} size={14} />}
                  <span className="text-body leading-6 text-ink-fg">{event.title}</span>
                </div>
                {event.detail && <p className="text-aux text-ink-fg-2">{event.detail}</p>}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function ChecklistBlock({ block }: { block: ReportChecklistBlock }): React.ReactElement {
  const done = block.items.filter((item) => item.done).length
  return (
    <div>
      <div className="mb-2 flex items-baseline gap-2">
        {block.title && <h3 className={BLOCK_TITLE}>{block.title}</h3>}
        <span className="text-aux tabular-nums text-ink-fg-2">
          {done}/{block.items.length}
        </span>
      </div>
      <div className="flex flex-col gap-1.5">
        {block.items.map((item, index) => (
          <div key={index} className="flex items-start gap-2.5">
            <span className="mt-1 grid size-4 shrink-0 place-items-center rounded-[var(--r-small)] border border-ink-border text-ink-fg-2">
              {item.done && <Check size={12} aria-hidden />}
            </span>
            <span
              className={cn(
                'min-w-0 break-words text-body leading-6',
                item.done ? 'text-ink-fg-2 line-through' : 'text-ink-fg-1'
              )}
            >
              {item.text}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function ProgressBlock({ block }: { block: ReportProgressBlock }): React.ReactElement {
  const max = block.max ?? 100
  const pct = Math.max(0, Math.min(100, (block.value / max) * 100))
  const tone = block.tone ?? 'neutral'
  return (
    <div>
      <div className="mb-1.5 flex items-baseline gap-2">
        <span className="min-w-0 flex-1 break-words text-body text-ink-fg">{block.label}</span>
        <span className={cn('text-aux tabular-nums', ALERT_TEXT[tone] ?? 'text-ink-fg-2')}>
          {block.value}/{max}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-ink-fg/[0.07]">
        <div
          className={cn('h-full rounded-full', ALERT_FILL[tone] ?? 'bg-ink-fg-2')}
          style={{
            width: `${pct}%`,
            transition: 'width 220ms cubic-bezier(0.23,1,0.32,1)'
          }}
        />
      </div>
      {block.caption && <p className="mt-1.5 text-aux text-ink-fg-2">{block.caption}</p>}
    </div>
  )
}

export function QuoteBlock({ block }: { block: ReportQuoteBlock }): React.ReactElement {
  return (
    <Surface>
      <blockquote className="m-0">
        <p className="break-words text-body leading-6 text-ink-fg-1">{block.text}</p>
        {block.cite && (
          <footer className="mt-1 text-aux text-ink-fg-2">
            — {block.url ? <a href={block.url}>{block.cite}</a> : block.cite}
          </footer>
        )}
      </blockquote>
    </Surface>
  )
}

export function MetricDeltaBlock({ block }: { block: ReportMetricDeltaBlock }): React.ReactElement {
  return (
    <div>
      <div className="text-aux text-ink-fg-2">{block.label}</div>
      <div className="flex flex-wrap items-baseline gap-x-3">
        <span className="text-subj font-semibold tabular-nums text-ink-fg">{block.value}</span>
        <span
          className={cn(
            'flex items-center gap-1 self-center text-aux tabular-nums',
            ALERT_TEXT[block.tone ?? 'neutral'] ?? 'text-ink-fg-2'
          )}
        >
          {block.delta >= 0 ? <ChevronUpIcon size={13} /> : <ChevronDown size={13} aria-hidden />}
          {Math.abs(block.delta)}%{block.deltaLabel && <span>{block.deltaLabel}</span>}
        </span>
      </div>
    </div>
  )
}

export function ImageBlock({ block }: { block: ReportImageBlock }): React.ReactElement {
  return (
    <figure className="m-0">
      {/* Real load delay here: `src` is a report-authored /api, mailagent://, app:// or data:
          reference (src/reports/models.py is_internal_image_src) — non-data-URL forms round-trip
          through a local server/protocol handler, and there's no size/aspect-ratio known ahead of
          time, so a broken or slow image used to render as either nothing (still loading) or the
          browser's native broken-image glyph (failed) forever. */}
      <ProgressiveImage
        src={block.src}
        alt={block.alt ?? ''}
        containerStyle={{ width: '100%', maxWidth: block.width ?? '100%', minHeight: 160 }}
        containerClassName="mx-auto rounded-lg"
        imgStyle={{
          display: 'block',
          width: '100%',
          maxHeight: 560,
          objectFit: 'contain',
          margin: '0 auto'
        }}
        className="rounded-lg"
      />
      {block.caption && (
        <figcaption className="mt-2 text-center text-aux text-ink-fg-2">{block.caption}</figcaption>
      )}
    </figure>
  )
}
