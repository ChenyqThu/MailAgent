// 日、周视图时间轴上的卡片：有时长的邮箱日程（EventBlock）、只有时刻的条目（MomentBlock）、
// 列不够时合成的「+N」（FoldBlock）。三种共用 .evt 的底色和字号，位置由 lib/dayColumns 排好。
// 回复状态和选中用 data-resp / data-status / .is-selected 交给 calendar.css。

import { useRef } from 'react'
import { useTranslation } from 'react-i18next'

import type { AgendaEntry, CalendarEventOccurrence } from '@shared/api/types'
import { Video } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { ConflictMark } from './ConflictMark'
import { RespMark } from './RespMark'
import { agendaSrc } from './lib/agendaLayout'
import { drawnBox, placeStyle, type CardBox, type CardPlace } from './lib/dayColumns'
import { respStateOf, respStateText } from './lib/respState'
import { clockRangeText, clockTime } from './lib/format'
import { extractMeetingLink, openMeetingLink } from './lib/meeting-link'
import { occurrenceKey } from './lib/occurrence-key'
import { weekdayLong } from './lib/weekdays'
import { useDropLanding, type DropPoint } from './hooks/useDropLanding'
import { MOVING_MIN_WIDTH_PX, useEventDrag } from './hooks/useEventDrag'
import { useRefusedDrag } from './hooks/useRefusedDrag'
import type { DragMode, DragResult } from './lib/timeGrid'
import type { CalendarTimeOverride } from '@shared/state/calendar-time-override'

/** 拖动中写在卡片上的落点。换了天时带上日期和星期；写不下先不写日期，还写不下就换到第二行
 *  (calendar.css .is-moving)。 */
function PreviewTime({ range }: { range: DragResult }): React.ReactElement {
  const { t } = useTranslation()
  const start = new Date(range.startMs)
  return (
    <>
      {range.dayOffset !== 0 && (
        <span className="e-day">
          <span className="e-date">{`${start.getMonth() + 1}/${start.getDate()} `}</span>
          {`${weekdayLong(t, start.getDay())} `}
        </span>
      )}
      <span>{clockRangeText(start, new Date(range.endMs))}</span>
    </>
  )
}

export interface EventRescheduleInput {
  startIso: string
  endIso: string
  mode: DragMode
}

const FULL_WIDTH: CardPlace = { col: 0, span: 1, cols: 1 }

/** 标题一行、时间地点一行放得下的高度；再高一行时标题可以占两行。 */
const TWO_LINES_PX = 36
const THREE_LINES_PX = 54
const LINE_PX = 16
const PADDING_PX = 6

/** 卡片里的字：放得下两行时标题在上、时间和地点在下；只够一行时时间跟在标题后面，窄了先丢时间。
 *  action 是悬停时出现的按钮：两行时在时间那一行的右边，一行时排在标题后面。 */
function CardText({
  heightPx,
  title,
  time,
  location,
  marks,
  action
}: {
  heightPx: number
  title: React.ReactNode
  time: React.ReactNode
  location?: string | null
  marks?: React.ReactNode
  action?: React.ReactNode
}): React.ReactElement {
  const oneLine = heightPx < TWO_LINES_PX
  const timeEl = <span className="e-time">{time}</span>
  // 很窄的卡片标题折行往下写 (calendar.css)，最多写到放得下的整行，不露半行字。
  const lines = Math.max(1, Math.floor((heightPx - PADDING_PX) / LINE_PX))
  return (
    <div
      className={cn('e-body', oneLine && 'is-one-line')}
      style={{ '--lines': lines } as React.CSSProperties}
    >
      <div className="e-row">
        <div className={cn('e-head', !oneLine && heightPx >= THREE_LINES_PX && 'is-tall')}>
          {title}
          {oneLine && timeEl}
        </div>
        {marks && <span className="e-marks">{marks}</span>}
        {oneLine && action}
      </div>
      {!oneLine && (
        <div className="e-foot">
          <div className="e-meta">
            {timeEl}
            {location && <span className="e-loc">{location}</span>}
          </div>
          {action}
        </div>
      )}
    </div>
  )
}

