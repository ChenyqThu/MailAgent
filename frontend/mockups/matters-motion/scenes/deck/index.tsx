// 场景：决策牌堆和作答节拍（spec §6.5、§8.3、§8.4、§8.10）。
// 舞台放牌堆；旁边是场景控制（重置、来一张新卡、让前牌过期、把批量发送卡调到最前、密度）
// 和事件记录，把「排队」「撤销」「已发送」的语义演清楚。
//
// 牌堆的状态机和界面是共享层的（@shared/decisions）；本目录放原型的卡片数据、适配函数和模拟出口，见 api.ts。

import { useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowUpToLine, Hourglass, Plus, RotateCcw } from 'lucide-react'

import { DecisionDeck } from '@shared/decisions'
import {
  type TextCtx,
  describeDraftList,
  noticeText,
  optionLabel,
  useTextCtx
} from '@shared/decisions/deckText'
import { draftsOf } from '@shared/decisions/selectors'
import type { DecisionDeckStore, DeckDensity, DeckEvent } from '@shared/decisions/types'
import { useDeckEvents, useDeckState } from '@shared/decisions/useDeckStore'
import { cn } from '@shared/lib/cn'

import {
  type SceneMeta,
  useFocusStage,
  useKnobs,
  useLabMotion,
  useReplay,
  useStageRef
} from '../../lab'
import { sourceOf, toDecisionModel } from './adapter'
import { ARRIVALS, DECK_CARDS, makeStale, remainderCard } from './data'
import { knobs } from './tokens'
import { useDeck } from './useDeck'

export const meta: SceneMeta = {
  id: 'deck',
  title: '决策牌堆',
  order: 20,
  summary:
    '「需要我」牌堆和作答的五拍：按下、待确认、抛出、补位、可撤销。键盘、拖动都能走完一副牌。',
  tokens: ['throw', 'layout', 'press', 'arm', 'undo', 'swap', 'panel', 'deal'],
  stage: { width: 'fluid', align: 'top' }
}

// ── 事件记录 ──────────────────────────────────────────────────────────────

interface LogLine {
  id: number
  time: string
  text: string
  tone: 'plain' | 'muted' | 'warn' | 'ok'
}

function clock(): string {
  const d = new Date()
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}

function who(list: { to: string[] }[]): string {
  return list.flatMap((d) => d.to).join('、')
}

