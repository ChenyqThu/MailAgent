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
    <div
      role="tablist"
      aria-label={t('tray.segment.label')}
      className="mx-3 mt-3 grid shrink-0 grid-cols-2 gap-0.5 rounded-lg bg-ink-2/80 p-0.5"
    >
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
              'flex items-center justify-center rounded-md px-2 py-1 text-aux outline-none transition-colors focus-visible:ring-2 focus-visible:ring-coral/70',
              selected
                ? 'bg-ink-4 font-medium text-ink-fg shadow-sm'
                : 'text-ink-fg-2 hover:text-ink-fg'
            )}
          >
            {segment === 'needs-me' ? t('tray.segment.needsMe') : t('tray.segment.feed')}
          </button>
        )
      })}
    </div>
  )
}
