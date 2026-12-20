// 「今天其余的会议和截止」。会议的准备情况取自晨报；两个截止跟着页面状态走：
// 17:00 回复林若溪 ← 牌堆里那张发送卡（发出后打勾）；18:00 评审材料定稿 ← 「准备周四的方案评审」这件任务。

import { CalendarClock, Check, Flag } from 'lucide-react'

import { SwapLine } from '@shared/agent-activity'
import { cn } from '@shared/lib/cn'

import { AGENDA, type AgendaItem } from './data'
import { type DeadlineState, matterTitle } from './store'

const PREP: Record<NonNullable<AgendaItem['prepState']>, { text: string; tone: string }> = {
  ready: { text: '已准备', tone: 'bg-ok/12 text-ok' },
  preparing: { text: '准备中', tone: 'bg-warn/12 text-warn' },
  missing: { text: '缺材料', tone: 'bg-fail/12 text-fail' }
}

function deadlineLine(
  id: string,
  s: DeadlineState
): { text: string; done: boolean; strong: boolean } {
  if (id === 'dl-lin') {
    switch (s) {
      case 'done':
        return { text: '已发送', done: true, strong: false }
      case 'declined':
        return { text: '决定不发', done: true, strong: false }
      default:
        return { text: '草稿等我确认 · 在「需要我」里', done: false, strong: true }
    }
  }
  switch (s) {
    case 'working':
      return { text: '助手在准备', done: false, strong: false }
    case 'review':
      return { text: '材料已备好，等我看', done: false, strong: true }
    case 'done':
      return { text: '已定稿', done: true, strong: false }
    default:
      return { text: '还没开始', done: false, strong: false }
  }
}

export function AgendaSection({
  deadlines,
  onOpenDeadline
}: {
  deadlines: Record<string, DeadlineState>
  onOpenDeadline(item: AgendaItem): void
}): React.JSX.Element {
  return (
    <section aria-label="今天其余的会议和截止" data-section="agenda" className="td-section">
      <h2 className="mb-2 flex h-7 items-center text-aux font-medium text-ink-fg">
        今天其余的会议和截止
      </h2>
      <ul className="space-y-0.5">
        {AGENDA.map((item) => {
          const matter = item.matterId ? matterTitle(item.matterId) : ''
          if (item.kind === 'meeting') {
            const prep = PREP[item.prepState ?? 'ready']
            return (
              <li
                key={item.id}
                className="flex h-9 items-center gap-2.5 px-2"
                data-agenda={item.id}
              >
                <span className="w-10 shrink-0 font-mono text-meta tabular-nums text-ink-fg-2">
                  {item.time}
                </span>
                <CalendarClock size={14} className="shrink-0 text-ink-fg-3" aria-hidden />
                <span className="min-w-0 shrink truncate text-meta text-ink-fg">{item.title}</span>
                <span className="min-w-0 flex-1 truncate text-micro text-ink-fg-3">
                  {item.prep}
                </span>
                <span
                  className={cn(
                    'shrink-0 rounded-[var(--r-ctl)] px-1.5 py-0.5 text-micro',
                    prep.tone
                  )}
                >
                  {prep.text}
                </span>
              </li>
            )
          }
          const st = deadlines[item.id] ?? 'open'
          const line = deadlineLine(item.id, st)
          return (
            <li key={item.id} data-agenda={item.id} data-deadline-state={st}>
              <button
                type="button"
                onClick={() => onOpenDeadline(item)}
                className="flex h-9 w-full items-center gap-2.5 rounded-[var(--r-row)] px-2 text-left transition-colors hover:bg-ink-fg/5"
              >
                <span className="w-10 shrink-0 font-mono text-meta tabular-nums text-ink-fg-2">
                  {item.time}
                </span>
                <span className="grid w-[14px] shrink-0 place-items-center">
                  {line.done ? (
                    <Check size={14} className="text-ok" aria-hidden />
                  ) : (
                    <Flag size={13} className="text-coral" aria-hidden />
                  )}
                </span>
                <span
                  className={cn(
                    'min-w-0 shrink truncate text-meta',
                    line.done ? 'text-ink-fg-2' : 'text-ink-fg'
                  )}
                >
                  截止 · {item.title}
                </span>
                <span className="shrink-0 text-micro text-ink-fg-3">{matter}</span>
                <SwapLine
                  text={line.text}
                  tone={line.strong ? 'strong' : 'default'}
                  align="right"
                  textClassName="text-micro"
                  className="min-w-0 flex-1 pr-1.5"
                />
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
