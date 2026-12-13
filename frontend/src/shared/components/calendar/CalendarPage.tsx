// 视觉复刻 mockup-calendar.html §recurring (2026-05-23) —
// Sprint 6 老的"运维型表格"视图, 改用 .rec-table / .rec-title /
// .mono-num class. Toolbar 已接管标题, 这里只留范围 chip + 扫描按钮 + 表.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Calendar as CalendarIcon, RefreshCw } from 'lucide-react'

import type { RecurringInviteItem } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { cn } from '@shared/lib/cn'
import { capReason } from '@shared/lib/caps'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { SkeletonRow } from '@shared/components/feedback/LoadingSkeleton'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { toastSuccess } from '@shared/state/toast'
import { CalendarQueryError } from './CalendarQueryError'
import { calendarCapabilities } from './lib/capabilities'
import { describeRRule } from './lib/rruleSummary'

const caps = calendarCapabilities()

const RANGES = [
  { key: 'days30', offsetDays: 30 },
  { key: 'days90', offsetDays: 90 },
  { key: 'halfYear', offsetDays: 180 },
  { key: 'oneYear', offsetDays: 365 }
] as const

function offsetIsoDate(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() - days)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function fmtIso(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

interface ReplayTarget {
  icalUid: string
  title: string
}

interface RowProps {
  item: RecurringInviteItem
  onReplay: (target: ReplayTarget) => void
  pending: boolean
}

function Row({ item, onReplay, pending }: RowProps): React.ReactElement {
  const { t } = useTranslation()
  // 同步基于 calendar_event 行, 任何 source 都可; 没有 ical_uid 的旧 row 认不出是哪一场。
  const canReplay = !!item.ical_uid
  return (
    <tr>
      <td>
        <span className="rec-title" title={item.subject ?? ''}>
          {item.subject ?? '—'}
        </span>
      </td>
      <td className="font-mono text-[12px] text-ink-fg-2" title={item.organizer ?? ''}>
        {item.organizer ?? '—'}
      </td>
      <td>
        {item.rrule ? (
          <span title={item.rrule}>{describeRRule(item.rrule, t)}</span>
        ) : (
          <span className="empty-field">—</span>
        )}
      </td>
      <td className="mono-num">{fmtIso(item.first_occurrence)}</td>
      <td className="mono-num">{fmtIso(item.last_occurrence)}</td>
      <td className="mono-num">{item.occurrence_count ?? '—'}</td>
      <td className="text-right">
        {!caps.replay ? (
          // 阶段 3 (#11) — caps.replay 门控 (HttpApi eventReplay 已接通, 两端 true).
          <span className="empty-field">—</span>
        ) : canReplay ? (
          <HoverTip
            asChild
            text={t('calendar.recurring.replayTitle', '把这个周期会议重新写入 Notion')}
          >
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                onReplay({
                  icalUid: item.ical_uid,
                  title: item.subject || t('calendar.shared.untitled', '未命名日程')
                })
              }
              className={cn(
                'inline-flex items-center gap-1 text-[12px] cursor-pointer',
                'text-coral hover:underline',
                'disabled:opacity-60 disabled:cursor-wait disabled:no-underline'
              )}
            >
              {pending && <RefreshCw size={11} strokeWidth={2} className="animate-spin" />}
              {t('calendar.replay', '写入 Notion')}
            </button>
          </HoverTip>
        ) : (
          <span
            className="text-ink-fg-3 text-[12px]"
            title={t('calendar.recurring.replayNoUid', '这个会议缺少唯一标识，没法写入 Notion')}
          >
            {t('calendar.replay', '写入 Notion')}
          </span>
        )}
      </td>
    </tr>
  )
}

