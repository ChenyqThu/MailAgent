// 「日历」域的二级栏 —— 分组日历树（task 08-27 dogfood 轮 2）。
//
// owner 反馈定形：左侧条 = 分组呈现的日历，可整组勾选，组内每个 agent / 每个事项
// 也各占一条可单独勾选。三组：邮箱日历 / 事项日历 / Agent 日历。
//
// 小月历（`.mm-*` 网格）随本批退役 —— 跳日期只留工具条 ‹ › / 「今天」一处
// （日视图内的重复小月历刚在日/周重做批删掉，理由链一致）。calendar-focus 的
// 正向腿（会议卡「在日历中查看」→ 定位）不依赖小月历，原样保留在 MeetingInviteCard
// 与 CalendarLayout。
//
// 成员来源：
//   - 邮箱 = `useCalendarNames()`（全部 calendar 名，与窗口无关：这个月没日程的
//     日历也是一个真实的日历，得能勾）；
//   - 事项 / Agent = 当前**月窗口** agenda 数据聚合（`matterId` / `agentId` 去重，
//     行动项归其父事项）。刻意固定用月窗口而不跟随日/周视图 —— 换成跟随的话，
//     日视图下翻一天树就整列换一批，勾选面会跳。窗口与月视图一致 ⇒ 命中同一份
//     react-query 缓存，零额外请求。
//
// 树只读**未过滤**的 agenda（不传 sources / excluded）：勾掉的那条必须留在树上，
// 否则取消勾选后就再也点不回来了。
//
// 树在上面自己滚动，最下面两行小字（日程数、上次同步）固定不动：CalendarSourceFooter。

import { useTranslation } from 'react-i18next'

import type { AgendaSource } from '@shared/api/types'
import { Check, Minus } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { cn } from '@shared/lib/cn'
import { useQueryView, type QueryView } from '@shared/hooks/useQueryView'
import { useCalendarView } from '@shared/state/calendar-view'

import { CalendarSourceFooter } from './CalendarSourceFooter'
import { addDays, startOfMonth, startOfWeek, useCalendarNames } from './hooks/useCalendarEvents'
import { useCalendarAgenda } from './hooks/useCalendarAgenda'
import { MONTH_WEEK_COUNT } from './lib/monthGrid'
import {
  aggregateSourceMembers,
  groupCheckState,
  type CalendarSourceMember,
  type GroupCheckState
} from './lib/sourceTree'

const SOURCE_ORDER: readonly AgendaSource[] = ['mail', 'matter', 'agent']

function SourceGroup({
  source,
  label,
  hint,
  emptyText,
  members,
  loading,
  onRetry
}: {
  source: AgendaSource
  label: string
  hint: string
  emptyText: string
  members: CalendarSourceMember[]
  /** 还没读到：不能先显示空态。 */
  loading: boolean
  /** 读失败时就地重读这一组。 */
  onRetry?: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const on = useCalendarView((s) => s.sources[source])
  const excluded = useCalendarView((s) => s.excluded[source])
  const setGroupAll = useCalendarView((s) => s.setGroupAll)
  const toggleMember = useCalendarView((s) => s.toggleMember)

  const memberIds = members.map((m) => m.id)
  const excludedHere = memberIds.filter((id) => excluded.has(id)).length
  const state: GroupCheckState = groupCheckState(on, excludedHere, members.length)

  return (
    <div className="cal-srcgroup">
      <Button
        type="button"
        variant="ghost"
        role="checkbox"
        aria-checked={state === 'mixed' ? 'mixed' : state === 'on'}
        className={cn('cal-src-row is-group', state === 'off' && 'is-off')}
        onClick={() => setGroupAll(source, state !== 'on')}
      >
        <span className="cal-src-check" data-src={source} aria-hidden>
          {state === 'on' && <Check strokeWidth={3} className="!size-3" />}
          {state === 'mixed' && <Minus strokeWidth={3} className="!size-3" />}
        </span>
        <span className="min-w-0">
          <span className="cal-src-label">{label}</span>
          <span className="cal-src-hint">{hint}</span>
        </span>
      </Button>

      {loading ? (
        <div className="cal-src-empty" aria-busy="true">
          {t('calendar.sources.loading', '正在读取…')}
        </div>
      ) : members.length === 0 ? (
        <div className="cal-src-empty">
          {emptyText}
          {onRetry && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="ml-1 h-6 px-1.5"
              onClick={onRetry}
            >
              {t('common.reload', '重新加载')}
            </Button>
          )}
        </div>
      ) : (
        members.map((m) => {
          const checked = on && !excluded.has(m.id)
          return (
            <Button
              key={m.id}
              type="button"
              variant="ghost"
              role="checkbox"
              aria-checked={checked}
              className={cn('cal-src-row is-member', !checked && 'is-off')}
              onClick={() => toggleMember(source, m.id, memberIds)}
              title={m.label}
            >
              <span className="cal-src-check" data-src={source} aria-hidden>
                {checked && <Check strokeWidth={3} className="!size-3" />}
              </span>
              <span className="cal-src-label">{m.label}</span>
            </Button>
          )
        })
      )}
    </div>
  )
}