/** 事件 → 一句人话。返回 null 的不记 */
function describeEvent(
  e: DeckEvent,
  store: DecisionDeckStore,
  ctx: TextCtx
): Omit<LogLine, 'id' | 'time'> | null {
  const st = store.getState()
  switch (e.type) {
    case 'answer': {
      const q = e.entry.card.title
      if (e.role === 'later')
        return { text: `放一边：${q}${e.option.hint ? ` · ${e.option.hint}` : ''}`, tone: 'plain' }
      if (e.rule) return { text: `已生成规则：${e.rule}`, tone: 'ok' }
      if (e.note) return { text: `已交给助手：「${e.note}」 · ${q}`, tone: 'ok' }
      return {
        text: `已作答「${optionLabel(ctx, e.option.label, e.option.id)}」：${q}`,
        tone: 'ok'
      }
    }
    case 'arm':
      return {
        text: `待确认：${describeDraftList(ctx, draftsOf(st, e.entry))}，还没发出`,
        tone: 'warn'
      }
    case 'disarm':
      return {
        text:
          e.reason === 'timeout'
            ? '待确认已退回（几秒内没有确认）：什么都没有发出'
            : '已退出待确认：什么都没有发出',
        tone: 'muted'
      }
    // 撤销窗口多长由模拟出口返回，出口返回（settled）时才知道
    case 'settled': {
      const p = e.pending
      if (!p.outbound || p.phase !== 'window') return null
      const batch = p.drafts.length > 1
      return {
        text: `已排队：${describeDraftList(ctx, p.drafts)}，${Math.ceil(p.totalMs / 1000)} 秒后${batch ? '开始逐封' : ''}发送`,
        tone: 'warn'
      }
    }
    case 'send':
      return {
        text:
          e.total > 1
            ? `已发送：发给${e.draft.to.join('、')}的邮件（${e.index} / ${e.total}）`
            : `已发送：${describeDraftList(ctx, [e.draft])}`,
        tone: 'ok'
      }
    case 'sent':
      return e.pending.drafts.length > 1
        ? { text: `${e.pending.drafts.length} 封全部发出`, tone: 'ok' }
        : null
    case 'stop':
      return {
        text: `已停止其余：已发 ${e.sent.length} 封（${who(e.sent)}），${e.unsent.length} 封没有发出（${who(e.unsent)}），草稿放回牌堆`,
        tone: 'warn'
      }
    case 'undo':
      return e.outbound
        ? {
            text: `已撤销：${describeDraftList(ctx, draftsOf(st, e.entry))}没有发出，什么都没有发生；卡片回到最前`,
            tone: 'plain'
          }
        : {
            text: `已撤销「${optionLabel(ctx, e.item.option.label, e.item.option.id)}」：卡片回到最前`,
            tone: 'plain'
          }
    case 'undo-refused':
      return st.notice ? { text: noticeText(ctx, st.notice), tone: 'muted' } : null
    case 'cycle':
      return { text: `换到前面：${e.to.card.title}`, tone: 'muted' }
    case 'arrive':
      return e.at === 'bottom'
        ? { text: `新卡到来，加在最后：${e.entry.card.title}`, tone: 'plain' }
        : { text: `调到最前：${e.entry.card.title}`, tone: 'plain' }
    case 'stale':
      return {
        text: `过期：${e.entry.card.title}（${e.entry.card.stale?.basis ?? ''}）`,
        tone: 'warn'
      }
    case 'rejudge-start':
      return { text: `让助手重新判断：${e.entry.card.title}`, tone: 'muted' }
    case 'rejudged':
      return e.outcome.kind === 'withdraw'
        ? { text: `已撤下：${e.outcome.reason}`, tone: 'ok' }
        : { text: `已更新：${e.outcome.reason}`, tone: 'ok' }
    case 'edit':
      return e.mode === 'draft' ? { text: `改草稿：${e.entry.card.title}`, tone: 'muted' } : null
    case 'ask':
      return { text: `先问一句：「${e.question}」`, tone: 'muted' }
    case 'reply':
      return { text: `助手回答：${e.reply}`, tone: 'plain' }
    case 'empty':
      return { text: '全部处理完：没有事情在等', tone: 'ok' }
    case 'reset':
      return { text: `重置：${e.queue.length} 张卡`, tone: 'muted' }
    case 'queue':
    case 'commit':
    case 'leave':
    case 'press':
      return null
  }
}

