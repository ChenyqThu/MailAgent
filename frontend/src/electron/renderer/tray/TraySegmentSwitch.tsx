// 托盘弹窗顶部的两段切换：「需要我」和「动态」。方向键在两段之间移动并选中，Tab 只停在当前段。
// 没有动画：选中态只换底色，减少动效时也一样。

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@shared/lib/cn'

export type TraySegment = 'needs-me' | 'feed'

const SEGMENTS: readonly TraySegment[] = ['needs-me', 'feed']

export function TraySegmentSwitch({
  value,
  onChange
}: {
  value: TraySegment
  onChange: (next: TraySegment) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const tabRefs = React.useRef<Record<TraySegment, HTMLButtonElement | null>>({
    'needs-me': null,
    feed: null
  })

  const move = (event: React.KeyboardEvent, from: TraySegment): void => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    const homeEnd = event.key === 'Home' ? 0 : event.key === 'End' ? SEGMENTS.length - 1 : null
    if (step === 0 && homeEnd === null) return
    event.preventDefault()
    const index = SEGMENTS.indexOf(from)
    const next = SEGMENTS[homeEnd ?? (index + step + SEGMENTS.length) % SEGMENTS.length] ?? from
    onChange(next)
    tabRefs.current[next]?.focus()
  }

  return (
    <div role="tablist" aria-label={t('tray.segment.label')} className="seg mx-3 mt-3 shrink-0">
      {SEGMENTS.map((segment) => {
        const selected = value === segment
        return (
          <button
            key={segment}
            ref={(el): void => {
              tabRefs.current[segment] = el
            }}
            type="button"
            role="tab"
            id={`tray-segment-${segment}`}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={(): void => onChange(segment)}
            onKeyDown={(event): void => move(event, segment)}
            className={cn(
              'h-7 flex-1 justify-center outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
              selected && 'on'
            )}
          >
            {segment === 'needs-me' ? t('tray.segment.needsMe') : t('tray.segment.feed')}
          </button>
        )
      })}
    </div>
  )
}
