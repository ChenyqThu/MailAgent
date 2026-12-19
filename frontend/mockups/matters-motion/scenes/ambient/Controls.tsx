// 场景控制：在场状态、触发来事、当前这一行送达表的读数；
// 桌面下方：待送达的卡和事件记录。

import { AnimatePresence, motion } from 'motion/react'
import { BellRing, Hourglass, Play, RotateCcw, Sun } from 'lucide-react'

import { cn } from '@shared/lib/cn'

import { useFocusStage, useLabMotion } from '../../lab'
import { CountSwap } from '../rhythm/exports'
import { OUTCOMES, PRESENCES, URGENCIES, type Presence, type Urgency } from '../rhythm/delivery'
import type { AmbientView } from './hooks'
import { MAX_TASKS, type AmbientHub } from './hub'
import { knobs } from './tokens'
import { useKnobs } from '../../lab'

function Btn({
  children,
  onClick,
  disabled,
  action,
  title
}: {
  children: React.ReactNode
  onClick(): void
  disabled?: boolean
  action: string
  title?: string
}): React.JSX.Element {
  const focusStage = useFocusStage()
  return (
    <button
      type="button"
      className="lab-btn disabled:cursor-not-allowed disabled:opacity-40"
      data-action={action}
      disabled={disabled}
      title={title}
      onClick={() => {
        onClick()
        focusStage()
      }}
    >
      {children}
    </button>
  )
}