function EventLog({ lines }: { lines: LogLine[] }): React.JSX.Element {
  const m = useLabMotion()
  return (
    <section className="min-w-0 flex-1 basis-[280px]" aria-label="事件记录">
      <h2 className="mb-2 text-micro font-medium text-ink-fg-3">事件记录 · 最新在上</h2>
      <ol className="dk-scroll max-h-[520px] space-y-1 overflow-y-auto pr-1" data-deck-log="">
        <AnimatePresence initial={false}>
          {lines.map((l) => (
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
          <li className="text-meta text-ink-fg-3">还没有操作。按 Enter 选推荐项，或拖动牌面。</li>
        ) : null}
      </ol>
    </section>
  )
}

// ── 场景 ──────────────────────────────────────────────────────────────────

export default function DeckScene(): React.JSX.Element {
  const deck = useDeck({ cards: DECK_CARDS })
  const state = useDeckState(deck)
  const k = useKnobs(knobs)
  const ctx = useTextCtx()
  const focusStage = useFocusStage()
  const stageRef = useStageRef()
  const [density, setDensity] = useState<DeckDensity>('full')
  const [lines, setLines] = useState<LogLine[]>([])
  const lineId = useRef(0)
  const arrival = useRef(0)

  // 调试与自动化：开发时可以在控制台里用 window.__deck 驱动同一套入口
  if (import.meta.env.DEV) (window as unknown as { __deck?: DecisionDeckStore }).__deck = deck

  useDeckEvents(deck, (e) => {
    const line = describeEvent(e, deck, ctx)
    if (line) {
      const next: LogLine = { ...line, id: ++lineId.current, time: clock() }
      setLines((list) => [next, ...list].slice(0, 60))
    }
    // 批量发送停下：没发的几封作为一张新卡回到牌堆底部
    if (e.type === 'stop' && e.unsent.length > 0) {
      const source = sourceOf(e.pending.entry.card)
      if (source)
        deck.append(
          toDecisionModel(
            remainderCard(
              source,
              e.unsent.map((d) => d.id)
            )
          )
        )
    }
  })

  const reset = (): void => {
    arrival.current = 0
    setLines([])
    deck.reset(DECK_CARDS.map(toDecisionModel))
  }
  useReplay(reset)

  const front = state.queue[0]
  const act = (fn: () => void) => (): void => {
    fn()
    focusStage()
  }

  return (
    // 横向裁切：抛出的牌飞出舞台时不撑出横向滚动条。左右各伸进舞台内边距（lab-stage-inner 的 24 px），
    // 让裁切线落在舞台可见边缘上，牌飞到边上时已经淡得差不多了
    <div className="dk-scene -mx-6 min-w-0 overflow-x-clip px-6">
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <button type="button" className="lab-btn" onClick={act(reset)}>
          <RotateCcw size={12} />
          重置
        </button>
        <button
          type="button"
          className="lab-btn"
          data-action="arrive"
          onClick={act(() => {
            const card = ARRIVALS[arrival.current++ % ARRIVALS.length]!
            deck.append(toDecisionModel(card))
          })}
        >
          <Plus size={12} />
          来一张新卡
        </button>
        <button
          type="button"
          className="lab-btn"
          data-action="stale"
          disabled={!front || Boolean(front.card.stale)}
          onClick={act(() => {
            const source = front && !front.card.stale ? sourceOf(front.card) : undefined
            if (front && source) deck.replaceCard(front.key, toDecisionModel(makeStale(source)))
          })}
        >
          <Hourglass size={12} />
          让前牌过期
        </button>
        <button
          type="button"
          className="lab-btn"
          data-action="batch"
          onClick={act(() => {
            const card = DECK_CARDS.find((c) => c.id === 'dc-batch-pilot')!
            deck.promote(card.id, toDecisionModel(card))
          })}
        >
          <ArrowUpToLine size={12} />
          把批量发送卡调到最前
        </button>
        <div className="ml-auto flex items-center gap-1.5">
          <span className="text-micro text-ink-fg-3">密度</span>
          <div role="radiogroup" aria-label="密度" className="lab-seg">
            {(
              [
                ['full', '完整 · 今天页一栏'],
                ['compact', '紧凑 · 托盘弹窗']
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={density === value}
                onClick={act(() => setDensity(value))}
                className={cn('lab-seg-item', density === value && 'lab-seg-item-on')}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <p className="mb-4 text-micro leading-5 text-ink-fg-3">
        先点一下舞台再用键盘：
        <Key>J</Key>
        <Key>K</Key>切换 · <Key>1</Key>到<Key>4</Key>选项 · <Key>↵</Key>
        推荐项（对外动作再按一次才发） · <Key>E</Key>改一下 · <Key>S</Key>放一边 · <Key>Z</Key>撤销
        · <Key>Esc</Key>退出待确认。 也可以拖动牌面：向右作答，向左放一边。
      </p>

      <div className="flex flex-wrap items-start gap-x-8 gap-y-6">
        {density === 'full' ? (
          <DecisionDeck store={deck} density="full" keyboardRoot={stageRef} tuning={k} />
        ) : (
          <div className="shrink-0">
            <p className="mb-1.5 text-micro text-ink-fg-3">
              托盘弹窗 · 368 × 468 · 中部是紧凑版前牌
            </p>
            <div
              className="rounded-[var(--r-pop)] border border-ink-border/60 bg-ink-1 p-3 shadow-[0_18px_40px_-20px_rgb(0_0_0/0.6)]"
              style={{ width: 368, minHeight: 468 }}
            >
              <DecisionDeck store={deck} density="compact" keyboardRoot={stageRef} tuning={k} />
            </div>
          </div>
        )}
        <EventLog lines={lines} />
      </div>
    </div>
  )
}

function Key({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <kbd className="mx-0.5 inline-grid h-4 min-w-4 place-items-center rounded-[4px] bg-ink-fg/[0.07] px-1 font-mono text-[10.5px] leading-none text-ink-fg-1">
      {children}
    </kbd>
  )
}
