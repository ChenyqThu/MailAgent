// 在日、周、月视图里拖出一段或双击后弹出的小卡片：写个标题就能建。放在草稿块里面，从它旁边展开。
// 其余字段点「更多选项」到完整表单里填。

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { Button } from '@shared/components/ui/button'
import { Input } from '@shared/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@shared/components/ui/popover'
import { openNewEvent } from '@shared/state/new-event'

import { CalendarSelect } from '../CalendarSelect'
import { useBlockCalendarKeys } from '../hooks/useCalendarShortcuts'
import { useCreateEvent } from '../hooks/useCreateEvent'
import { useCalendarNames } from '../hooks/useCalendarEvents'
import { eventDraftKey } from '../lib/eventFormDrafts'
import { newEventValues } from '../lib/eventFormValues'
import { clockRangeText, isSameDay } from '../lib/format'
import { keepEventDraft } from '../lib/keepEventDraft'
import type { NewEventRange } from '../lib/newEventDefaults'
import { weekdayLong } from '../lib/weekdays'

function dayText(d: Date, t: TFunction): string {
  const day = t('calendar.view.month.popDayLabel', '{m} 月 {d} 日', {
    m: d.getMonth() + 1,
    d: d.getDate()
  })
  return `${day} ${weekdayLong(t, d.getDay())}`
}

function whenText(range: NewEventRange, t: TFunction): string {
  if (!range.allDay) return `${dayText(range.start, t)} ${clockRangeText(range.start, range.end)}`
  if (isSameDay(range.start, range.end)) {
    return `${dayText(range.start, t)} ${t('calendar.shared.allDay', '全天')}`
  }
  return `${dayText(range.start, t)} – ${dayText(range.end, t)}`
}

interface Props {
  range: NewEventRange
  /** 从草稿块的哪一段旁边展开。 */
  anchorStyle: React.CSSProperties
  /** 卡片收起之后调用。 */
  onClosed: () => void
}

export function QuickCreate({ range, anchorStyle, onClosed }: Props): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(true)
  const [summary, setSummary] = useState('')
  const [calendarName, setCalendarName] = useState('')
  // query-optional: 读不到日历列表时不显示日历选择，新建落到默认日历。
  const { data: calendars = [] } = useCalendarNames()
  const create = useCreateEvent(() => setOpen(false))
  useBlockCalendarKeys(open)

  const written = summary.trim() !== ''
  const filled = { ...range, summary, calendarName }

  const dismiss = (): void => {
    // 创建中不让关：关掉后失败就看不到，填的内容也没了。
    if (!open || create.isPending) return
    if (written) {
      keepEventDraft(eventDraftKey(null), newEventValues(filled), t, () =>
        openNewEvent({ resumeDraft: true })
      )
    }
    setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={(next) => !next && dismiss()}>
      <PopoverAnchor asChild>
        <span className="pointer-events-none absolute inset-y-0" style={anchorStyle} aria-hidden />
      </PopoverAnchor>
      <PopoverContent
        side="right"
        collisionPadding={8}
        className="w-72 p-3 duration-fast motion-reduce:data-[state=closed]:animate-none motion-reduce:data-[state=open]:animate-none"
        aria-label={t('calendar.form.titleCreate', '新建日程')}
        onEscapeKeyDown={(e) => {
          // 输入法还在选字：这一下 Esc 归它。
          if (e.isComposing) e.preventDefault()
        }}
        onInteractOutside={(e) => {
          // 点提示条（如撤销上一步）不算放弃。
          if (e.target instanceof Element && e.target.closest('[data-toast-id]')) e.preventDefault()
        }}
        onCloseAutoFocus={onClosed}
      >
        <form
          className="flex flex-col gap-2.5"
          onSubmit={(e) => {
            e.preventDefault()
            if (written && !create.isPending) create.mutate(newEventValues(filled))
          }}
        >
          <Input
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder={t('calendar.form.placeholderTitle', '日程标题')}
            aria-label={t('calendar.form.labelTitle', '标题')}
            autoComplete="off"
            maxLength={200}
          />
          <div className="px-0.5 text-aux tabular-nums text-ink-fg-1">{whenText(range, t)}</div>
          {calendars.length > 1 && (
            <CalendarSelect calendars={calendars} value={calendarName} onChange={setCalendarName} />
          )}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={create.isPending}
              onClick={() => {
                openNewEvent({ ...filled, typed: written || calendarName !== '' })
                setOpen(false)
              }}
            >
              {t('calendar.view.moreOptions', '更多选项')}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={!written}
              pending={create.isPending}
              pendingLabel={t('calendar.form.actions.creating', '创建中…')}
            >
              {t('calendar.form.actions.create', '创建')}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}
