// Extracted from BlockRenderer.tsx — trend bar chart, divider, and graceful unknown block fallback.

import type React from 'react'
import { useTranslation } from 'react-i18next'
import type { ReportBlock, ReportTrendBlock, ReportUnknownBlock } from '@shared/api/types'
import { ChevronDown, ChevronUpIcon } from '@shared/components/icons'
import { Surface } from '@shared/components/ui/Surface'
import { TechnicalDetails } from '../TechnicalDetails'
import { BLOCK_TITLE } from './reportRow'

// ─── trend — 纯 CSS 柱 ──────────────────────────────────────────────────────
export function TrendBlock({ block }: { block: ReportTrendBlock }): React.ReactElement {
  const max = Math.max(...block.points.map((p) => p.value), 1)
  const delta = block.compare?.delta
  const variant = block.variant ?? 'bar'
  const chartWidth = 600
  const chartHeight = 112
  const points = block.points.map((point, index) => ({
    ...point,
    x:
      block.points.length === 1 ? chartWidth / 2 : (index / (block.points.length - 1)) * chartWidth,
    y: chartHeight - (point.value / max) * (chartHeight - 12)
  }))
  const polyline = points.map((point) => `${point.x},${point.y}`).join(' ')
  return (
    <div>
      <div className="mb-3 flex items-baseline gap-2">
        <h3 className={BLOCK_TITLE}>{block.metric}</h3>
        <span className="flex-1" />
        {block.compare && delta !== undefined && (
          <span className="inline-flex items-center gap-1 text-aux tabular-nums text-ink-fg-2">
            {delta >= 0 ? <ChevronUpIcon size={13} /> : <ChevronDown size={13} aria-hidden />}
            {Math.abs(delta)}% {block.compare.label}
          </span>
        )}
      </div>
      {variant !== 'bar' ? (
        <div style={{ position: 'relative', height: 142 }}>
          <svg
            viewBox={`0 0 ${chartWidth} ${chartHeight}`}
            preserveAspectRatio="none"
            role="img"
            aria-label={block.metric}
            style={{ display: 'block', width: '100%', height: 112, overflow: 'visible' }}
          >
            {variant === 'area' && (
              <polygon
                points={`0,${chartHeight} ${polyline} ${chartWidth},${chartHeight}`}
                fill="rgb(var(--ink-fg) / 0.07)"
              />
            )}
            <polyline
              points={polyline}
              fill="none"
              stroke="rgb(var(--ink-fg-2))"
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
            />
            {points.map((point, index) => (
              <circle
                key={index}
                cx={point.x}
                cy={point.y}
                r="4"
                fill="rgb(var(--ink-1))"
                stroke="rgb(var(--ink-fg-2))"
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
          <div className="flex" style={{ justifyContent: 'space-between', gap: 6, marginTop: 7 }}>
            {points.map((point, index) => (
              <span key={index} className="text-center text-aux text-ink-fg-2">
                {point.label}
              </span>
            ))}
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10, height: 120 }}>
          {block.points.map((p, i) => {
            const h = Math.max(4, Math.round((p.value / max) * 100))
            return (
              <div
                key={i}
                style={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 6,
                  height: '100%',
                  justifyContent: 'flex-end'
                }}
              >
                <span className="text-meta tabular-nums text-ink-fg-2">{p.value}</span>
                {/* 百分比高度要按扣掉两行文字后的空间算，否则高一些的柱子都被压成一样高。 */}
                <div className="flex min-h-0 w-full flex-1 items-end justify-center">
                  <div
                    style={{
                      width: '100%',
                      maxWidth: 38,
                      height: `${h}%`,
                      borderRadius: '5px 5px 0 0',
                      background: 'rgb(var(--ink-fg) / 0.3)'
                    }}
                  />
                </div>
                <span className="whitespace-nowrap text-aux text-ink-fg-2">{p.label}</span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function DividerBlock(): React.ReactElement {
  return <div className="h-px bg-[var(--hairline)]" />
}

export function UnknownBlock({ block }: { block: ReportBlock }): React.ReactElement {
  const { t } = useTranslation()
  const b = block as ReportUnknownBlock & { text?: string; title?: string }
  const type = `type: ${b.original_type ?? b.type}`
  return (
    <Surface>
      <div className="text-aux text-ink-fg-2">{t('agents.block.unknown')}</div>
      {b.text && <div className="break-words text-aux text-ink-fg-1">{b.text}</div>}
      {b.title && <div className="break-words text-aux text-ink-fg-1">{b.title}</div>}
      <TechnicalDetails raw={b.detail ? `${type}\n${b.detail}` : type} className="mt-1" />
    </Surface>
  )
}
