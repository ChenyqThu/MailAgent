// 作答第 5 拍「可撤销」：对外动作确认后先排队，倒计时条上写明「已排队 · 5 秒后发送 · 撤销」。
// 窗口期内撤销，什么都没有发生；批量发送时窗口过后逐封发送，条上换成「停止其余」，
// 停下后写清楚哪几封已发、哪几封没发。进度条是一次性 CSS 动画（undo 令牌，线性），
// 数字由状态机每秒一跳。减少动效：保留数字倒计时，去掉进度条动画。

import { AnimatePresence, motion } from 'motion/react'
import { Check, CircleSlash, Clock, Square, Undo2 } from 'lucide-react'

import { cn } from '@shared/lib/cn'

import { useLabMotion } from '../../lab'
import { describeDrafts } from './model'
import type { DeckStore, PendingSend } from './store'
import { useDeckState } from './useDeck'
import './deck.css'

export interface UndoBarProps {
  pending: PendingSend
  density?: 'full' | 'compact'
  /** 撤销（窗口期内） */
  onUndo?(): void
  /** 停止其余（逐封发送中） */
  onStop?(): void
  /** 是否显示 Z 的按键提示（最近一次排队才显示） */
  showKey?: boolean
}

function who(drafts: PendingSend['drafts']): string {
  return drafts.flatMap((d) => d.to).join('、')
}

