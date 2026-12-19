// 第五节：送达表（spec §6.6）。选紧急程度和在场状态，右边示意图显示这条消息会怎样送达；
// 每日打扰预算（默认 6 条）用完以后，本该打扰的消息改为并入下一次简报。

import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Moon, Monitor } from 'lucide-react'

import { cn } from '@shared/lib/cn'

import { useKnobs, useLabMotion } from '../../../lab'
import { AssistantMark } from '../../../parts/AssistantMark'
import { CountSwap } from '../CountSwap'
import {
  OUTCOMES,
  PRESENCES,
  TIMELINE,
  URGENCIES,
  resolveOutcome,
  slotIndex,
  type Outcome,
  type Presence,
  type Urgency,
  type When
} from '../delivery'
import { Section, Well } from '../Section'
import { StaggerItem } from '../Stagger'
import { Chip, PressButton } from '../ui'
import { knobs } from '../tokens'

const WHEN_TEXT: Record<When, string> = {
  now: '立即送达',
  pause: '出现停顿时送达，不打断手头的事',
  'after-dnd': '免打扰一结束就送达',
  'next-check': '日间查看每两到三小时汇总一次',
  'next-briefing': '下一次简报里再看到它',
  morning: '免打扰结束后的晨间简报里再看到它',
  hidden: '屏幕共享期间不显示'
}

interface LogEntry {
  id: number
  urgency: Urgency
  presence: Presence
  outcome: Outcome
  over: boolean
}

const urgencyLabel = (u: Urgency): string => URGENCIES.find((x) => x.id === u)!.label
const presenceLabel = (p: Presence): string => PRESENCES.find((x) => x.id === p)!.label

// ── 示意图 ───────────────────────────────────────────────────────────