export function CalendarPage(): React.ReactElement {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const qc = useQueryClient()
  const [days, setDays] = useState(90)
  const [pending, setPending] = useState<Set<string>>(new Set())

  const since = offsetIsoDate(days)
  // Phase 1.5 (706788d) 之后 discover_recurring 改读 SQLite calendar_event ~0.5s,
  // 不再 davmail 慢路径; 改主动 fetch. [扫描] 按钮保留作强制 refresh / 急刷.
  const listQ = useQuery({
    queryKey: qk.calendar.recurringSince(since),
    queryFn: () => mailApi.calendar.recurringDiscover({ since }),
    staleTime: 5 * 60_000, // 5min cache, recurring 列表变化慢
    refetchOnWindowFocus: false, // 不靠 focus 刷
    refetchOnMount: 'always', // 切到 recurring tab 主动刷
    enabled: caps.discover
  })

  const replayMut = useMutation({
    mutationFn: ({ icalUid }: ReplayTarget) => mailApi.calendar.eventReplay({ icalUid }),
    onMutate: ({ icalUid }) => setPending((s) => new Set(s).add(icalUid)),
    onSuccess: (_d, { title }) => {
      toastSuccess(t('calendar.replayOk', '已把「{title}」重新写入 Notion', { title }))
      void qc.invalidateQueries({ queryKey: qk.calendar.recurring() })
    },
    onError: (error: unknown, target) => {
      toastFailure({
        title: t('calendar.replayFail', '没能把「{title}」写入 Notion', { title: target.title }),
        error,
        t,
        action: { label: t('common.retry', '重试'), onClick: () => replayMut.mutate(target) }
      })
    },
    onSettled: (_d, _e, { icalUid }) => {
      setPending((prev) => {
        const next = new Set(prev)
        next.delete(icalUid)
        return next
      })
    }
  })

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* mockup §recurring 顶部 row: range chips (.view-chip 复用 toolbar
          视觉规范) + ml-auto 扫描按钮 (.today-btn 灰底 + svg). 删去之前的
          'since {date}' 标签 (mockup 没有, 跟扫描动作信息冗余). */}
      <div className="flex items-center gap-2 px-4 pt-3 pb-2 shrink-0">
        <div className="flex items-center gap-0.5 p-0.5 rounded-lg bg-ink-2/40 border border-ink-border/50">
          {RANGES.map((r) => {
            const label = t(`calendar.recurring.range.${r.key}`)
            return (
              <HoverTip
                key={r.offsetDays}
                asChild
                text={t('calendar.recurring.scanRangeTitle', '列出最近 {range} 的周期会议', {
                  range: label
                })}
              >
                <button
                  type="button"
                  onClick={() => setDays(r.offsetDays)}
                  className={cn('view-chip', r.offsetDays === days && 'is-active')}
                >
                  {label}
                </button>
              </HoverTip>
            )
          })}
        </div>
        {/* 阶段 3 (#11) — caps.discover 门控: recurringDiscover 在 HttpApi 仍是
            stub (legacy Notion-mirror 运维面), web 下继续隐藏扫描按钮. */}
        {caps.discover && (
          <HoverTip
            asChild
            text={t('calendar.recurring.scanTitle', '重新读取周期会议列表')}
          >
            <button
              type="button"
              onClick={() => {
                if (!listQ.isFetching) void listQ.refetch()
              }}
              aria-disabled={listQ.isFetching || undefined}
              aria-busy={listQ.isFetching || undefined}
              className="today-btn ml-auto"
            >
              <RefreshCw
                size={13}
                strokeWidth={2}
                className={cn(listQ.isFetching && 'animate-spin')}
              />
              {listQ.isFetching
                ? t('calendar.recurring.scanning', '扫描中…')
                : t('calendar.recurring.scan', '扫描')}
            </button>
          </HoverTip>
        )}
      </div>

      {/* table — sticky header via .rec-table th CSS */}
      <div className="flex-1 min-h-0 overflow-auto scrollbar-thin">
        {!caps.discover ? (
          // 网页版读不到周期会议列表（接口只在桌面端有）：说清楚，不显示成「加载失败」。
          <EmptyState
            icon={<CalendarIcon size={20} strokeWidth={1.75} className="text-ink-fg-3" />}
            title={capReason('calendarDiscover', t) ?? ''}
          />
        ) : listQ.isFetching && !listQ.data ? (
          // 首次挂载 fetch 中 — skeleton 占位; 已有 data 的后台 refetch 不闪屏
          <div className="p-3">
            <SkeletonRow />
            <SkeletonRow />
            <SkeletonRow />
          </div>
        ) : listQ.isError && (!listQ.data || listQ.data.length === 0) ? (
          // F21 — query reject 不再伪装成「未发现周期会议」假空态 (远程 web
          // stub 接口下 100% 触发); 仅在无可显示数据时换错误屏.
          <CalendarQueryError onRetry={() => void listQ.refetch()} error={listQ.error} />
        ) : !listQ.data || listQ.data.length === 0 ? (
          <EmptyState
            icon={<CalendarIcon size={20} strokeWidth={1.75} className="text-ink-fg-3" />}
            title={t('calendar.empty.recurring', '未发现周期会议')}
            hint={t('calendar.emptyHint', '换个时间范围试试，或点「扫描」重新读取。')}
          />
        ) : (
          <table className="rec-table">
            <thead>
              <tr>
                <th>{t('calendar.col.subject')}</th>
                <th>{t('calendar.col.organizer')}</th>
                <th>{t('calendar.col.rrule')}</th>
                <th>{t('calendar.col.firstOccur')}</th>
                <th>{t('calendar.col.lastOccur')}</th>
                <th>{t('calendar.col.count')}</th>
                <th className="text-right">{t('calendar.col.action')}</th>
              </tr>
            </thead>
            <tbody>
              {listQ.data.map((item) => (
                <Row
                  key={item.ical_uid || `${item.organizer}-${item.rrule}`}
                  item={item}
                  onReplay={replayMut.mutate}
                  pending={pending.has(item.ical_uid)}
                />
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