export function UndoBar({
  pending: p,
  density = 'full',
  onUndo,
  onStop,
  showKey = false
}: UndoBarProps): React.JSX.Element {
  const m = useLabMotion()
  const compact = density === 'compact'
  const batch = p.drafts.length > 1
  const left = Math.ceil(p.leftMs / 1000)
  const sent = p.drafts.filter((d) => p.sent.includes(d.id))
  const unsent = p.drafts.filter((d) => !p.sent.includes(d.id))
  const what = describeDrafts(p.drafts)

  let icon: React.ReactNode
  let text: React.ReactNode
  let action: React.ReactNode = null
  switch (p.phase) {
    case 'window':
      icon = <Clock size={13} className="text-coral" />
      text = (
        <>
          <span className="font-medium text-ink-fg">已排队</span>
          <span className="text-ink-fg-3"> · </span>
          <span className="tabular-nums text-ink-fg-1">
            {left} 秒后{batch ? '开始逐封发送' : '发送'}
          </span>
          {!compact ? (
            <>
              <span className="text-ink-fg-3"> · </span>
              <span className="text-ink-fg-2">{what}</span>
            </>
          ) : null}
        </>
      )
      action = (
        <button
          type="button"
          onClick={onUndo}
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[6px] px-2 font-medium text-coral hover:bg-coral/10"
        >
          <Undo2 size={12} />
          撤销
          {showKey ? (
            <kbd className="ml-0.5 rounded-[4px] bg-coral/15 px-1 font-mono text-[10.5px] leading-4">
              Z
            </kbd>
          ) : null}
        </button>
      )
      break
    case 'sending':
      icon = <Clock size={13} className="text-coral" />
      text = (
        <>
          <span className="font-medium text-ink-fg">正在逐封发送</span>
          <span className="text-ink-fg-3"> · </span>
          <span className="tabular-nums text-ink-fg-1">
            已发 {sent.length} / {p.drafts.length}
          </span>
          {unsent[0] ? (
            <>
              <span className="text-ink-fg-3"> · </span>
              <span className="text-ink-fg-2">下一封给{unsent[0].to.join('、')}</span>
            </>
          ) : null}
        </>
      )
      action = (
        <button
          type="button"
          onClick={onStop}
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[6px] px-2 font-medium text-coral hover:bg-coral/10"
        >
          <Square size={10} className="fill-current" />
          停止其余
          {showKey ? (
            <kbd className="ml-0.5 rounded-[4px] bg-coral/15 px-1 font-mono text-[10.5px] leading-4">
              Z
            </kbd>
          ) : null}
        </button>
      )
      break
    case 'sent':
      icon = <Check size={13} className="text-ok" />
      text = (
        <span className="text-ink-fg-1">
          已发送{batch ? ` ${p.drafts.length} 封` : ''}：{batch ? who(p.drafts) : what}
        </span>
      )
      break
    case 'stopped':
      icon = <CircleSlash size={13} className="text-warn" />
      text = (
        <span className="text-ink-fg-1">
          已停止：已发 {sent.length} 封（{who(sent)}），{unsent.length} 封没有发出（{who(unsent)}
          ）， 草稿放回牌堆
        </span>
      )
      break
    case 'undone':
      icon = <Undo2 size={13} className="text-ink-fg-2" />
      text = <span className="text-ink-fg-1">已撤销：什么都没有发出</span>
      break
  }

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-[var(--r-ctl)] border border-ink-border/60 bg-ink-3 shadow-[0_6px_18px_-12px_rgb(0_0_0/0.5)] dark:bg-ink-2',
        compact ? 'text-micro' : 'text-meta'
      )}
      data-pending={p.id}
      data-phase={p.phase}
    >
      <div
        className={cn(
          'flex items-center gap-2',
          compact ? 'min-h-8 px-2.5 py-1' : 'min-h-10 px-3 py-1.5'
        )}
      >
        <span className="shrink-0">{icon}</span>
        <p className="min-w-0 flex-1 leading-5">{text}</p>
        {action}
      </div>

      {/* 批量：逐封的状态，已发和没发一目了然 */}
      {batch && (p.phase === 'sending' || p.phase === 'stopped' || p.phase === 'window') ? (
        <div className={cn('flex flex-wrap gap-1.5 pb-2', compact ? 'px-2.5' : 'px-3 pl-[33px]')}>
          {p.drafts.map((d) => {
            const done = p.sent.includes(d.id)
            const held = p.phase === 'stopped' && !done
            return (
              <span
                key={d.id}
                className={cn(
                  'inline-flex h-5 items-center gap-1 rounded-full border px-1.5 text-micro',
                  done
                    ? 'border-ok/40 text-ok'
                    : held
                      ? 'border-warn/40 text-warn'
                      : 'border-ink-border/50 text-ink-fg-3'
                )}
              >
                {done ? <Check size={10} /> : null}
                {d.to.join('、')}
                <span className="text-ink-fg-3">{done ? '已发' : held ? '没发' : '排队'}</span>
              </span>
            )
          })}
        </div>
      ) : null}

      {p.phase === 'window' && !m.reduced ? (
        <div
          key={p.id}
          aria-hidden
          className="dk-undo-bar absolute inset-x-0 bottom-0 h-[2px] bg-coral"
          style={{ animationDuration: `${m.ms(p.totalMs)}ms` }}
        />
      ) : null}
    </div>
  )
}

export interface UndoTrayProps {
  store: DeckStore
  density?: 'full' | 'compact'
  className?: string
}

/** 牌堆下方的撤销条列表：每一次排队一条，最近的在最下面。 */
export function UndoTray({ store, density = 'full', className }: UndoTrayProps): React.JSX.Element {
  const m = useLabMotion()
  const state = useDeckState(store)
  // Z 只撤销最近一次作答：最近一次正好是这条排队时，才在它上面标 Z
  const lastPendingId = state.history[state.history.length - 1]?.pendingId
  return (
    <div className={cn('flex flex-col gap-1.5', className)} aria-live="polite">
      <AnimatePresence initial={false}>
        {state.pending.map((p) => (
          <motion.div
            key={p.id}
            layout={m.reduced ? false : 'position'}
            initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={m.reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
            transition={m.reduced ? m.fade : m.spring('panel')}
          >
            <UndoBar
              pending={p}
              density={density}
              showKey={p.id === lastPendingId}
              onUndo={() => store.undoPending(p.id)}
              onStop={() => store.stopRest(p.id)}
            />
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  )
}
