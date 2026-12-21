// 步骤下面的小卡：桌面上的电脑操作正在做什么（动作、目标、第几步）和「停止」。
// 字段拼法同置顶浮层（ComputerUseOverlayApp）；浮层本来就在，这里只是把同样的信息放在步骤旁边。
// 入场只动 transform 和 opacity；没有循环动画，不抢焦点。活动结束或不再是桌面表面时自己收起。

import { useEffect, useState } from 'react'
import { motion } from 'motion/react'
import { Square } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { useSharedMotion } from '@shared/agent-activity'
import { COMPUTER_USE_IPC } from '@shared/computerUseOverlayContract'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'
import { tryInvokeIpc } from '@shared/ipc/client'
import { useManagedBrowserUi } from '@shared/state/managed-browser-ui'

export function LiveActivityPeek({ onClose }: { onClose(): void }): React.ReactElement | null {
  const { t } = useTranslation()
  const m = useSharedMotion()
  const microCls = useCjkMonoSwap('text-micro')
  const metaCls = useCjkMonoSwap('text-meta')
  const activity = useManagedBrowserUi((s) => s.activity)
  const [stopping, setStopping] = useState(false)
  const visible = activity.active && activity.surface === 'desktop'

  useEffect(() => {
    if (!visible) onClose()
  }, [visible, onClose])

  if (!visible) return null

  const parts: string[] = []
  if (activity.actionLabel && activity.actionLabel !== 'starting') parts.push(activity.actionLabel)
  if (activity.currentTarget) parts.push(activity.currentTarget)
  if (activity.stepCount > 0) {
    parts.push(t('computerUseOverlay.stepLabel', { step: activity.stepCount }))
  }

  const stop = (): void => {
    if (stopping) return
    setStopping(true)
    void tryInvokeIpc(COMPUTER_USE_IPC.stopActive)
  }

  return (
    <motion.div
      data-live-activity-peek=""
      role="status"
      aria-live="polite"
      className="mt-1.5 flex items-center gap-2 rounded-[var(--r-ctl)] border border-ink-border-soft bg-ink-2 px-2.5 py-1.5"
      initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: -m.tokens.reveal.rise }}
      animate={{ opacity: 1, y: 0 }}
      exit={m.reduced ? { opacity: 0 } : { opacity: 0, y: -m.tokens.reveal.rise }}
      transition={m.reduced ? m.fade : m.tween('reveal')}
    >
      <span className={cn('shrink-0 font-medium text-ink-fg', metaCls)}>
        {t('computerUseOverlay.activeTitle')}
      </span>
      {parts.length > 0 ? (
        <span data-peek-detail="" className={cn('min-w-0 flex-1 truncate text-ink-fg-2', metaCls)}>
          {parts.join(' · ')}
        </span>
      ) : (
        <span className="flex-1" />
      )}
      <button
        type="button"
        data-peek-stop=""
        disabled={stopping}
        onClick={stop}
        className={cn(
          'inline-flex shrink-0 items-center gap-1 rounded-[var(--r-ctl)] px-1.5 py-0.5 font-medium text-coral hover:bg-coral/10 disabled:opacity-60',
          microCls
        )}
      >
        <Square size={10} fill="currentColor" strokeWidth={2} aria-hidden />
        {stopping ? t('computerUseOverlay.stopping') : t('computerUseOverlay.stopTakeover')}
      </button>
      <button
        type="button"
        data-peek-close=""
        onClick={onClose}
        className={cn(
          'shrink-0 rounded-[var(--r-ctl)] px-1 text-ink-fg-3 hover:bg-ink-fg/5 hover:text-ink-fg',
          microCls
        )}
      >
        {t('assistant.task.livePeekClose')}
      </button>
    </motion.div>
  )
}
