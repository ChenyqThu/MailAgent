// 视觉复刻 mockup-calendar.html §EventDetailDrawer +
// Phase 2.5 §11.6 (mockup-calendar-ops.html) — RSVP vs owner ops 视觉分流.
//
// dw-head 加 .dw-role badge (owner/attendee); dw-foot 按 isOwner 二分:
//   - owner (organizer === user.email): 单行 [编辑.btn-op.edit] [删除.btn-op.delete]
//   - attendee: .rsvp-label + 3 .btn-rsvp + 第二行 disabled [编辑][删除] + .ops-note 🔒
//
// userEmail 走 mailApi.settings.get().userEmail (跟 Sidebar 同款 query
// key='settings').  normalize = lowercase + strip "mailto:" 跟 organizer 比.
//
// Phase 2.5 §11.2 — 删除流程改 undo toast: 关 drawer + pushCalendarUndo,
// 撤销窗口内点 [撤销] 取消, 否则真发 CalDAV DELETE. 不再 window.confirm.
//
// task 08-27 P4d — 三源分形态: 本组件是**共用外壳**, 下面这一整套 (RSVP / 编辑 /
// 删除撤销 / 关联邮件) 是 mail 源专属; matter / agent 两源在日历上是投影, 走
// AgendaProjectionDetail (不给编辑与删除). 投影条目走 calendar-agenda-detail store
// 而不是 occurrence 形状 —— 理由见那个 store 的文件头。
//
// 🔴 两源同时有值时**投影优先**, 且投影形态渲染时 mail 的那些 mutation hook 仍然挂着
// (整段在同一个组件里, 只换渲染分支) —— F5 说的「Layout 单挂 drawer 让 deleteMut 不随
// 切换卸载」这条不变。

import {
  AlertTriangle,
  Check,
  Crown,
  ExternalLink,
  Loader2,
  Lock,
  Mail,
  MapPin,
  Pencil,
  Sparkles,
  Trash2,
  User,
  Users,
  Video,
  X
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { EventFormModal } from './EventFormModal'
import { RsvpConfirmDialog } from './RsvpConfirmDialog'
import { calendarCapabilities } from './lib/capabilities'
import { candidateFromOccurrence, conflictsFor, type ConflictCandidate } from './lib/conflict'
import { canRsvpFor, normalizeEmail } from './lib/rsvp'

const caps = calendarCapabilities()
import { extractMeetingLink, MEETING_PROVIDER_LABEL, openMeetingLink } from './lib/meeting-link'
import { CALENDAR_EVENTS_KEY, useCalendarEvent } from './hooks/useCalendarEvents'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useActiveEmail } from '@shared/state/active-email'
import { startChatWithPrompt, useAIChatPanel } from '@shared/state/ai-chat-panel'
import { useMailbox } from '@shared/state/mailbox'
import { useEmailFilter, type EmailView } from '@shared/state/email-filter'
import type {
  CalendarEventAttendee,
  CalendarEventOccurrence,
  EventSourceEmail,
  RsvpResponse
} from '@shared/api/types'
import { cn } from '@shared/lib/cn'
import { viewForMailbox } from '@shared/lib/mailboxSemantics'
import { narrowCalendarSource } from '@shared/lib/calendarSource'
import { Drawer } from '@shared/components/ui/drawer'
import { qk } from '@shared/lib/queryKeys'
import { pad, shortTime } from './lib/format'
import { AgendaProjectionDetail } from './detail/AgendaProjectionDetail'
import { MetaRow } from './detail/MetaRow'
import { useAgendaDetail } from '@shared/state/calendar-agenda-detail'
import { CALENDAR_UNDO_MS, pushCalendarUndo } from '@shared/state/calendar-undo'
import { toastError, toastSuccess } from '@shared/state/toast'

// 与会者头像 — mockup 同色, 6 色循环按 index. 数据驱动的头像底色循环表，本就该以
// hex 字面量定义（非 UI token 滥用），规则豁免。
// eslint-disable-next-line mailagent/no-raw-hex
const ATT_HUES = ['#6FA8DC', '#B58CDB', '#E89B4A', '#5DBA8C', '#E5634F', '#DB5B7C']

interface Props {
  /** Null = 关闭抽屉. 抽屉永远 mount 走 CSS transition, occurrence 控制 .open. */
  occurrence: CalendarEventOccurrence | null
  onClose: () => void
  /** F5 — 撤销删除时 reopen drawer (传 setActive(target) 复活选中事件).
   *  可选, 不传则撤销只显示 toast 不 reopen. */
  onReopen?: (occ: CalendarEventOccurrence) => void
}

// F32 — pad 抽到 ./lib/format

