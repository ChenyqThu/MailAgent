// 三处上下文示例：页面顶部、任务行、菜单栏。三处都跟着演练区的状态走；
// 为了遵守「同一时刻全页最多一处循环」，只有持有循环的那一处在动，点哪一处就交给哪一处。

import { Moon } from 'lucide-react'
import { BatteryFull, Wifi } from 'lucide-react'

import { AssistantMark, MarkLabel, type AssistantState } from '@shared/agent-activity'
import { cn } from '@shared/lib/cn'

import { assistantLabel } from '../../parts/AssistantMark'
import { TrayGlyph, trayStateFor } from '../../parts/TrayGlyph'
import type { DemoState } from './Drill'
import { type LoopOwner, useLoopOwner } from './shared'

function OwnerFrame({
  id,
  className,
  children
}: {
  id: LoopOwner
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  const { owner, setOwner } = useLoopOwner()
  return (
    <div
      onPointerDown={() => setOwner(id)}
      className={cn(
        'mk-panel rounded-[var(--r-card)] border border-ink-border/50',
        owner === id && 'mk-owner',
        className
      )}
    >
      {children}
    </div>
  )
}

/** 页面顶部：「今天」页的头部，标记 32 px 带文案和计数 */
export function PageTop({ cur, detail, count }: DemoState): React.JSX.Element {
  const { owner } = useLoopOwner()
  return (
    <OwnerFrame id="top" className="px-4 py-3.5">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-lead font-semibold text-ink-fg">今天</h3>
          <p className="mt-0.5 text-micro text-ink-fg-3">周四 · 12 月 19 日</p>
        </div>
        <div data-ctx-top="">
          <AssistantMark
            state={cur}
            size={32}
            label={assistantLabel(cur, { count, detail })}
            count={cur === 'waiting' ? count : undefined}
            still={owner !== 'top'}
            autoRest
          />
        </div>
      </div>
    </OwnerFrame>
  )
}

interface RowDef {
  title: string
  /** 固定状态；缺省跟着演练区 */
  fixed?: { state: AssistantState; step: string }
}

const ROWS: readonly RowDef[] = [
  { title: '准备周四的方案评审' },
  { title: '供应商合同续签', fixed: { state: 'waiting', step: '按草稿回复采购部吗' } },
  { title: '门店网络升级', fixed: { state: 'resting', step: '没有新进展' } }
]

/** 任务行：16 px 的标记、标题、一行当前步骤 */
export function TaskRows({ cur, detail, count }: DemoState): React.JSX.Element {
  const { owner } = useLoopOwner()
  return (
    <OwnerFrame id="row" className="p-1.5">
      <ul>
        {ROWS.map((row, i) => {
          const state = row.fixed?.state ?? cur
          const step = row.fixed?.step ?? assistantLabel(cur, { count, detail }) ?? '没有在做的步骤'
          return (
            <li
              key={row.title}
              data-ctx-row={i}
              className="flex h-11 items-center gap-3 rounded-[var(--r-row)] px-2.5 hover:bg-ink-2/60"
            >
              <span className="grid w-6 shrink-0 place-items-center">
                <AssistantMark
                  state={state}
                  size={16}
                  still={!(i === 0 && owner === 'row')}
                  autoRest={i === 0}
                />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body text-ink-fg">{row.title}</span>
                <MarkLabel
                  text={step}
                  size={16}
                  tone={state === 'error' ? 'fail' : state === 'waiting' ? 'strong' : 'normal'}
                  className="block"
                />
              </span>
            </li>
          )
        })}
      </ul>
    </OwnerFrame>
  )
}

/** 菜单栏示意条（颜色固定，与 App 主题无关） */
export function MenuBar({
  tone,
  children,
  right,
  bare = false
}: {
  tone: 'dark' | 'light'
  children?: React.ReactNode
  right: React.ReactNode
  /** 只画图标，不画别的菜单栏内容（托盘图标并排比较时用） */
  bare?: boolean
}): React.JSX.Element {
  return (
    <div className="mk-menubar whitespace-nowrap" data-tone={tone}>
      {bare ? null : (
        <>
          <span className="font-medium">MailAgent</span>
          <span className="mk-bar-dim">文件</span>
          <span className="mk-bar-dim">视图</span>
        </>
      )}
      <span className={cn('flex items-center gap-3', bare ? 'mx-auto' : 'ml-auto')}>
        {children}
        <span className="flex items-center gap-3">{right}</span>
        {bare ? null : (
          <>
            <Wifi size={14} className="mk-bar-dim" />
            <BatteryFull size={16} className="mk-bar-dim" />
            <span className="mk-bar-dim tabular-nums">周四 09:41</span>
          </>
        )}
      </span>
    </div>
  )
}

/** 菜单栏：托盘图标跟着状态走，另有一个免打扰开关 */
export function MenuBarContext({
  cur,
  dnd,
  onDnd
}: DemoState & { dnd: boolean; onDnd(v: boolean): void }): React.JSX.Element {
  const { owner } = useLoopOwner()
  const tray = trayStateFor(cur)
  return (
    <OwnerFrame id="menu" className="p-3">
      <div className="space-y-2" data-ctx-menu="">
        {(['dark', 'light'] as const).map((tone) => (
          <MenuBar
            key={tone}
            tone={tone}
            right={<TrayGlyph state={tray} size={18} dnd={dnd} animated={owner === 'menu'} />}
          />
        ))}
      </div>
      <div className="mt-2.5 flex items-center justify-between text-micro text-ink-fg-3">
        <span>跟着演练区的状态走：查看、执行、写稿、卡住为「工作中」，等我、出错为「需要我」</span>
        <button
          type="button"
          aria-pressed={dnd}
          onClick={(e) => {
            e.stopPropagation()
            onDnd(!dnd)
          }}
          className={cn(
            'flex h-6 shrink-0 items-center gap-1 rounded-[var(--r-ctl)] border px-2 text-meta',
            dnd ? 'border-coral/60 text-ink-fg' : 'border-ink-border/60 text-ink-fg-2 hover:bg-ink-2'
          )}
        >
          <Moon size={12} />
          免打扰
        </button>
      </div>
    </OwnerFrame>
  )
}
