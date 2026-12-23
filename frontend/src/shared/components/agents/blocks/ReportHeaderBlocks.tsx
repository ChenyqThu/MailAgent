// Extracted from BlockRenderer.tsx — header, overview, KPI stat row, and section heading blocks.

import type React from 'react'
import { cn } from '@shared/lib/cn'
import type {
  ReportHeaderBlock,
  ReportOverviewBlock,
  ReportSectionBlock,
  ReportStatRowBlock,
  ReportTone
} from '@shared/api/types'
import { type RenderCtx, mdLite, renderSummary, toneAlpha, toneColor } from '../lib'
import { ReportIcon } from '../primitives'
import { BLOCK_TITLE } from './reportRow'

const SECTION_ICON: Record<string, string> = { alert: 'alert', check: 'checkcircle', info: 'info' }
const SECTION_TONE: Record<string, ReportTone> = {
  attention: 'critical',
  alert: 'critical',
  handled: 'success',
  check: 'success',
  fyi: 'neutral',
  info: 'neutral'
}

// ─── header ────────────────────────────────────────────────────────────────
export function HeaderBlock({ block }: { block: ReportHeaderBlock }): React.ReactElement {
  const line = [block.date_label, block.subtitle].filter(Boolean).join(' · ')
  return (
    <div>
      <h1 className="break-words text-subj font-semibold text-ink-fg">{block.title}</h1>
      {line && <p className="text-aux text-ink-fg-2">{line}</p>}
    </div>
  )
}

// ─── overview ────────────────────────────────────────────────────────────────
export function OverviewBlock({ block }: { block: ReportOverviewBlock }): React.ReactElement {
  const muted = (block.text || '').trim().startsWith('_')
  return (
    <p
      className={cn(
        'text-pretty break-words text-lead leading-[26px]',
        muted ? 'text-ink-fg-2' : 'text-ink-fg'
      )}
    >
      {mdLite(block.text)}
    </p>
  )
}

/** 只有紧急和需要处理的数字上色，是 0 时不上。 */
function statColor(tone: ReportTone, value: number): string {
  if (value === 0) return 'text-ink-fg'
  if (tone === 'critical') return 'text-crit'
  return tone === 'warn' ? 'text-warn' : 'text-ink-fg'
}

// ─── stat_row ──────────────────────────────────────────────────────────────
export function StatRowBlock({
  block,
  ctx
}: {
  block: ReportStatRowBlock
  ctx: RenderCtx
}): React.ReactElement {
  if (ctx.layout === 'console') {
    return (
      <div className="flex flex-wrap gap-x-9 gap-y-3">
        {block.stats.map((s) => (
          <div key={s.key}>
            <div className={cn('text-subj font-semibold tabular-nums', statColor(s.tone, s.value))}>
              {s.value}
            </div>
            <div className="text-aux text-ink-fg-2">{s.label}</div>
          </div>
        ))}
      </div>
    )
  }
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: `repeat(${block.stats.length}, minmax(0,1fr))`,
        gap: 10
      }}
    >
      {block.stats.map((s) => {
        const accent = s.tone === 'critical' || s.tone === 'warn'
        return (
          <div
            key={s.key}
            style={{
              padding: ctx.dense ? '12px 12px' : '15px 14px',
              borderRadius: 10,
              background: accent ? toneAlpha(s.tone, 0.07) : 'rgb(var(--ink-2))',
              border: `1px solid ${accent ? toneAlpha(s.tone, 0.28) : 'rgb(var(--ink-border))'}`
            }}
          >
            <div
              style={{
                fontFamily: 'ui-monospace, monospace',
                fontSize: 10.5,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                color: 'rgb(var(--ink-fg-2))',
                marginBottom: 7
              }}
            >
              {s.label}
            </div>
            <div
              style={{
                fontSize: 27,
                fontWeight: 600,
                fontVariantNumeric: 'tabular-nums',
                lineHeight: 1,
                color: accent ? toneColor(s.tone) : 'rgb(var(--ink-fg))'
              }}
            >
              {s.value}
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ─── section header ──────────────────────────────────────────────────────────
export function SectionHeader({
  block,
  ctx
}: {
  block: ReportSectionBlock
  ctx: RenderCtx
}): React.ReactElement {
  const tone = SECTION_TONE[block.id] || SECTION_TONE[block.icon ?? ''] || 'neutral'
  const icon = SECTION_ICON[block.icon ?? ''] || block.icon || 'folder'
  if (ctx.layout === 'console') {
    return (
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 className={BLOCK_TITLE}>{block.title}</h2>
        {block.intro && <span className="text-aux text-ink-fg-2">· {block.intro}</span>}
      </div>
    )
  }
  return (
    <div style={{ marginBottom: 4 }}>
      <div className="flex items-center" style={{ gap: 10 }}>
        <span
          style={{
            width: 26,
            height: 26,
            borderRadius: 7,
            display: 'grid',
            placeItems: 'center',
            flexShrink: 0,
            background: toneAlpha(tone, 0.12),
            color: toneColor(tone)
          }}
        >
          <ReportIcon name={icon} size={15} />
        </span>
        <h2
          style={{
            fontSize: 17,
            fontWeight: 600,
            color: 'rgb(var(--ink-fg))',
            letterSpacing: '-0.01em'
          }}
        >
          {block.title}
        </h2>
      </div>
      {block.intro && (
        <p style={{ fontSize: 13.5, color: 'rgb(var(--ink-fg-2))', marginTop: 6, marginLeft: 36 }}>
          {block.intro}
        </p>
      )}
    </div>
  )
}

// ─── section summary — 整体汇总 + 跳转链接 ─────────────────────────────────
export function SectionSummary({
  text,
  ctx
}: {
  text: string
  ctx: RenderCtx
}): React.ReactElement {
  return (
    <p
      className={cn(
        'text-pretty break-words text-body leading-6 text-ink-fg-1',
        ctx.layout === 'document' && 'ml-9'
      )}
    >
      {renderSummary(text, ctx.onJump)}
    </p>
  )
}