interface EventBlockProps {
  event: CalendarEventOccurrence
  /** 来源色 (data-src)：'mail' 邮箱日程 / 'hot' 重要的邮箱日程。 */
  src?: 'mail' | 'hot'
  /** 按开始时刻算出的位置 (相对当天 00:00) 和按时长算出的高度；画出来的由 drawnBox 收。 */
  topPx: number
  heightPx: number
  place?: CardPlace
  selected?: boolean
  /** P5 — 与几场日程时间冲突 (0 = 不冲突, 不出标识)。判据单源 lib/conflict.ts. */
  conflictCount?: number
  onClick?: () => void
  /** Lane C (#5) — 拖拽改期/改时长的提交口. 不传 = 不可拖 (非组织者 / 无写能力). */
  onReschedule?: (next: EventRescheduleInput) => void
  /** 不可拖的原因, 有人拖它时说出来。 */
  dragRefusal?: string
  /** 松手的位置记在这里, 见 useDropLanding. */
  dropsRef?: React.RefObject<DropPoint | null>
  /** 乐观 override 生效期内的显示时间 (服务端还没回填时屏幕上的真相). */
  timeOverride?: CalendarTimeOverride | null
}

function hasMeetingLink(occ: CalendarEventOccurrence): boolean {
  if (occ.url && occ.url.length > 0) return true
  if (occ.location && occ.location.toLowerCase().includes('teams.microsoft.com')) return true
  return false
}

/** 地点填的是一条链接：会议链接由摄像机图标和「入会」表示，卡片上不写网址。 */
function isUrl(location: string): boolean {
  return /^\s*https?:\/\//i.test(location)
}