function formatRange(t: TFunction, startIso: string, endIso: string, isAllDay: boolean): string {
  const s = new Date(startIso)
  const e = new Date(endIso)
  const dateStr = `${s.getFullYear()}-${pad(s.getMonth() + 1)}-${pad(s.getDate())}`
  if (isAllDay) {
    const allDayLabel = t('calendar.shared.allDay', '全天')
    const days = Math.round((e.getTime() - s.getTime()) / 86400_000)
    const span = days > 1 ? ` ${t('calendar.drawer.spanDays', '· 跨 {n} 天', { n: days })}` : ''
    return `${dateStr} ${allDayLabel}${span}`
  }
  const t1 = `${pad(s.getHours())}:${pad(s.getMinutes())}`
  const t2 = `${pad(e.getHours())}:${pad(e.getMinutes())}`
  return `${dateStr}  ${t1} → ${t2}`
}

function RespBadge({ status }: { status: string }): React.ReactElement {
  const { t } = useTranslation()
  const RESP_MAP: Record<string, { cls: string; label: string }> = {
    ACCEPTED: { cls: 'resp-accepted', label: t('calendar.drawer.resp.accepted', '已接受') },
    TENTATIVE: { cls: 'resp-tentative', label: t('calendar.drawer.resp.tentative', '暂定') },
    DECLINED: { cls: 'resp-declined', label: t('calendar.drawer.resp.declined', '已拒绝') },
    'NEEDS-ACTION': { cls: 'resp-needs', label: t('calendar.drawer.resp.needsAction', '待回复') }
  }
  const s = (status || '').toUpperCase()
  const m = RESP_MAP[s] ?? { cls: 'resp-tentative', label: status || '—' }
  return <span className={`resp-badge ${m.cls}`}>{m.label}</span>
}

function attRespCls(r?: string): string {
  const ATT_RESP_CLS: Record<string, string> = {
    ACCEPTED: 'a',
    TENTATIVE: 't',
    DECLINED: 'd',
    'NEEDS-ACTION': 'n'
  }
  return ATT_RESP_CLS[(r || '').toUpperCase()] ?? 't'
}

function AttRow({
  attendee,
  hue
}: {
  attendee: CalendarEventAttendee
  hue: string
}): React.ReactElement {
  const { t } = useTranslation()
  const ATT_RESP_TXT: Record<string, string> = {
    ACCEPTED: t('calendar.drawer.resp.accepted', '已接受'),
    TENTATIVE: t('calendar.drawer.resp.tentative', '暂定'),
    DECLINED: t('calendar.drawer.resp.declined', '已拒绝'),
    'NEEDS-ACTION': t('calendar.drawer.resp.needsAction', '待回复')
  }
  function attRespTxt(r?: string): string {
    if (!r) return ''
    return ATT_RESP_TXT[r.toUpperCase()] ?? r
  }

  const name = attendee.name || attendee.email
  const initial = (name || '?').slice(0, 1).toUpperCase()
  return (
    <div className="att-row">
      <span className="att-avatar" style={{ background: hue }} aria-hidden>
        {initial}
      </span>
      <div className="min-w-0 flex-1">
        <div className="att-name truncate">{name}</div>
        {attendee.name && attendee.email !== attendee.name && (
          <div className="att-email truncate">{attendee.email}</div>
        )}
      </div>
      {attendee.response && (
        <span className={`att-resp ${attRespCls(attendee.response)}`}>
          {attRespTxt(attendee.response)}
        </span>
      )}
    </div>
  )
}

