// 对外动作确认之后的撤销条：先排队，倒计时条上写明「已排队 · N 秒后发送 · 撤销」。窗口期内撤销，
// 什么都没有发出；批量发送时窗口过后逐封发送，条上换成「停止其余」，停下后写清楚哪几封已发、
// 哪几封没发。只显示对外动作（outboundPendings），普通作答的撤销窗口不进撤销条。
// 进度条是一次性 CSS 动画（undo 令牌，线性），数字由状态机每秒一跳。减少动效：保留数字倒计时，去掉进度条动画。
// 按钮只调状态机的 undoPending、stopRest；「停止其余」只在 canStopRest 为真时出现。

import { AnimatePresence, motion } from 'motion/react'
import { Check, CircleSlash, Clock, Square, Undo2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { useSharedMotion } from '@shared/agent-activity'
import { Kbd } from '@shared/components/ui/Kbd'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

import { describeDraftList, namesOf, useTextCtx } from './deckText'
import { canStopRest, outboundPendings } from './selectors'
import type { DeckDensity, DeckPending, DecisionDeckStore } from './types'
import { useDeckState } from './useDeckStore'

export interface UndoBarProps {
  pending: DeckPending
  density?: DeckDensity
  /** 能不能停止其余（逐封发送中且有 stopRest 出口） */
  canStop?: boolean
  /** 撤销（窗口期内） */
  onUndo?(): void
  /** 停止其余（逐封发送中） */
  onStop?(): void
  /** 是否显示 Z 的按键提示（最近一次排队才显示） */
  showKey?: boolean
}

const ACTION_CLASS =
  'inline-flex h-6 shrink-0 items-center gap-1 rounded-[6px] px-2 font-medium text-coral hover:bg-coral/10'

export function UndoBar({
  pending: p,
  density = 'full',
  canStop = false,
  onUndo,
  onStop,
  showKey = false
}: UndoBarProps): React.JSX.Element {
  const m = useSharedMotion()
  const { t } = useTranslation()
  const ctx = useTextCtx()
  const micro = useCjkMonoSwap('text-micro')
  const meta = useCjkMonoSwap('text-meta')
  const compact = density === 'compact'
  const batch = p.drafts.length > 1
  const left = Math.ceil(p.leftMs / 1000)
  const sent = p.drafts.filter((d) => p.sent.includes(d.id))
  const unsent = p.drafts.filter((d) => !p.sent.includes(d.id))
  const what = describeDraftList(ctx, p.drafts)
  const who = (list: typeof p.drafts): string =>
    namesOf(
      ctx,
      list.flatMap((d) => d.to)
    )

  let icon: React.ReactNode
  let text: React.ReactNode
  let action: React.ReactNode = null
  switch (p.phase) {
    case 'window':
      icon = <Clock size={13} className="text-coral" />
      text = (
        <>
          <span className="font-medium text-ink-fg">{t('decisions.deck.undo.queued')}</span>
          <span className="text-ink-fg-3"> · </span>
          <span className="tabular-nums text-ink-fg-1">
            {t(batch ? 'decisions.deck.undo.secondsBatch' : 'decisions.deck.undo.secondsSingle', {
              seconds: left
            })}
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
        <button type="button" data-undo-action="undo" onClick={onUndo} className={ACTION_CLASS}>
          <Undo2 size={12} />
          {t('decisions.deck.undo.undo')}
          {showKey ? <Kbd shortcut="decisionsUndo" className="ml-0.5" /> : null}
        </button>
      )
      break
    case 'sending':
      icon = <Clock size={13} className="text-coral" />
      text = (
        <>
          <span className="font-medium text-ink-fg">{t('decisions.deck.undo.sending')}</span>
          <span className="text-ink-fg-3"> · </span>
          <span className="tabular-nums text-ink-fg-1">
            {t('decisions.deck.undo.progress', { sent: sent.length, total: p.drafts.length })}
          </span>
          {unsent[0] ? (
            <>
              <span className="text-ink-fg-3"> · </span>
              <span className="text-ink-fg-2">
                {t('decisions.deck.undo.next', { to: namesOf(ctx, unsent[0].to) })}
              </span>
            </>
          ) : null}
        </>
      )
      if (canStop) {
        action = (
          <button type="button" data-undo-action="stop" onClick={onStop} className={ACTION_CLASS}>
            <Square size={10} className="fill-current" />
            {t('decisions.deck.undo.stopRest')}
          </button>
        )
      }
      break
    case 'sent':
      icon = <Check size={13} className="text-ok" />
      text = (
        <span className="text-ink-fg-1">
          {batch
            ? t('decisions.deck.undo.sentBatch', { count: p.drafts.length, to: who(p.drafts) })
            : t('decisions.deck.undo.sent', { what })}
        </span>
      )
      break
    case 'stopped':
      icon = <CircleSlash size={13} className="text-warn" />
      text = (
        <span className="text-ink-fg-1">
          {t('decisions.deck.undo.stopped', {
            sentCount: sent.length,
            sentTo: who(sent),
            unsentCount: unsent.length,
            unsentTo: who(unsent)
          })}
        </span>
      )
      break
    case 'failed':
      icon = <CircleSlash size={13} className="text-warn" />
      text = (
        <span className="text-ink-fg-1">
          {t('decisions.deck.undo.interrupted', {
            sentCount: sent.length,
            unsentCount: unsent.length
          })}
        </span>
      )
      break
    case 'undone':
      icon = <Undo2 size={13} className="text-ink-fg-2" />
      text = <span className="text-ink-fg-1">{t('decisions.deck.undo.undone')}</span>
      break
    default:
      // committing、done：出口还没给出排队或进度，只说「正在提交 / 已提交」
      icon = <Clock size={13} className="text-ink-fg-2" />
      text = (
        <span className="text-ink-fg-1">
          {t(
            p.phase === 'committing'
              ? 'decisions.deck.undo.committing'
              : 'decisions.deck.undo.committed'
          )}
        </span>
      )
  }

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-[var(--r-ctl)] border border-ink-border/60 bg-ink-3 shadow-[0_6px_18px_-12px_rgb(0_0_0/0.5)] dark:bg-ink-2',
        compact ? micro : meta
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
                  'inline-flex h-5 items-center gap-1 rounded-full border px-1.5',
                  micro,
                  done
                    ? 'border-ok/40 text-ok'
                    : held
                      ? 'border-warn/40 text-warn'
                      : 'border-ink-border/50 text-ink-fg-3'
                )}
              >
                {done ? <Check size={10} /> : null}
                {namesOf(ctx, d.to)}
                <span className="text-ink-fg-3">
                  {t(
                    done
                      ? 'decisions.deck.undo.chipSent'
                      : held
                        ? 'decisions.deck.undo.chipHeld'
                        : 'decisions.deck.undo.chipQueued'
                  )}
                </span>
              </span>
            )
          })}
        </div>
      ) : null}

      {p.phase === 'window' && !m.reduced ? (
        <div
          key={p.id}
          aria-hidden
          className="dk-undo-bar absolute inset-x-0 bottom-0 h-[2px] bg-coral/100"
          style={{ animationDuration: `${m.ms(p.totalMs)}ms` }}
        />
      ) : null}
    </div>
  )
}

export interface UndoTrayProps {
  store: DecisionDeckStore
  density?: DeckDensity
  className?: string
}

/** 牌堆下方的撤销条列表：每一次对外动作一条，最近的在最下面。 */
export function UndoTray({ store, density = 'full', className }: UndoTrayProps): React.JSX.Element {
  const m = useSharedMotion()
  const state = useDeckState(store)
  // Z 只撤销最近一次作答：最近一次正好是这条排队时，才在它上面标 Z
  const lastPendingId = state.history[state.history.length - 1]?.pendingId
  return (
    <div className={cn('flex flex-col gap-1.5', className)} aria-live="polite" data-undo-tray="">
      <AnimatePresence initial={false}>
        {outboundPendings(state).map((p) => (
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
              canStop={canStopRest(p, store.actions)}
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
