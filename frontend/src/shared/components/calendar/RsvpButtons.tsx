// 接受 / 暂定 / 拒绝三键，周期会议多一个「仅这一场 / 整个系列」切换（默认仅这一场）。
// 详情抽屉和邮件里的邀请卡共用；撤销和发送见 hooks/useEventRsvp.ts。

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Check } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { cn } from '@shared/lib/cn'
import { useCalendarReplies } from '@shared/state/calendar-replies'
import type { CalendarEventSource, RsvpResponse } from '@shared/api/types'

import { calendarKeysYield } from './hooks/useCalendarShortcuts'
import { useEventRsvp, type RsvpScope } from './hooks/useEventRsvp'
import { pendingReplyStatus } from './lib/pendingWrites'

/** 负边距抵掉勾和间距的宽度：选中前后文字不挪位。 */
const selectedMark = <Check aria-hidden className="-ml-5" />

/** 当前的回复用浅底加勾，另外两个只有描边。 */
const replyClass = (selected: boolean): string =>
  cn(
    'min-w-0 flex-1 gap-1.5 [&_svg]:size-3.5',
    selected
      ? 'border-transparent bg-ink-fg/[0.08] hover:bg-ink-fg/[0.08]'
      : 'font-normal text-ink-fg-1'
  )

interface Props {
  uid: string
  title: string
  source?: CalendarEventSource
  /** 选中那一场的原始起点；非周期日程、或不知道是哪一场时传 null。 */
  originIso: string | null
  /** 这一场现在的回复状态。 */
  serverStatus: string
  /** 'choose' = 让用户选范围；null = 非周期日程；其余 = 只能按这个范围回复。 */
  scope: 'choose' | RsvpScope | null
  disabled?: boolean
  rowClassName: string
  /** 接上 Y / U / X 三个单键。只给日历的详情抽屉用：邮件页的 U 和 X 另有用途。 */
  shortcuts?: boolean
}

export function RsvpButtons({
  uid,
  title,
  source,
  originIso,
  serverStatus,
  scope,
  disabled = false,
  rowClassName,
  shortcuts = false
}: Props): React.ReactElement {
  const { t } = useTranslation()
  const reply = useEventRsvp()
  const replies = useCalendarReplies((s) => s.replies)

  // 选过的范围只对当前这一场有效，换一场回到「仅这一场」。
  const occKey = `${uid}|${originIso ?? ''}`
  const [picked, setPicked] = useState<{ occKey: string; scope: RsvpScope } | null>(null)
  const effectiveScope =
    scope === 'choose' ? (picked?.occKey === occKey ? picked.scope : 'this') : scope

  const status = pendingReplyStatus(replies, uid, originIso) ?? (serverStatus || '').toUpperCase()

  const onReply = (response: RsvpResponse): void =>
    reply({ uid, title, source, scope: effectiveScope, originIso, serverStatus }, response)

  const replyByKey = (evt: KeyboardEvent, response: RsvpResponse): boolean => {
    if (evt.repeat || calendarKeysYield(evt.target)) return false
    evt.preventDefault()
    onReply(response)
    return true
  }
  const keys = { enabled: shortcuts && !disabled }
  useKeymapShortcut('calAccept', (evt) => replyByKey(evt, 'accept'), keys)
  useKeymapShortcut('calTentative', (evt) => replyByKey(evt, 'tentative'), keys)
  useKeymapShortcut('calDecline', (evt) => replyByKey(evt, 'decline'), keys)

  return (
    <>
      {scope === 'choose' && (
        <SegmentedControl<RsvpScope>
          value={effectiveScope ?? 'this'}
          onChange={(next) => setPicked({ occKey, scope: next })}
          ariaLabel={t('calendar.drawer.rsvp.scopeAria', '回复范围')}
          className="w-fit"
          options={[
            { value: 'this', label: t('calendar.recurrenceScope.this', '仅这一场') },
            { value: 'series', label: t('calendar.recurrenceScope.series', '整个系列') }
          ]}
        />
      )}
      <div className={rowClassName}>
        <HoverTip
          asChild
          text={t('calendar.drawer.rsvp.acceptTitle', '接受邀请，并发邮件告诉组织者')}
          shortcut={shortcuts ? 'calAccept' : undefined}
        >
          <Button
            type="button"
            variant="outline"
            className={replyClass(status === 'ACCEPTED')}
            aria-pressed={status === 'ACCEPTED'}
            disabled={disabled}
            onClick={() => onReply('accept')}
          >
            {status === 'ACCEPTED' && selectedMark}
            {t('calendar.drawer.rsvp.accept', '接受')}
          </Button>
        </HoverTip>
        <HoverTip
          asChild
          text={t('calendar.drawer.rsvp.tentativeTitle', '暂定参加，并发邮件告诉组织者')}
          shortcut={shortcuts ? 'calTentative' : undefined}
        >
          <Button
            type="button"
            variant="outline"
            className={replyClass(status === 'TENTATIVE')}
            aria-pressed={status === 'TENTATIVE'}
            disabled={disabled}
            onClick={() => onReply('tentative')}
          >
            {status === 'TENTATIVE' && selectedMark}
            {t('calendar.drawer.rsvp.tentative', '暂定')}
          </Button>
        </HoverTip>
        <HoverTip
          asChild
          text={t('calendar.drawer.rsvp.declineTitle', '拒绝邀请，并发邮件告诉组织者')}
          shortcut={shortcuts ? 'calDecline' : undefined}
        >
          <Button
            type="button"
            variant="outline"
            className={replyClass(status === 'DECLINED')}
            aria-pressed={status === 'DECLINED'}
            disabled={disabled}
            onClick={() => onReply('decline')}
          >
            {status === 'DECLINED' && selectedMark}
            {t('calendar.drawer.rsvp.decline', '拒绝')}
          </Button>
        </HoverTip>
      </div>
    </>
  )
}
