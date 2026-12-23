// 视觉复刻 mockup-calendar.html §.evt (2026-05-23) —
// 周/日 timeline 的事件块. 用 .evt + data-resp / data-status 利用 CSS
// 自动呈现 5 种 response 状态 + cancelled / past / selected.
//
// API change vs 旧版: 新增 col/totalCols (并发分列) 替代 leftPx/widthPct,
// 调用方传 col 索引 + 同时段总列数, 这里算 left/width %, 避免老代码 leftPx*6
// 的硬 px bug.

import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import type { CalendarEventOccurrence } from '@shared/api/types'
import { Video } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { ConflictMark } from './ConflictMark'
import { RespMark } from './RespMark'
import { respStateOf, respStateText } from './lib/respState'
import { shortTime, timeRangeText } from './lib/format'
import { extractMeetingLink, openMeetingLink } from './lib/meeting-link'
import { useEventDrag } from './hooks/useEventDrag'
import type { DragMode } from './lib/timeGrid'
import type { CalendarTimeOverride } from '@shared/state/calendar-time-override'

/** 拖拽预览：落点的起止时刻；换了天时前面带上新日期 (M/D 和星期)。 */
function previewText(
  range: { startMs: number; endMs: number; dayOffset: number },
  t: TFunction
): string {
  return timeRangeText(
    new Date(range.startMs).toISOString(),
    new Date(range.endMs).toISOString(),
    range.dayOffset !== 0,
    t
  )
}

export interface EventRescheduleInput {
  startIso: string
  endIso: string
  mode: DragMode
}

interface EventBlockProps {
  event: CalendarEventOccurrence
  /** P5 三源语言 — 源色 (data-src): 'mail' 邮箱蓝 / 'hot' 重要邮箱日程.
   *  timeline 事件块只承载 mail 源 (matter/agent 走 .evt-mark 时刻标记). */
  src?: 'mail' | 'hot'
  /** 块顶部 px 偏移 (相对 timeline 起点). */
  topPx: number
  /** 块高度 px (raw, 内部 min 24, 减 2 留 hour-cell 边). */
  heightPx: number
  /** 并发列索引 (0-based). 默认 0. */
  col?: number
  /** 同时段并发总列数 (≥1). 默认 1. */
  totalCols?: number
  selected?: boolean
  /** P5 — 与几场日程时间冲突 (0 = 不冲突, 不出标识)。判据单源 lib/conflict.ts. */
  conflictCount?: number
  onClick?: () => void
  /** Lane C (#5) — 拖拽改期/改时长的提交口. 不传 = 不可拖 (非组织者 / 无写能力). */
  onReschedule?: (next: EventRescheduleInput) => void
  /** 乐观 override 生效期内的显示时间 (服务端还没回填时屏幕上的真相). */
  timeOverride?: CalendarTimeOverride | null
}

// F32 — shortTime 抽到 ./lib/format

function hasMeetingLink(occ: CalendarEventOccurrence): boolean {
  if (occ.url && occ.url.length > 0) return true
  if (occ.location && occ.location.toLowerCase().includes('teams.microsoft.com')) return true
  return false
}