export function EventBlock({
  event,
  src = 'mail',
  topPx,
  heightPx,
  place = FULL_WIDTH,
  selected = false,
  conflictCount = 0,
  onClick,
  onReschedule,
  dragRefusal,
  dropsRef,
  timeOverride = null
}: EventBlockProps): React.ReactElement {
  const { t } = useTranslation()
  const untitled = t('calendar.shared.untitled', '未命名日程')
  // 乐观 override 期内, 显示与拖拽基准都以 override 为准 —— 屏幕上看到的时间
  // 就是再拖一次的起点, 也是提交出去的绝对时间.
  const startIso = timeOverride?.startIso ?? event.occurrence_start_iso
  const endIso = timeOverride?.endIso ?? event.occurrence_end_iso
  const cardRef = useRef<HTMLDivElement>(null)
  const dragKey = occurrenceKey(event)
  const drag = useEventDrag({
    startMs: Date.parse(startIso),
    endMs: Date.parse(endIso),
    topPx,
    heightPx,
    onCommit: ({ startMs, endMs, mode }) =>
      onReschedule?.({
        startIso: new Date(startMs).toISOString(),
        endIso: new Date(endMs).toISOString(),
        mode
      }),
    onRelease: () => {
      if (!dropsRef || !cardRef.current) return
      const { left, top } = cardRef.current.getBoundingClientRect()
      dropsRef.current = { key: dragKey, left, top }
    }
  })
  const refused = useRefusedDrag(dragRefusal)
  useDropLanding(cardRef, dragKey, dropsRef)
  const box = drawnBox(topPx, heightPx + drag.heightDeltaPx)
  const isPast = new Date(endIso) < new Date()
  const meeting = hasMeetingLink(event)
  // 阶段2·2.5 — hover 浮出 Join 小钮 (occurrence 无 description, 凭 url/location).
  const joinLink = extractMeetingLink({ url: event.url, location: event.location })
  const startTxt = clockTime(startIso)
  const resp = respStateOf(event)
  const facts = [
    event.summary || untitled,
    `${startTxt} – ${clockTime(endIso)}`,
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

  const title = (
    <span className={cn('e-title', !event.summary && 'empty-field')}>
      {event.summary || untitled}
    </span>
  )
  const look = {
    'data-src': src,
    'data-resp': (event.response_status || '').toUpperCase(),
    'data-status': (event.status || '').toUpperCase()
  }
  const joinButton = joinLink && !drag.dragging && (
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
      <span>{t('calendar.join.short', '入会')}</span>
    </Button>
  )

  return (
    <>
    {drag.dragging === 'move' && (
      <div
        className="evt is-ghost"
        {...look}
        style={{ top: `${box.topPx}px`, height: `${box.heightPx}px`, ...placeStyle(place) }}
        aria-hidden
      >
        <CardText heightPx={box.heightPx} title={title} time={startTxt} />
      </div>
    )}
    {/* 2.5 — 根从 <button> 改 <div role="button"> (EmailRow 同款): Join 需要
        内嵌真 <button>, 嵌套 button 非法. Enter/Space 激活语义手动补齐. */}
    <HoverTip
      asChild
      multiline
      hideOnPointerDown
      text={[...facts, rescheduleHint].filter(Boolean).join('\n')}
    >
    <div
      ref={cardRef}
      role="button"
      tabIndex={0}
      className={cn(
        'evt',
        selected && 'is-selected',
        isPast && 'is-past',
        drag.dragging && 'is-dragging',
        drag.dragging === 'move' && 'is-moving'
      )}
      {...look}
      style={{
        top: `${box.topPx}px`,
        height: `${box.heightPx}px`,
        ...placeStyle(drag.dragging === 'move' ? FULL_WIDTH : place),
        ...(drag.dragging === 'move' && {
          minWidth: MOVING_MIN_WIDTH_PX,
          transform: `translate(${drag.offset.x}px, ${drag.offset.y}px)`
        })
      }}
      onPointerDown={onReschedule ? (e) => drag.startDrag(e, 'move') : refused.onPointerDown}
      onClick={() => {
        // 真拖拽之后浏览器仍会补一发 click — 吞掉, 否则松手就把详情开了.
        if (drag.consumeClick() || refused.consumeClick()) return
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
      <CardText
        heightPx={box.heightPx}
        title={title}
        time={drag.previewRange ? <PreviewTime range={drag.previewRange} /> : startTxt}
        location={drag.previewRange || isUrl(event.location) ? null : event.location}
        marks={
          (conflictCount > 0 || resp || meeting) && (
            <>
              {conflictCount > 0 && <ConflictMark count={conflictCount} />}
              {resp && <RespMark state={resp} />}
              {meeting && <Video className="teams-i" size={12} strokeWidth={2} aria-hidden />}
            </>
          )
        }
        action={joinButton}
      />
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
    </>
  )
}

/** 只有时刻的条目：事项截止、Agent 排程、没写结束时间的邮箱日程。一行高。 */
export function MomentBlock({
  entry,
  box,
  place,
  selected,
  dragRefusal,
  onClick
}: {
  entry: AgendaEntry
  box: CardBox
  place: CardPlace
  selected: boolean
  /** 不能拖的原因, 有人拖它时说出来。 */
  dragRefusal?: string
  onClick: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const refused = useRefusedDrag(dragRefusal)
  const title = entry.title || t('calendar.shared.untitled', '未命名日程')
  const time = clockTime(entry.startIso)
  const facts = [
    title,
    time,
    entry.source === 'matter' && t('calendar.view.agenda.tagMatter', '事项'),
    entry.source === 'agent' && t('calendar.view.agenda.tagAgent', 'Agent')
  ].filter(Boolean)
  return (
    <HoverTip asChild multiline text={facts.join('\n')}>
      {/* eslint-disable-next-line mailagent/no-raw-control -- 时间轴卡片：位置按时刻算，底色按来源变 */}
      <button
        type="button"
        className={cn('evt', selected && 'is-selected')}
        data-src={agendaSrc(entry)}
        style={{ top: `${box.topPx}px`, height: `${box.heightPx}px`, ...placeStyle(place) }}
        onPointerDown={refused.onPointerDown}
        onClick={() => {
          if (!refused.consumeClick()) onClick()
        }}
        aria-label={facts.join(' · ')}
      >
        <CardText
          heightPx={box.heightPx}
          title={<span className="e-title">{title}</span>}
          time={time}
        />
      </button>
    </HoverTip>
  )
}

/** 列不够时，放不下的几条合成一张「+N」，点开列出这一组全部条目。 */
export function FoldBlock({
  items,
  box,
  place,
  selected,
  onOpen
}: {
  items: AgendaEntry[]
  box: CardBox
  place: CardPlace
  /** 收进来的条目里有当前选中的。 */
  selected: boolean
  /** anchor 是「+N」那行字：卡片可能比窗口还高，不能贴着它的底边展开。 */
  onOpen: (anchor: HTMLElement) => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <HoverTip
      asChild
      multiline
      text={items.map((e) => `${clockTime(e.startIso)} ${e.title}`).join('\n')}
    >
      {/* eslint-disable-next-line mailagent/no-raw-control -- 时间轴卡片：盖住放不下的那几条的位置 */}
      <button
        type="button"
        className={cn('evt', 'is-fold', selected && 'is-selected')}
        style={{ top: `${box.topPx}px`, height: `${box.heightPx}px`, ...placeStyle(place) }}
        onClick={(e) => onOpen(e.currentTarget.firstElementChild as HTMLElement)}
        aria-label={t('calendar.view.month.moreItems', '还有 {n} 项', { n: items.length })}
        aria-haspopup="dialog"
      >
        <div className="e-body">+{items.length}</div>
      </button>
    </HoverTip>
  )
}