export function Controls({ hub, view }: { hub: AmbientHub; view: AmbientView }): React.JSX.Element {
  const k = useKnobs(knobs)
  const focusStage = useFocusStage()
  const { presence, held, used, lastDelivery } = view.hub
  const taskFull = view.hub.taskSpecs.length >= MAX_TASKS
  const waitingPause = held.some((h) => h.when === 'pause')
  return (
    <section className="mb-3" aria-label="场景控制" data-controls="">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="text-micro text-ink-fg-3">在场状态</span>
        <div role="radiogroup" aria-label="在场状态" className="lab-seg">
          {PRESENCES.map((p) => (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={presence === p.id}
              data-presence={p.id}
              onClick={() => {
                hub.setPresence(p.id)
                focusStage()
              }}
              className={cn('lab-seg-item', presence === p.id && 'lab-seg-item-on')}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Btn action="trigger-now" onClick={() => hub.trigger('now')}>
          <BellRing size={12} />
          来一件等不了的事
        </Btn>
        <Btn action="trigger-today" onClick={() => hub.trigger('today')}>
          <Sun size={12} />
          来一件今天内的事
        </Btn>
        <Btn action="trigger-later" onClick={() => hub.trigger('later')}>
          <Hourglass size={12} />
          来一件可以等的事
        </Btn>
        <Btn
          action="start-task"
          disabled={taskFull}
          title={taskFull ? `同时最多 ${MAX_TASKS} 个任务` : undefined}
          onClick={() => hub.startTask()}
        >
          <Play size={12} />
          开始一个任务
        </Btn>
        <Btn
          action="pause"
          disabled={!waitingPause}
          title={waitingPause ? undefined : '专注或会议中，有今天内的事在等停顿时可用'}
          onClick={() => hub.flushPause()}
        >
          出现停顿
        </Btn>
        <span className="ml-auto" />
        <Btn action="reset" onClick={hub.reset}>
          <RotateCcw size={12} />
          重置
        </Btn>
      </div>

      <DeliveryReadout presence={presence} used={used} budget={k.budget} last={lastDelivery} />
    </section>
  )
}

/** 当前在场状态下，三种紧急程度各会怎样送达（送达表的一列） */
function DeliveryReadout({
  presence,
  used,
  budget,
  last
}: {
  presence: Presence
  used: number
  budget: number
  last: string | null
}): React.JSX.Element {
  return (
    <div className="mt-2.5" data-readout="">
      <div className="grid grid-cols-3 gap-1.5">
        {URGENCIES.map((u) => (
          <div
            key={u.id}
            className="rounded-[var(--r-ctl)] border border-ink-border/50 px-2.5 py-1.5"
            data-readout-cell={u.id}
          >
            <p className="text-micro text-ink-fg-3">
              {u.label} · {PRESENCES.find((p) => p.id === presence)!.label}
            </p>
            <p className="mt-0.5 text-meta text-ink-fg">
              {OUTCOMES[u.id as Urgency][presence].text}
            </p>
          </div>
        ))}
      </div>
      <p className="mt-1.5 flex items-center gap-1 text-micro text-ink-fg-3">
        今日主动通知
        <span className="font-medium text-ink-fg-1">
          <CountSwap value={used} /> / {budget}
        </span>
        <span className="mx-1">·</span>
        <span className="min-w-0 truncate" data-last-delivery="">
          {last ? `最近一次：${last}` : '还没有来事'}
        </span>
      </p>
    </div>
  )
}

const URGENCY_CHIP: Record<Urgency, string> = {
  now: '等不了',
  today: '今天内',
  later: '可以等'
}

export function Ledger({ hub, view }: { hub: AmbientHub; view: AmbientView }): React.JSX.Element {
  const m = useLabMotion()
  const held = view.hub.held
  const spring = m.reduced ? m.fade : m.spring('layout')
  const flushable = held.some((h) => h.when !== 'pause' && h.when !== 'after-dnd')
  return (
    <section className="min-w-0 flex-1 basis-[260px]" aria-label="待送达" data-ledger="">
      <div className="mb-2 flex items-center gap-2">
        <h2 className="text-micro font-medium text-ink-fg-3">待送达 · {held.length} 件</h2>
        <button
          type="button"
          className="lab-btn ml-auto !h-6 disabled:opacity-40"
          disabled={!flushable}
          data-action="flush"
          onClick={hub.flushBriefing}
          title="并入简报或查看的事，到了时间就放进队列"
        >
          到了下一次简报或查看
        </button>
      </div>
      <ul className="space-y-1.5">
        <AnimatePresence initial={false}>
          {held.map((h) => (
            <motion.li
              key={h.id}
              layout={m.reduced ? false : 'position'}
              initial={{ opacity: 0, y: m.reduced ? 0 : 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, transition: m.fade }}
              transition={spring}
              className="rounded-[var(--r-ctl)] border border-ink-border/50 px-2.5 py-1.5 text-meta"
              data-held={h.when}
            >
              <p className="truncate text-ink-fg">{h.card.question}</p>
              <p className="mt-0.5 text-micro text-ink-fg-3">
                {URGENCY_CHIP[h.urgency]} · {h.reason}
              </p>
            </motion.li>
          ))}
        </AnimatePresence>
        {held.length === 0 ? (
          <li className="text-meta text-ink-fg-3">
            没有待送达的事。免打扰、专注期间来的事会先停在这里。
          </li>
        ) : null}
      </ul>
    </section>
  )
}

export function EventLog({ view }: { view: AmbientView }): React.JSX.Element {
  const m = useLabMotion()
  const lines = view.hub.log
  return (
    <section className="min-w-0 flex-1 basis-[300px]" aria-label="事件记录" data-ambient-log="">
      <h2 className="mb-2 text-micro font-medium text-ink-fg-3">事件记录 · 最新在上</h2>
      <ol className="max-h-[200px] space-y-1 overflow-y-auto pr-1">
        <AnimatePresence initial={false}>
          {lines.slice(0, 12).map((l) => (
            <motion.li
              key={l.id}
              layout={m.reduced ? false : 'position'}
              initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={m.reduced ? m.fade : m.spring('layout')}
              className="flex gap-2 text-meta leading-5"
            >
              <span className="shrink-0 font-mono text-micro leading-5 text-ink-fg-3">
                {l.time}
              </span>
              <span
                className={cn(
                  'min-w-0',
                  l.tone === 'warn'
                    ? 'text-coral'
                    : l.tone === 'ok'
                      ? 'text-ink-fg'
                      : l.tone === 'muted'
                        ? 'text-ink-fg-3'
                        : 'text-ink-fg-1'
                )}
              >
                {l.text}
              </span>
            </motion.li>
          ))}
        </AnimatePresence>
        {lines.length === 0 ? (
          <li className="text-meta text-ink-fg-3">还没有操作。点上面的按钮来一件事。</li>
        ) : null}
      </ol>
    </section>
  )
}