export function EventDetailDrawer({ occurrence, onClose, onReopen }: Props): React.ReactElement {
  const { t } = useTranslation()
  // P4d — 投影条目 (matter / agent)。与 occurrence 是两个槽位, 同时有值时投影在前。
  const projection = useAgendaDetail((s) => s.entry)
  const open = occurrence !== null || projection !== null
  const opts = occurrence
    ? {
        icalUid: occurrence.ical_uid,
        recurrenceId: occurrence.recurrence_id,
        source: narrowCalendarSource(occurrence.source)
      }
    : null
  const { data: detail, isLoading } = useCalendarEvent(opts)

  const mailApi = useMailApi()
  const qc = useQueryClient()
  const navigate = useNavigate()

  // Phase 2.5 §11.6 — userEmail 用于判 isOwner. 跟 Sidebar 同 query key,
  // react-query 缓存 share, settings 不会因 drawer 反复重拉.
  const { data: settings } = useQuery({
    queryKey: qk.settings.all(),
    queryFn: () => mailApi.settings.get(),
    staleTime: 5 * 60_000
  })
  const userEmail = settings?.userEmail ?? null
  // task 07-15 问题2 — RSVP 门控单源 canRsvpFor: organizer 非空且 ≠ 自己才有
  // RSVP; 空 organizer (自建事件经 Exchange 回读被吃掉) 按 owner 渲染, 编辑/
  // 删除照常, 不给必失败的 RSVP 三键。
  const canRsvp = canRsvpFor(occurrence?.organizer, userEmail)
  const isOwner = !!occurrence && !canRsvp

  // 阶段2·2.3 — 「关联邮件」真联动: ical_uid → email_meeting 反查来源邀请邮件
  // (批1 地基 eventSourceEmail; occurrence.related_email_internal_id 恒 NULL,
  // 调研 P1-3 定罪后弃用). null = 无映射 (纯 caldav 事件), 渲染既有空态.
  const { data: sourceEmail, isLoading: sourceEmailLoading } = useQuery({
    queryKey: qk.calendar.sourceEmail(occurrence?.ical_uid),
    queryFn: () => mailApi.calendar.eventSourceEmail(occurrence!.ical_uid),
    // P4d — 门控从 `open` 收窄到「有 occurrence」: 投影形态也让抽屉 open, 但它没有
    // ical_uid, 沿用 open 会让 queryFn 拿着 undefined 发一次必失败的反查。
    enabled: occurrence !== null,
    staleTime: 60_000
  })

  // P5 — 时间冲突: 以本场起止窗查同窗口 occurrences。queryKey 与邮件详情邀请卡的
  // 冲突 chip 同一把 (缓存共享, 日历写后/同步后 events 族 invalidate 顺带刷新);
  // 判据单源 lib/conflict.ts, 与日/周事件块、议程行同一把尺子。
  // 🔴 这里查的是真日历事件, **不吃**二级栏的日历勾选 —— 勾掉某个日历是「不想看」,
  // 不是「那场会不存在了」, 详情页不该跟着把已经存在的冲突藏起来。
  const selfCandidate = useMemo(
    () => (occurrence ? candidateFromOccurrence(occurrence) : null),
    [occurrence]
  )
  const conflictQ = useQuery({
    queryKey: qk.calendar.inviteConflicts(
      occurrence?.occurrence_start_iso ?? '',
      occurrence?.occurrence_end_iso ?? ''
    ),
    queryFn: () =>
      mailApi.calendar.eventsList({
        fromIso: occurrence!.occurrence_start_iso,
        toIso: occurrence!.occurrence_end_iso
      }),
    // 本场不占时间 (全天 / 已取消 / 自己已拒) 就没有冲突可谈, 连查都不查。
    enabled: selfCandidate !== null,
    staleTime: 60_000
  })
  const conflicts = useMemo((): ConflictCandidate[] => {
    if (!selfCandidate || !conflictQ.data) return []
    return conflictsFor(
      selfCandidate,
      conflictQ.data.map(candidateFromOccurrence).filter((c): c is ConflictCandidate => c !== null)
    )
  }, [selfCandidate, conflictQ.data])

  const setActiveEmail = useActiveEmail((s) => s.setActive)
  const setActiveMailbox = useMailbox((s) => s.setActive)
  const setEmailView = useEmailFilter((s) => s.setView)

  // 跳转复用 CommandPalette.activateHit 同款机制: 先同步 EmailList 的 view +
  // mailbox 让目标行真的会出现在列表, 再 setActive(navTarget) —— navTarget 豁免
  // EmailList active-reset 并触发滚动定位 (useEmailListRows 滚动 effect).
  const openSourceEmailInInbox = (src: EventSourceEmail): void => {
    const view: EmailView = viewForMailbox(src.mailbox)
    if (src.mailbox) setActiveMailbox(src.mailbox)
    setEmailView(view)
    setActiveEmail(src.internal_id, { navTarget: true })
    onClose()
    void navigate({ to: '/', search: { view } })
  }

  // Phase 2.1 — RSVP mutation. 走 mailApi.calendar.eventRsvp → DavMail SMTP
  // submission → Outlook Calendar Assistant 异步更新 organizer 端 PARTSTAT.
  const rsvpMut = useMutation({
    mutationFn: (response: RsvpResponse) => {
      if (!occurrence) throw new Error('no occurrence selected')
      return mailApi.calendar.eventRsvp({
        icalUid: occurrence.ical_uid,
        response,
        recurrenceId: occurrence.recurrence_id,
        source: narrowCalendarSource(occurrence.source)
      })
    },
    onSuccess: (_d, response) => {
      const toastMap: Record<RsvpResponse, string> = {
        accept: t('calendar.drawer.rsvp.toastAccepted', 'RSVP 已接受 已发送给组织者'),
        tentative: t('calendar.drawer.rsvp.toastTentative', 'RSVP 暂定 已发送给组织者'),
        decline: t('calendar.drawer.rsvp.toastDeclined', 'RSVP 已拒绝 已发送给组织者')
      }
      toastSuccess(toastMap[response])
      void qc.invalidateQueries({ queryKey: CALENDAR_EVENTS_KEY })
      void qc.invalidateQueries({ queryKey: qk.calendar.event() })
    },
    onError: (err: unknown, response) => {
      const e = err as Error
      toastError(
        t('calendar.drawer.rsvp.toastErr', '发送 RSVP ({response}) 失败', { response }),
        e.message || t('calendar.toolbar.syncTipUnknownErr', '未知错误')
      )
    }
  })

  // 阶段1·1.5 (F16/D1 拍板) — RSVP 确认卡替代原生 window.confirm (照 EventFormModal
  // scope-dialog 模式). 开合由 rsvpDialogOpen 驱动; pendingRsvp 关卡后保留, 让退场
  // 动画期间卡内容不塌. 卡片本体 (useExitAnimation + Esc capture) 收敛进
  // RsvpConfirmDialog 共享组件, 此处只留状态接线.
  const [pendingRsvp, setPendingRsvp] = useState<RsvpResponse | null>(null)
  const [rsvpDialogOpen, setRsvpDialogOpen] = useState(false)

  const handleRsvp = (response: RsvpResponse): void => {
    if (!occurrence) return
    setPendingRsvp(response)
    setRsvpDialogOpen(true)
  }

  // Phase 2.5 §11.2 — 删除流程: 关 drawer + pushCalendarUndo,
  // 撤销窗口结束才真发 CalDAV DELETE. 不再 window.confirm.
  const [editModalOpen, setEditModalOpen] = useState(false)
  const deleteMut = useMutation({
    mutationFn: (icalUid: string) => mailApi.calendar.eventDelete({ icalUid }),
    onSuccess: () => {
      // 撤销提示已经说过「已删除」, 这里只 invalidate
      void qc.invalidateQueries({ queryKey: CALENDAR_EVENTS_KEY })
      void qc.invalidateQueries({ queryKey: qk.calendar.event() })
    },
    onError: (err: unknown) => {
      const e = err as Error
      toastError(
        t('calendar.undo.deleteFailed', '删除事件失败'),
        e.message || t('calendar.toolbar.syncTipUnknownErr', '未知错误')
      )
    }
  })

  // 删除按 UID 删整个日历资源：周期会议的任意一场（含单独改过的例外场次）都会连同整个系列
  // 一起删掉，按钮和撤销提示必须照实说「整个系列」。
  const isSeriesMember = Boolean(
    occurrence?.is_recurrence_instance || occurrence?.recurrence_id || detail?.rrule
  )

  const handleDelete = (): void => {
    if (!occurrence) return
    // capture 当前 occurrence 到 closure, 避免后续 drawer 重选别的事件错改 UID
    const target = occurrence
    const summaryShort = (target.summary || t('calendar.shared.untitled', '未命名事件')).slice(
      0,
      30
    )
    onClose()
    pushCalendarUndo({
      title: isSeriesMember
        ? t('calendar.undo.deletedSeries', '已删除整个系列「{title}」', { title: summaryShort })
        : t('calendar.undo.deleted', '已删除「{title}」', { title: summaryShort }),
      subtitle: t('calendar.undo.deletedSubtitle', '{seconds} 秒后从 Exchange 日历删除', {
        seconds: CALENDAR_UNDO_MS / 1000
      }),
      onCommit: () => deleteMut.mutate(target.ical_uid),
      onUndo: () => {
        // F5 — drawer 已挂在 Layout 层 (单 mount), reopen 走 onReopen
        // callback 让 Layout setActive(target) 复活选中. 未传 onReopen
        // (CLI / 测试) 时降级仅 toast.
        if (onReopen) onReopen(target)
        toastSuccess(t('calendar.undo.restored', '已撤销删除'))
      }
    })
  }

  // 阶段2·2.5 — Join: url/location/description 按序提取 Teams/Zoom/Meet 链接.
  // description 在 detail (event-get) 里, 加载完成前 Join 仅凭 url/location 判定.
  const meetingLink = extractMeetingLink({
    url: occurrence?.url,
    location: occurrence?.location,
    description: detail?.description
  })
  const hasMeeting = !!(
    meetingLink ||
    occurrence?.url ||
    occurrence?.location?.toLowerCase().includes('teams.microsoft.com')
  )

  // 当前 response_status (用于 RSVP button .sel 高亮 + label "待回复" 提示)
  const myResp = (occurrence?.response_status || '').toUpperCase()
  const isNeedsAction = myResp === 'NEEDS-ACTION'

  // P4d — 关闭恒清两个槽位: 投影是 store 态, 只调 onClose (Layout 的 setActive(null))
  // 会把它留在那儿, 下次开抽屉还是上一条投影。
  const closeAll = (): void => {
    useAgendaDetail.getState().close()
    onClose()
  }

  // j/k 巡航的 Enter (CalendarLayout.handleOpenSelected) 与时间轴上的 EventBlock 都直接
  // 走 onSelect, 绕开点击分流 —— 投影还开着时它会一直压在邮件详情上面。occurrence **换了**
  // 就让位。
  //
  // 🔴 判据是「换了」不是「非空」: 挂载时两边都可能已有值 (先点了一封会再点事项截止, 或
  // 抽屉重挂时 active 还是旧的), 按非空清会把刚打开的投影当场关掉。
  const occKey = occurrence ? `${occurrence.ical_uid}|${occurrence.occurrence_start_iso}` : null
  const prevOccKey = useRef(occKey)
  useEffect(() => {
    if (occKey !== null && occKey !== prevOccKey.current) useAgendaDetail.getState().close()
    prevOccKey.current = occKey
  }, [occKey])

  return (
    <>
      <Drawer
        open={open}
        onOpenChange={(nextOpen) => !nextOpen && closeAll()}
        ariaLabel={
          projection?.title || occurrence?.summary || t('calendar.drawer.ariaFallback', '事件详情')
        }
        width={420}
      >
        {projection && <AgendaProjectionDetail entry={projection} onClose={closeAll} />}
        {!projection && occurrence && (
          <>
            <div className="dw-head">
              <span className="dw-accent" aria-hidden />
              <div className="flex-1 min-w-0">
                {/* §11.6 — 角色 badge: 组织者 / 与会者 */}
                <span className={cn('dw-role', isOwner ? 'owner' : 'attendee')}>
                  {isOwner ? (
                    <>
                      <Crown size={10} strokeWidth={2.2} />
                      {t('calendar.drawer.role.owner', '组织者')}
                    </>
                  ) : (
                    <>
                      <User size={10} strokeWidth={2.2} />
                      {t('calendar.drawer.role.attendee', '与会者')}
                    </>
                  )}
                </span>
                <h2 className="dw-title">
                  {occurrence.summary || (
                    <span className="empty-field">
                      {t('calendar.shared.untitled', '未命名事件')}
                    </span>
                  )}
                </h2>
              </div>
              <button
                type="button"
                className="dw-close"
                onClick={onClose}
                title={t('calendar.drawer.closeTitle', '关闭 (Esc)')}
                aria-label={t('calendar.shared.closeAria', '关闭')}
              >
                <X size={16} strokeWidth={2} />
              </button>
            </div>

            <div className="dw-body scrollbar-thin">
              <MetaRow label={t('calendar.drawer.meta.time', '时间')}>
                <span className="meta-v mono">
                  {formatRange(
                    t,
                    occurrence.occurrence_start_iso,
                    occurrence.occurrence_end_iso,
                    occurrence.is_all_day
                  )}
                </span>
              </MetaRow>

              {/* P5 — 无冲突时整行不渲染: 这是「有事才说一声」的轻提示, 每场会都
                  挂一行「无冲突」只会把真正要看的那行淹掉。 */}
              {conflicts.length > 0 && (
                <MetaRow
                  icon={<AlertTriangle size={13} strokeWidth={2} />}
                  label={t('calendar.drawer.meta.conflict', '时间冲突')}
                >
                  <span className="text-warn">
                    {t('calendar.invite.conflictCount', '与 {n} 场日程重叠', {
                      n: conflicts.length
                    })}
                  </span>
                  <div className="mt-1.5">
                    {conflicts.map((c) => (
                      <div key={c.id} className="truncate text-[11px] text-ink-fg-2">
                        <span className="mono">
                          {shortTime(new Date(c.startMs).toISOString())}–
                          {shortTime(new Date(c.endMs).toISOString())}
                        </span>{' '}
                        {c.title || t('calendar.shared.untitled', '未命名事件')}
                      </div>
                    ))}
                  </div>
                </MetaRow>
              )}

              {occurrence.calendar_name && (
                <MetaRow label={t('calendar.drawer.meta.calendar', '日历')}>
                  <span>{occurrence.calendar_name}</span>
                </MetaRow>
              )}

              <MetaRow
                icon={<MapPin size={13} strokeWidth={2} />}
                label={t('calendar.drawer.meta.location', '地点')}
              >
                {occurrence.location ? (
                  <span className="break-all">{occurrence.location}</span>
                ) : (
                  <span className="empty-field">—</span>
                )}
              </MetaRow>

              {occurrence.organizer && (
                <MetaRow
                  icon={<User size={13} strokeWidth={2} />}
                  label={t('calendar.drawer.meta.organizer', '组织者')}
                >
                  <span className="meta-v mono">
                    {occurrence.organizer}
                    {isOwner && (
                      <span className="empty-field" style={{ fontStyle: 'normal', marginLeft: 6 }}>
                        {t('calendar.drawer.me', '(我)')}
                      </span>
                    )}
                  </span>
                </MetaRow>
              )}

              {occurrence.attendees && occurrence.attendees.length > 0 && (
                <MetaRow
                  icon={<Users size={13} strokeWidth={2} />}
                  label={t('calendar.drawer.meta.attendees', '与会者')}
                >
                  <div>
                    {t('calendar.drawer.attendeeCount', '{n} 人', {
                      n: occurrence.attendees.length
                    })}
                  </div>
                  <div className="mt-1.5">
                    {occurrence.attendees.slice(0, 12).map((a, i) => (
                      <AttRow key={i} attendee={a} hue={ATT_HUES[i % ATT_HUES.length]} />
                    ))}
                    {occurrence.attendees.length > 12 && (
                      <div className="att-row text-[11px] text-ink-fg-2">
                        {t('calendar.drawer.moreAttendees', '… 还有 {n} 位', {
                          n: occurrence.attendees.length - 12
                        })}
                      </div>
                    )}
                  </div>
                </MetaRow>
              )}

              {occurrence.response_status && !isOwner && (
                <MetaRow label={t('calendar.drawer.meta.myResponse', '我的回复')}>
                  <RespBadge status={occurrence.response_status} />
                </MetaRow>
              )}

              {hasMeeting && (
                <MetaRow
                  icon={<Video size={13} strokeWidth={2} />}
                  label={t('calendar.drawer.meta.meetingLink', '会议链接')}
                >
                  {meetingLink && (
                    <button
                      type="button"
                      className="cal-join-btn"
                      onClick={() => openMeetingLink(meetingLink)}
                      title={t('calendar.join.title', '加入会议 — 在 {p} 中打开', {
                        p: MEETING_PROVIDER_LABEL[meetingLink.provider]
                      })}
                    >
                      <Video size={13} strokeWidth={2.2} />
                      {t('calendar.join.button', '加入会议')}
                    </button>
                  )}
                  {occurrence.url ? (
                    <a
                      href={occurrence.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="link-row"
                    >
                      <span className="font-mono text-[12px] break-all">
                        {occurrence.url.length > 60
                          ? occurrence.url.slice(0, 60) + '…'
                          : occurrence.url}
                      </span>
                      <ExternalLink size={11} strokeWidth={2} />
                    </a>
                  ) : !meetingLink ? (
                    <span className="link-row">
                      <Video size={11} strokeWidth={2} />
                      <span className="text-aux">
                        {t('calendar.drawer.teamsMeeting', 'Teams 会议')}
                      </span>
                    </span>
                  ) : null}
                </MetaRow>
              )}

              <MetaRow
                icon={<Mail size={13} strokeWidth={2} />}
                label={t('calendar.drawer.meta.relatedEmail', '关联邮件')}
              >
                {sourceEmail ? (
                  // 阶段2·2.3 — 来源邀请邮件摘要卡: 点击跳 inbox 并选中定位该行
                  // (F13 阶段0 只回 inbox 不定位, 此处接真联动).
                  <button
                    type="button"
                    className="cal-srcmail"
                    onClick={() => openSourceEmailInInbox(sourceEmail)}
                    title={t('calendar.drawer.sourceEmail.openTitle', '在收件箱中定位该邮件')}
                  >
                    <span className="cal-srcmail-subject truncate">
                      {sourceEmail.subject ||
                        t('calendar.drawer.sourceEmail.noSubject', '(无主题)')}
                    </span>
                    <span className="cal-srcmail-meta truncate">
                      {sourceEmail.sender_name || sourceEmail.sender || '—'}
                      {sourceEmail.date_received
                        ? ' · ' + sourceEmail.date_received.slice(0, 10)
                        : ''}
                      {sourceEmail.linked_email_count > 1
                        ? ' · ' +
                          t('calendar.drawer.sourceEmail.linkedCount', '共 {n} 封', {
                            n: sourceEmail.linked_email_count
                          })
                        : ''}
                    </span>
                    <ExternalLink size={11} strokeWidth={2} className="cal-srcmail-ext" />
                  </button>
                ) : sourceEmailLoading ? (
                  <span className="skel" style={{ width: '60%' }} />
                ) : (
                  <span className="empty-field">
                    {t('calendar.drawer.noRelatedEmail', '无关联邮件')}
                  </span>
                )}
              </MetaRow>

              {isLoading ? (
                <MetaRow label={t('calendar.drawer.meta.rrule', '重复规则')}>
                  <span className="skel" style={{ width: '70%' }} />
                </MetaRow>
              ) : detail?.rrule ? (
                <MetaRow label={t('calendar.drawer.meta.rrule', '重复规则')}>
                  <code className="rrule-code">{detail.rrule}</code>
                </MetaRow>
              ) : null}

              {isLoading ? (
                <MetaRow label={t('calendar.drawer.meta.description', '描述')}>
                  <span className="skel" style={{ width: '88%' }} />
                  <span className="skel" style={{ width: '70%' }} />
                </MetaRow>
              ) : detail?.description ? (
                <MetaRow label={t('calendar.drawer.meta.description', '描述')}>
                  <div className="desc-box scrollbar-thin">{detail.description}</div>
                </MetaRow>
              ) : null}
            </div>

            {/* ═══ Phase 2.5 §11.6 — dw-foot RSVP vs owner 分流 ═══
                阶段 3 (#11) — 能力表门控: owner 编辑/删除区走 caps.write,
                attendee RSVP 区走 caps.rsvp (写端点就绪后两端 true). */}
            <div className="dw-foot">
              <div className="mb-2.5 flex items-center gap-2">
                <button
                  type="button"
                  onClick={(): void => {
                    const title = occurrence.summary || t('calendar.shared.untitled', '未命名事件')
                    const org = occurrence.organizer ? `（组织者：${occurrence.organizer}）` : ''
                    useAIChatPanel.getState().setMode('sidebar')
                    startChatWithPrompt(
                      `请结合日历事件「${title}」（时间：${occurrence.occurrence_start_iso}${org}）及相关邮件，帮我整理当前上下文与下一步跟进建议。`,
                      sourceEmail?.internal_id ?? null
                    )
                  }}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-3 py-1.5 text-aux font-medium text-ink-fg transition-colors hover:bg-ink-3"
                >
                  <Sparkles size={13} strokeWidth={2} className="text-coral" />
                  <span>{t('calendar.drawer.aiFollowUp', 'AI 跟进此会')}</span>
                </button>
                <button
                  type="button"
                  onClick={(): void => {
                    const title = occurrence.summary || t('calendar.shared.untitled', '未命名事件')
                    const org = occurrence.organizer ? `（组织者：${occurrence.organizer}）` : ''
                    useAIChatPanel.getState().setMode('sidebar')
                    startChatWithPrompt(
                      `请为即将开始的会议「${title}」（时间：${occurrence.occurrence_start_iso}${org}）执行会前准备：检索相关历史邮件与待办，按「会议背景 / 相关邮件要点 / 未决问题 / 建议准备事项」四部分简明输出。`,
                      sourceEmail?.internal_id ?? null
                    )
                  }}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-[var(--r-ctl)] border border-coral/35 bg-coral/12 px-3 py-1.5 text-aux font-medium text-coral transition-colors hover:bg-coral/18"
                >
                  <Sparkles size={13} strokeWidth={2} />
                  <span>{t('calendar.drawer.meetingPrep', '会前准备')}</span>
                </button>
              </div>
              {isOwner
                ? caps.write && (
                    /* owner: 单行 [编辑.btn-op.edit] [删除.btn-op.delete] */
                    <div className="owner-ops-row">
                      <button
                        type="button"
                        className="btn-op edit"
                        onClick={() => setEditModalOpen(true)}
                        title={t(
                          'calendar.drawer.ops.editTitle',
                          '编辑事件 — 通过 CalDAV PUT 改 Exchange 端'
                        )}
                      >
                        <Pencil size={13} strokeWidth={2} />
                        {t('calendar.drawer.ops.edit', '编辑')}
                      </button>
                      <button
                        type="button"
                        className="btn-op delete"
                        onClick={handleDelete}
                        title={
                          isSeriesMember
                            ? t(
                                'calendar.drawer.ops.deleteSeriesTitle',
                                '删除这个周期会议的所有场次，{seconds} 秒内可撤销',
                                { seconds: CALENDAR_UNDO_MS / 1000 }
                              )
                            : t(
                                'calendar.drawer.ops.deleteTitle',
                                '删除这个日程，{seconds} 秒内可撤销',
                                { seconds: CALENDAR_UNDO_MS / 1000 }
                              )
                        }
                      >
                        <Trash2 size={13} strokeWidth={2} />
                        {isSeriesMember
                          ? t('calendar.drawer.ops.deleteSeries', '删除整个系列')
                          : t('calendar.drawer.ops.delete', '删除')}
                      </button>
                    </div>
                  )
                : /* attendee: RSVP 高亮 + 第二行 disabled owner ops + 🔒 note */
                  caps.rsvp && (
                    <>
                      <div className="rsvp-label">
                        <Check size={11} strokeWidth={2} />
                        {t('calendar.drawer.rsvp.label', '我的回复')}
                        {isNeedsAction
                          ? ' ' + t('calendar.drawer.rsvp.labelPending', '· 待回复')
                          : ''}
                      </div>
                      <div className="rsvp-row">
                        <button
                          type="button"
                          className={cn('btn-rsvp', myResp === 'ACCEPTED' && 'sel')}
                          disabled={rsvpMut.isPending}
                          onClick={() => handleRsvp('accept')}
                          title={t(
                            'calendar.drawer.rsvp.acceptTitle',
                            '接受邀请 — 发 iTIP REPLY (PARTSTAT=ACCEPTED) 给组织者'
                          )}
                        >
                          {rsvpMut.isPending && rsvpMut.variables === 'accept' ? (
                            <Loader2 size={13} strokeWidth={2} className="animate-spin" />
                          ) : (
                            <Check size={13} strokeWidth={2} />
                          )}
                          {t('calendar.drawer.rsvp.accept', '接受')}
                        </button>
                        <button
                          type="button"
                          className={cn('btn-rsvp', myResp === 'TENTATIVE' && 'sel')}
                          disabled={rsvpMut.isPending}
                          onClick={() => handleRsvp('tentative')}
                          title={t(
                            'calendar.drawer.rsvp.tentativeTitle',
                            '暂定 — 发 iTIP REPLY (PARTSTAT=TENTATIVE) 给组织者'
                          )}
                        >
                          {rsvpMut.isPending && rsvpMut.variables === 'tentative' && (
                            <Loader2 size={13} strokeWidth={2} className="animate-spin" />
                          )}
                          {t('calendar.drawer.rsvp.tentative', '暂定')}
                        </button>
                        <button
                          type="button"
                          className={cn('btn-rsvp', myResp === 'DECLINED' && 'sel')}
                          disabled={rsvpMut.isPending}
                          onClick={() => handleRsvp('decline')}
                          title={t(
                            'calendar.drawer.rsvp.declineTitle',
                            '拒绝邀请 — 发 iTIP REPLY (PARTSTAT=DECLINED) 给组织者'
                          )}
                        >
                          {rsvpMut.isPending && rsvpMut.variables === 'decline' && (
                            <Loader2 size={13} strokeWidth={2} className="animate-spin" />
                          )}
                          {t('calendar.drawer.rsvp.decline', '拒绝')}
                        </button>
                      </div>
                      <div className="owner-ops-row secondary">
                        <button
                          type="button"
                          className="btn-op"
                          disabled
                          title={t('calendar.drawer.ops.ownerOnly', '只能由组织者修改')}
                        >
                          <Pencil size={13} strokeWidth={2} />
                          {t('calendar.drawer.ops.edit', '编辑')}
                        </button>
                        <button
                          type="button"
                          className="btn-op"
                          disabled
                          title={t('calendar.drawer.ops.ownerOnly', '只能由组织者修改')}
                        >
                          <Trash2 size={13} strokeWidth={2} />
                          {t('calendar.drawer.ops.delete', '删除')}
                        </button>
                      </div>
                      <div className="ops-note">
                        <Lock size={11} strokeWidth={2} />
                        {t('calendar.drawer.ops.ownerOnly', '只能由组织者修改')}
                      </div>
                    </>
                  )}

              <div className="fm">
                UID: {occurrence.ical_uid}
                <br />
                {t('calendar.drawer.sourceLabel', '源')}: {occurrence.source}
                {occurrence.is_recurrence_instance &&
                  ' · ' + t('calendar.drawer.rruleInstance', 'RRULE 实例')}
              </div>
            </div>
          </>
        )}
      </Drawer>

      {/* Phase 2.3 — edit modal (occurrence 预填 = edit 语义) */}
      <EventFormModal
        open={editModalOpen}
        onClose={() => setEditModalOpen(false)}
        occurrence={editModalOpen ? occurrence : null}
      />

      {/* 阶段1·1.5 (F16/D1) — RSVP 确认卡, 收敛进 RsvpConfirmDialog 共享组件
          (与 MeetingInviteCard 同款). titleId 保持 e2e (calendar-roundtrip.spec.ts)
          依赖的 "cal-rsvp-confirm-title" 不变. */}
      <RsvpConfirmDialog
        open={rsvpDialogOpen}
        pendingResponse={pendingRsvp}
        eventSummary={occurrence?.summary}
        organizer={normalizeEmail(occurrence?.organizer) || null}
        onCancel={() => setRsvpDialogOpen(false)}
        onConfirm={() => {
          if (!pendingRsvp) return
          setRsvpDialogOpen(false)
          rsvpMut.mutate(pendingRsvp)
        }}
        confirmPending={rsvpMut.isPending}
        titleId="cal-rsvp-confirm-title"
      />
    </>
  )
}
