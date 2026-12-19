// 第 4 行：按段显现。真实的 Reveal，内容是晨间简报的几段（标题、三件事、会议准备）。
// 正常：逐段上移淡入，每段 320 ms、间隔 60 ms；点击、滚动、按键立即全部显示。
// 减少动效：一次显示，内容和顺序不变。触发就是「重播」。

import { MORNING_BRIEFING } from '../../../fixtures'
import { Reveal, RevealSegment } from '../../rhythm/exports'
import { type Bus, useBusCount } from '../bus'

export function RevealDemo({ bus }: { bus: Bus }): React.JSX.Element {
  const playKey = useBusCount(bus)
  const b = MORNING_BRIEFING
  return (
    <Reveal playKey={playKey} className="space-y-2">
      <RevealSegment as="p" className="text-aux font-semibold text-ink-fg">
        {b.headline}
      </RevealSegment>
      {b.top.map((t, i) => (
        <RevealSegment key={t.id} className="text-meta">
          <span className="text-ink-fg">
            {i + 1}. {t.title}
          </span>
          <span className="text-ink-fg-3"> · {t.nextStep}</span>
        </RevealSegment>
      ))}
      <RevealSegment as="p" className="pt-1 text-micro text-ink-fg-3">
        今天的会议
      </RevealSegment>
      {b.meetings.map((mt) => (
        <RevealSegment key={mt.id} className="text-meta text-ink-fg-2">
          <span className="tabular-nums text-ink-fg-3">{mt.time}</span> {mt.title}
        </RevealSegment>
      ))}
    </Reveal>
  )
}