function Schematic({
  outcome,
  presence,
  badge
}: {
  outcome: Outcome
  presence: Presence
  badge: number
}): React.JSX.Element {
  const m = useLabMotion()
  const enter = (y: number): { opacity: number; y: number } =>
    m.reduced ? { opacity: 0, y: 0 } : { opacity: 0, y }
  const t = m.reduced ? m.fade : m.spring('panel')
  const slot = slotIndex(outcome.when)
  const hidden = outcome.when === 'hidden'
  const sharing = presence === 'sharing'

  return (
    <div
      data-testid="schematic"
      data-banner={outcome.banner ?? 'none'}
      data-tray={outcome.tray ?? 'none'}
      data-mini={outcome.mini ? 'true' : 'false'}
      data-when={outcome.when}
    >
      <div
        className={cn(
          'relative h-[188px] overflow-hidden rounded-[10px] border bg-ink-2 dark:bg-ink-1',
          sharing ? 'border-fail/70' : 'border-ink-border/60 dark:border-ink-border/40'
        )}
      >
        {/* 菜单栏 */}
        <div className="absolute inset-x-0 top-0 z-10 flex h-[22px] items-center gap-1.5 border-b border-ink-border/40 bg-ink-3/80 px-2 dark:bg-ink-2/80">
          <span className="h-1.5 w-1.5 rounded-full bg-ink-fg-3/60" />
          <span className="h-1.5 w-5 rounded-full bg-ink-fg-3/40" />
          <span className="h-1.5 w-7 rounded-full bg-ink-fg-3/30" />
          <span className="ml-auto flex items-center gap-1.5">
            {sharing ? (
              <span className="flex h-4 items-center gap-1 rounded-full bg-fail/15 px-1.5 text-micro text-fail">
                <Monitor size={10} />
                共享中
              </span>
            ) : null}
            {presence === 'dnd' ? <Moon size={11} className="text-ink-fg-2" /> : null}
            <span className="relative mr-1 grid h-4 w-4 place-items-center" data-testid="tray">
              <AssistantMark
                state={outcome.tray === 'dot' ? 'waiting' : 'resting'}
                size={16}
                className="[--am-cutout:rgb(var(--ink-3))] dark:[--am-cutout:rgb(var(--ink-2))]"
              />
              <AnimatePresence>
                {outcome.tray === 'badge' ? (
                  <motion.span
                    key="badge"
                    initial={m.reduced ? { opacity: 0 } : { opacity: 0, scale: 0.5 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, transition: m.fade }}
                    transition={m.reduced ? m.fade : m.spring('swap')}
                    className="absolute -right-1.5 -top-1 grid h-[13px] min-w-[13px] place-items-center rounded-full bg-coral px-[3px] text-[9px] font-semibold leading-none text-accent-fg"
                  >
                    <CountSwap value={badge} />
                  </motion.span>
                ) : null}
              </AnimatePresence>
            </span>
          </span>
        </div>

        {/* 正在用的窗口 */}
        <div className="absolute inset-x-4 bottom-6 top-[34px] rounded-[6px] border border-ink-border/50 bg-ink-3 dark:border-ink-border/30 dark:bg-ink-2">
          <div className="flex h-5 items-center gap-1 border-b border-ink-border/40 px-2">
            <span className="h-1.5 w-1.5 rounded-full bg-ink-fg-3/40" />
            <span className="h-1.5 w-1.5 rounded-full bg-ink-fg-3/40" />
            <span className="h-1.5 w-1.5 rounded-full bg-ink-fg-3/40" />
            {presence === 'focus' ? (
              <span className="ml-2 text-micro text-ink-fg-2">会议中</span>
            ) : presence === 'idle' ? (
              <span className="ml-2 text-micro text-ink-fg-3">空闲</span>
            ) : presence === 'sharing' ? (
              <span className="ml-2 text-micro text-ink-fg-3">正在共享这个窗口</span>
            ) : (
              <span className="ml-2 text-micro text-ink-fg-3">离开</span>
            )}
          </div>
          <div className="space-y-1.5 p-2.5">
            <span className="block h-1.5 w-2/3 rounded-full bg-ink-fg-3/30" />
            <span className="block h-1.5 w-5/6 rounded-full bg-ink-fg-3/20" />
            <span className="block h-1.5 w-1/2 rounded-full bg-ink-fg-3/20" />
          </div>
          {presence === 'dnd' ? (
            <span className="absolute inset-0 rounded-[6px] bg-ink-0/40" />
          ) : null}
        </div>

        {/* 通知横幅 */}
        <AnimatePresence>
          {outcome.banner ? (
            <motion.div
              key={outcome.banner}
              data-testid="banner"
              initial={enter(-10)}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, transition: m.fade }}
              transition={t}
              className="absolute right-2 top-[28px] z-20 w-[176px] rounded-[8px] border border-ink-border/60 bg-ink-3 p-2 shadow-[0_6px_16px_-6px_rgb(0_0_0/0.45)] dark:bg-ink-4"
            >
              {outcome.banner === 'full' ? (
                <>
                  <p className="truncate text-micro font-medium text-ink-fg">
                    按草稿在 Teams 回复苏蔓吗
                  </p>
                  <p className="mt-0.5 truncate text-micro text-ink-fg-2">
                    找到了方案文档 v3，草稿已写好
                  </p>
                </>
              ) : (
                <>
                  <p className="text-micro font-medium text-ink-fg">有一件事需要我</p>
                  <span className="mt-1 block h-1.5 w-3/4 rounded-full bg-ink-fg-3/30" />
                  <p className="mt-1 text-micro text-ink-fg-3">内容已隐藏</p>
                </>
              )}
            </motion.div>
          ) : null}
        </AnimatePresence>

        {/* 迷你窗 */}
        <AnimatePresence>
          {outcome.mini ? (
            <motion.div
              key="mini"
              data-testid="mini"
              initial={enter(10)}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, transition: m.fade }}
              transition={t}
              className="absolute bottom-2 right-2 z-20 flex w-[150px] items-center gap-2 rounded-[8px] border border-ink-border/60 bg-ink-3 px-2 py-1.5 shadow-[0_6px_16px_-6px_rgb(0_0_0/0.45)] dark:bg-ink-4"
            >
              <AssistantMark
                state="waiting"
                size={16}
                className="[--am-cutout:rgb(var(--ink-3))] dark:[--am-cutout:rgb(var(--ink-4))]"
              />
              <span className="truncate text-micro text-ink-fg">1 件事需要我</span>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>

      {/* 时间线：这条消息落在哪一拍 */}
      <div className="mt-3 grid grid-cols-5" data-testid="timeline" data-slot={hidden ? -1 : slot}>
        {TIMELINE.map((s, i) => (
          <div key={s.id} className="relative flex flex-col items-center">
            <div className="relative flex h-5 w-full items-center justify-center">
              <span className="absolute inset-x-0 top-1/2 h-px bg-ink-border/60" />
              <span
                className={cn(
                  'relative h-1.5 w-1.5 rounded-full',
                  i === slot && !hidden ? 'bg-coral' : 'bg-ink-border'
                )}
              />
              {i === slot && !hidden ? (
                <motion.span
                  layoutId="rh-delivery-marker"
                  transition={m.reduced ? m.instant : m.spring('swap')}
                  className="absolute inset-0 m-auto h-4 w-4 rounded-full ring-2 ring-coral/60"
                />
              ) : null}
            </div>
            <span
              className={cn(
                'mt-0.5 text-center text-micro leading-[13px]',
                i === slot && !hidden ? 'font-medium text-ink-fg' : 'text-ink-fg-3'
              )}
            >
              {s.label}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

// ── 整节 ─────────────────────────────────────────────────────────────

export function DeliverySection(): React.JSX.Element {
  const m = useLabMotion()
  const { dailyBudget } = useKnobs(knobs)
  const [urgency, setUrgency] = useState<Urgency>('now')
  const [presence, setPresence] = useState<Presence>('idle')
  const [used, setUsed] = useState(0)
  const [merged, setMerged] = useState(0)
  const [badge, setBadge] = useState(0)
  const [log, setLog] = useState<LogEntry[]>([])
  const [batch, setBatch] = useState(0)
  const [nextId, setNextId] = useState(1)

  const budget = Math.round(dailyBudget)
  const { outcome, overBudget } = resolveOutcome(urgency, presence, used, budget)
  const base = OUTCOMES[urgency][presence]

  const send = (count: number): void => {
    let u = used
    let mg = merged
    let bd = badge
    const entries: LogEntry[] = []
    let id = nextId
    for (let i = 0; i < count; i++) {
      const r = resolveOutcome(urgency, presence, u, budget)
      if (r.outcome.counts) u += 1
      if (r.overBudget || ['next-check', 'next-briefing', 'morning'].includes(r.outcome.when))
        mg += 1
      if (r.outcome.tray === 'badge') bd += 1
      entries.unshift({ id: id++, urgency, presence, outcome: r.outcome, over: r.overBudget })
    }
    setUsed(u)
    setMerged(mg)
    setBadge(bd)
    setNextId(id)
    setBatch((b) => b + 1)
    setLog((l) => [...entries, ...l].slice(0, 5))
  }
  const resetBudget = (): void => {
    setUsed(0)
    setMerged(0)
    setBadge(0)
    setLog([])
  }

  return (
    <Section
      id="delivery"
      title="送达表"
      desc="紧急程度加在场状态，决定这条消息怎样送达；每天的主动通知有上限。"
      actions={
        <>
          <PressButton onClick={() => send(1)} data-act="send-1">
            发一条
          </PressButton>
          <PressButton onClick={() => send(7)} data-act="send-7">
            连发 7 条
          </PressButton>
          <PressButton tone="quiet" onClick={resetBudget} data-act="budget-reset">
            重置预算
          </PressButton>
        </>
      }
    >
      <Well>
        {/* 表：行头和列头可点，格子可点 */}
        <div
          role="group"
          aria-label="送达表"
          className="grid grid-cols-[68px_repeat(4,minmax(0,1fr))] gap-1"
          data-testid="matrix"
        >
          <span />
          {PRESENCES.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPresence(p.id)}
              data-col={p.id}
              className={cn(
                'rh-focus rounded-[6px] px-1 py-1 text-center text-micro transition-colors duration-fast',
                presence === p.id ? 'font-medium text-ink-fg' : 'text-ink-fg-3 hover:text-ink-fg-1'
              )}
            >
              {p.label}
            </button>
          ))}
          {URGENCIES.map((u) => (
            <Row
              key={u.id}
              urgency={u.id}
              label={u.label}
              urgencyOn={urgency === u.id}
              presence={presence}
              urgencyId={urgency}
              onPick={(uu, pp) => {
                setUrgency(uu)
                setPresence(pp)
              }}
              onRow={() => setUrgency(u.id)}
            />
          ))}
        </div>

        <div className="mt-4 grid grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] gap-5">
          <div className="min-w-0">
            <p className="text-micro text-ink-fg-3">
              {urgencyLabel(urgency)} · {presenceLabel(presence)}
            </p>
            <p className="mt-1 text-body font-medium text-ink-fg" data-testid="result">
              {outcome.text}
            </p>
            <p className="mt-0.5 text-meta text-ink-fg-2" data-testid="result-when">
              {WHEN_TEXT[outcome.when]}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {overBudget ? (
                <Chip tone="warn">今天的预算用完了 · 原本是「{base.text}」</Chip>
              ) : base.counts ? (
                <Chip tone="accent">计入打扰预算</Chip>
              ) : (
                <Chip>不计入打扰预算</Chip>
              )}
            </div>

            <div className="mt-4">
              <div className="flex items-baseline justify-between text-micro text-ink-fg-3">
                <span>今日打扰预算</span>
                <span className="text-ink-fg-1">
                  已用 <CountSwap value={used} /> / {budget}
                </span>
              </div>
              <div className="mt-1.5 flex gap-1" data-testid="budget" data-used={used}>
                {Array.from({ length: budget }, (_, i) => (
                  <span
                    key={i}
                    className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-ink-4/70"
                  >
                    <motion.span
                      className="absolute inset-0 rounded-full bg-coral"
                      initial={false}
                      animate={{ opacity: i < used ? 1 : 0 }}
                      transition={m.reduced ? m.instant : m.tween('arm')}
                    />
                  </span>
                ))}
              </div>
              <p className="mt-1.5 text-micro text-ink-fg-3">
                并入简报或查看{' '}
                <span className="text-ink-fg-1">
                  <CountSwap value={merged} />
                </span>{' '}
                条
              </p>
            </div>

            <div className="mt-3 space-y-1" key={batch} data-testid="log">
              {log.map((e, i) => (
                <StaggerItem
                  key={e.id}
                  index={i}
                  layout="position"
                  className="flex items-center gap-2 text-micro"
                >
                  <span className="w-[22px] shrink-0 text-right font-mono tabular-nums text-ink-fg-3">
                    {e.id}
                  </span>
                  <span className="shrink-0 text-ink-fg-2">
                    {urgencyLabel(e.urgency)} · {presenceLabel(e.presence)}
                  </span>
                  <span
                    className={cn(
                      'min-w-0 flex-1 truncate',
                      e.over ? 'text-warn' : 'text-ink-fg-1'
                    )}
                  >
                    {e.over ? '并入下一次简报（超出预算）' : e.outcome.text}
                  </span>
                </StaggerItem>
              ))}
            </div>
          </div>

          <Schematic outcome={outcome} presence={presence} badge={Math.max(1, badge)} />
        </div>
      </Well>
    </Section>
  )
}