export function EventBlock({
  event,
  src = 'mail',
  topPx,
  heightPx,
  col = 0,
  totalCols = 1,
  selected = false,
  conflictCount = 0,
  onClick,
  onReschedule,
  timeOverride = null
}: EventBlockProps): React.ReactElement {
  const { t } = useTranslation()
  const untitled = t('calendar.shared.untitled', '未命名日程')
  // 乐观 override 期内, 显示与拖拽基准都以 override 为准 —— 屏幕上看到的时间
  // 就是再拖一次的起点, 也是提交出去的绝对时间.
  const startIso = timeOverride?.startIso ?? event.occurrence_start_iso
  const endIso = timeOverride?.endIso ?? event.occurrence_end_iso
  const drag = useEventDrag({
    startMs: Date.parse(startIso),
    endMs: Date.parse(endIso),
    topPx,
    enabled: !!onReschedule,
    onCommit: ({ startMs, endMs, mode }) =>
      onReschedule?.({
        startIso: new Date(startMs).toISOString(),
        endIso: new Date(endMs).toISOString(),
        mode
      })
  })
  const h = Math.max(heightPx + drag.heightDeltaPx - 2, 22)
  const widthPct = 100 / Math.max(totalCols, 1)
  const leftPct = col * widthPct
  const short = h <= 30
  const isPast = new Date(endIso) < new Date()
  const meeting = hasMeetingLink(event)
  // 阶段2·2.5 — hover 浮出 Join 小钮 (occurrence 无 description, 凭 url/location).
  const joinLink = extractMeetingLink({ url: event.url, location: event.location })
  const startTxt = shortTime(startIso)
  const endTxt = shortTime(endIso)
  const resp = respStateOf(event)
  const facts = [
    event.summary || untitled,
    `${startTxt} – ${endTxt}`,
    event.location,
    conflictCount > 0 &&
      t('calendar.invite.conflictCount', '与 {n} 场日程重叠', { n: conflictCount }),
    resp && respStateText(resp, t)
  ].filter(Boolean)
  // 能拖的日程（自己是组织者）在悬停提示末行写出键盘改期，否则只有「?」帮助里看得到。
  const rescheduleHint =
    onReschedule &&
    t('calendar.block.rescheduleHint', '拖动或按 {time} / {day} 改时间', {
      time: shortcutDisplay('calNudgeTime') ?? '',
      day: shortcutDisplay('calNudgeDay') ?? ''
    })

  return (
    // 2.5 — 根从 <button> 改 <div role="button"> (EmailRow 同款): Join 需要
    // 内嵌真 <button>, 嵌套 button 非法. Enter/Space 激活语义手动补齐.
    <HoverTip
      asChild
      multiline
      hideOnPointerDown
      text={[...facts, rescheduleHint].filter(Boolean).join('\n')}
    >
    <div
      role="button"
      tabIndex={0}
      className={cn('evt', selected && 'is-selected', isPast && 'is-past')}
      data-src={src}
      data-resp={(event.response_status || '').toUpperCase()}
      data-status={(event.status || '').toUpperCase()}
      style={{
        top: `${topPx + drag.offsetPx}px`,
        height: `${h}px`,
        left: `calc(${leftPct}% + 2px)`,
        width: `calc(${widthPct}% - 4px)`,
        // 拖拽中浮到并发邻块之上, 光标跟手 (静息态不改, 免得整片块看着都能拖).
        ...(drag.isDragging ? { zIndex: 6, cursor: 'grabbing' } : null),
        ...(drag.offsetXPx !== 0 ? { transform: `translateX(${drag.offsetXPx}px)` } : null)
      }}
      onPointerDown={(e) => drag.startDrag(e, 'move')}
      onClick={() => {
        // 真拖拽之后浏览器仍会补一发 click — 吞掉, 否则松手就把抽屉开了.
        if (drag.consumeClickSuppression()) return
        onClick?.()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onClick?.()
        }
      }}
      aria-label={facts.join(' · ')}
    >
      <div className="e-time">
        <span>
          {drag.previewRange ? previewText(drag.previewRange, t) : startTxt}
        </span>
        {conflictCount > 0 && <ConflictMark count={conflictCount} />}
        {resp && <RespMark state={resp} />}
        {meeting && <Video className="teams-i" size={12} strokeWidth={2} aria-hidden />}
      </div>
      <div
        className={cn('e-title', !event.summary && 'empty-field')}
        style={short ? { fontSize: '11px' } : undefined}
      >
        {event.summary || untitled}
      </div>
      {!short && h > 52 && event.location && <div className="e-loc">{event.location}</div>}
      {joinLink && (
        // 不再单独挂悬停说明：它在日程块里，块的说明已经在显示，两条会叠在一起。
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="evt-join"
          // 想点 Join 时手抖几 px 不该把会议改期掉 — 这颗钮不参与拖拽起手.
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            openMeetingLink(joinLink)
          }}
          aria-label={t('calendar.join.button', '加入会议')}
        >
          <Video strokeWidth={2} className="!size-3" aria-hidden />
          {t('calendar.join.short', '入会')}
        </Button>
      )}
      {onReschedule && (
        // 底缘改时长手柄. 纯交互热区 (无描边无底色), 靠 ns-resize 光标提示;
        // 尺寸小于 15min 一格 (12px) 免得盖住块内文本.
        <div
          className="evt-resize"
          aria-hidden
          onPointerDown={(e) => {
            e.stopPropagation()
            drag.startDrag(e, 'resize')
          }}
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            height: '6px',
            cursor: 'ns-resize'
          }}
        />
      )}
    </div>
    </HoverTip>
  )
}
