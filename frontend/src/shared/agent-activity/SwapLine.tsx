// 一行会换字的说明：旧句上移淡出、新句上移淡入（设计方案 8.5 任务行）。弹簧取 swap 令牌。
// 减少动效：原地 120 ms 淡入淡出，不位移（契约 4.5.3，按原型现状）。

import { AnimatePresence, motion } from 'motion/react'

import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

import { useSharedMotion } from './motion-env'

export type SwapTone = 'default' | 'strong' | 'warn' | 'fail'

const TONE: Record<SwapTone, string> = {
  default: 'text-ink-fg-2',
  strong: 'text-ink-fg',
  warn: 'text-warn',
  fail: 'text-fail'
}

export interface SwapLineProps {
  text: string
  tone?: SwapTone
  /** 位移距离，缺省 8 px */
  rise?: number
  className?: string
  /** 文字字号类，缺省 text-meta（中文界面自动换成 text-aux） */
  textClassName?: string
  align?: 'left' | 'right'
}

export function SwapLine({
  text,
  tone = 'default',
  rise = 8,
  className,
  textClassName,
  align = 'left'
}: SwapLineProps): React.JSX.Element {
  const m = useSharedMotion()
  const metaCls = useCjkMonoSwap('text-meta')
  const dy = m.reduced ? 0 : rise
  return (
    <span
      className={cn(
        'relative grid min-w-0 overflow-hidden',
        align === 'right' && 'justify-items-end',
        textClassName ?? metaCls,
        className
      )}
      data-swap-line=""
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={text}
          className={cn('block max-w-full truncate', TONE[tone])}
          initial={{ opacity: 0, y: dy }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -dy }}
          transition={m.reduced ? m.fade : m.spring('swap')}
        >
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  )
}
