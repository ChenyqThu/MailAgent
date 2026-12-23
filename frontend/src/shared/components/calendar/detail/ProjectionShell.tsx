// task 08-27 P4d —— matter / agent 两个投影形态共用的详情外壳。
//
// 与 mail 形态共用侧栏、DetailHeader 和 MetaRow，差三处：
//   ① 标题上面那行带一个来源色的圆点（--cal-src-matter / --cal-src-agent），与月/周/日
//      视图里的圆点同色；
//   ② 操作只有一个「去源头」按钮 —— 投影**不给编辑与删除**，为什么写在按钮下面那行，
//      否则用户找不到删除会当成 bug；
//   ③ 时间行的标签随源变（截止时间 / 计划时刻），值恒是一个时间点（投影没有跨度）。
// 「去源头」同时登记到 ⌘K。

import { useTranslation } from 'react-i18next'

import type { AgendaEntry } from '@shared/api/types'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import { ArrowUpRight } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Disclosure } from '@shared/components/ui/Disclosure'
import { HoverTip } from '@shared/components/ui/HoverTip'

import { DetailHeader } from './DetailHeader'
import { MetaGroup, MetaRow } from './MetaRow'
import { momentText } from '../lib/format'

function sourceVar(entry: AgendaEntry): string {
  return entry.source === 'agent' ? '--cal-src-agent' : '--cal-src-matter'
}

interface ProjectionShellProps {
  entry: AgendaEntry
  onClose: () => void
  /** 角色徽标：这条是哪一类投影（事项 / Agent 排程）。 */
  roleLabel: string
  /** 时间行的标签（截止时间 / 计划时刻）。 */
  timeLabel: string
  /** 「它是投影，改要去源头」那一句。 */
  note: string
  jumpLabel: string
  jumpTitle: string
  onJump: () => void
  /** 时间行之后的主体行。 */
  children: React.ReactNode
}

export function ProjectionShell({
  entry,
  onClose,
  roleLabel,
  timeLabel,
  note,
  jumpLabel,
  jumpTitle,
  onJump,
  children
}: ProjectionShellProps): React.ReactElement {
  const { t } = useTranslation()
  useRegisterPaletteCommands(
    'calendar-event',
    [
      {
        id: 'jump',
        label: jumpLabel,
        keywords: [entry.source === 'agent' ? 'open agent' : 'open matter', jumpTitle],
        icon: ArrowUpRight,
        run: onJump
      }
    ],
    {
      title: t('calendar.drawer.palette.title', '这场日程 · {title}', {
        title: entry.title || t('calendar.shared.untitled', '未命名日程')
      })
    }
  )
  return (
    <>
      <DetailHeader
        role={
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden
              data-src={entry.source}
              className="size-1.5 rounded-full"
              style={{ background: `rgb(var(${sourceVar(entry)}))` }}
            />
            {roleLabel}
          </span>
        }
        title={entry.title}
        onClose={onClose}
      />

      <div data-detail-body className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <MetaGroup>
          <MetaRow label={timeLabel}>
            <span className="tabular-nums text-ink-fg">{momentText(t, entry.startIso)}</span>
          </MetaRow>
          {children}
        </MetaGroup>

        <HoverTip asChild text={jumpTitle}>
          <Button type="button" variant="secondary" size="sm" onClick={onJump}>
            <ArrowUpRight />
            {jumpLabel}
          </Button>
        </HoverTip>
        <p className="mb-5 mt-2 text-aux text-ink-fg-2">{note}</p>

        <Disclosure title={t('calendar.drawer.techDetails', '技术详情')}>
          <div className="break-all text-aux text-ink-fg-2">
            {t('calendar.drawer.sourceLabel', '来源')}: {entry.source}
            <br />
            ID: <span className="font-mono text-meta">{entry.id}</span>
          </div>
        </Disclosure>
      </div>
    </>
  )
}