function Row({
  urgency,
  label,
  urgencyOn,
  presence,
  urgencyId,
  onPick,
  onRow
}: {
  urgency: Urgency
  label: string
  urgencyOn: boolean
  presence: Presence
  urgencyId: Urgency
  onPick: (u: Urgency, p: Presence) => void
  onRow: () => void
}): React.JSX.Element {
  return (
    <>
      <button
        type="button"
        onClick={onRow}
        data-row={urgency}
        className={cn(
          'rh-focus flex items-center rounded-[6px] px-1 text-left text-meta transition-colors duration-fast',
          urgencyOn ? 'font-medium text-ink-fg' : 'text-ink-fg-3 hover:text-ink-fg-1'
        )}
      >
        {label}
      </button>
      {PRESENCES.map((p) => {
        const on = urgencyId === urgency && presence === p.id
        const o = OUTCOMES[urgency][p.id]
        return (
          <button
            key={p.id}
            type="button"
            aria-pressed={on}
            data-cell={`${urgency}:${p.id}`}
            onClick={() => onPick(urgency, p.id)}
            className={cn(
              'rh-focus min-h-[52px] rounded-[var(--r-ctl)] border px-1.5 py-1.5 text-left text-micro leading-[15px] transition-colors duration-fast',
              on
                ? 'border-coral/70 bg-coral/10 text-ink-fg'
                : 'border-ink-border/40 bg-ink-3 text-ink-fg-2 hover:border-ink-border dark:bg-ink-2'
            )}
          >
            {o.text}
          </button>
        )
      })}
    </>
  )
}