export function CalendarSourcePanel(): React.ReactElement {
  const { t, i18n } = useTranslation()
  const currentDate = useCalendarView((s) => s.currentDate)

  // 成员聚合窗口 = 当前月网格（与 MonthView 同一算法 ⇒ 同 queryKey ⇒ 同缓存）。
  const gridStart = startOfWeek(startOfMonth(currentDate))
  const gridEnd = addDays(gridStart, MONTH_WEEK_COUNT * 7)
  const agenda = useCalendarAgenda({
    fromIso: gridStart.toISOString(),
    toIso: gridEnd.toISOString()
  })
  const names = useCalendarNames()
  const namesView = useQueryView(names)
  const agendaView = useQueryView(agenda)
  // 还在读、读失败时成员列表是空的，但都不能说成「没有」。
  const viewOf: Record<AgendaSource, QueryView<unknown>> = {
    mail: namesView,
    matter: agendaView,
    agent: agendaView
  }
  const failed = (s: AgendaSource): boolean => viewOf[s].status === 'error'

  const all = 'data' in agendaView ? agendaView.data : []
  const membersOf: Record<AgendaSource, CalendarSourceMember[]> = {
    mail: ('data' in namesView ? namesView.data : []).map((name) => ({ id: name, label: name })),
    matter: aggregateSourceMembers(all, 'matter'),
    agent: aggregateSourceMembers(all, 'agent')
  }

  const LABELS: Record<AgendaSource, string> = {
    mail: t('calendar.sources.mail', '邮箱日历'),
    matter: t('calendar.sources.matter', '事项日历'),
    agent: t('calendar.sources.agent', 'Agent 日历')
  }
  const HINTS: Record<AgendaSource, string> = {
    mail: t('calendar.sources.mailHint', '各账户 + 团队共享'),
    matter: t('calendar.sources.matterHint', '截止日 + 行动项排期'),
    agent: t('calendar.sources.agentHint', 'Agent 排程')
  }
  // 空态说清为什么空（是「没有」还是「这个月没有」），不是一句「暂无」。成员按正在看的那个月取，
  // 翻到别的月份时写出是哪个月，不说「本月」。
  const month = { monthName: currentDate.toLocaleDateString(i18n.language, { month: 'long' }) }
  const EMPTY: Record<AgendaSource, string> = {
    mail: t('calendar.sources.emptyMail', '还没有同步到任何邮箱日历'),
    matter: t('calendar.sources.emptyMatter', '{monthName}没有事项排期', month),
    agent: t('calendar.sources.emptyAgent', '{monthName}没有 Agent 排程', month)
  }

  return (
    <>
      <div
        className="cal-srctree flex-1 overflow-y-auto scrollbar-thin px-2 pt-1.5 pb-2"
        role="group"
        aria-label={t('calendar.sources.legend', '日历源')}
        data-calendar-sources
      >
        {SOURCE_ORDER.map((s) => (
          <SourceGroup
            key={s}
            source={s}
            label={LABELS[s]}
            hint={HINTS[s]}
            emptyText={failed(s) ? t('calendar.sources.loadFailed', '没能读取') : EMPTY[s]}
            members={membersOf[s]}
            loading={viewOf[s].status === 'pending'}
            onRetry={failed(s) ? (s === 'mail' ? names.refetch : agenda.refetch) : undefined}
          />
        ))}
      </div>
      <CalendarSourceFooter />
    </>
  )
}
