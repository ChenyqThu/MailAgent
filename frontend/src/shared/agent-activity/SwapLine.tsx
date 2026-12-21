// 一行会换字的说明：旧句上移淡出、新句上移淡入（设计方案 8.5 任务行）。弹簧取 swap 令牌。
// 减少动效：原地 120 ms 淡入淡出，不位移（契约 4.5.3，按原型现状）。
//
// 换层本身是 SwapLayer，SwapLine 和聊天侧工具卡的状态槽（RollSwap）共用这一份。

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

export interface SwapLayerProps {
  /** 槽位身份：值变了才换层，同值重渲不重放 */
  value: string
  children: React.ReactNode
  /** 位移距离：像素数，或相对自身高度的百分比（如 '90%'） */
  rise: number | string
  /**
   * 减少动效时怎么换：
   * - fade：原地淡入淡出，不位移（SwapLine 的做法）
   * - replace：直接替换，不挂 AnimatePresence，结构上没有第二层（工具卡状态槽的做法）
   */
  reducedSwap: 'fade' | 'replace'
  /** 换层那一层的类名 */
  className?: string
  /** 换层那一层的标记属性，测试据此找层 */
  layerData?: Record<`data-${string}`, string>
}

function negate(rise: number | string): number | string {
  return typeof rise === 'number' ? -rise : `-${rise}`
}

/** 同一槽位的内容换层：旧层上移淡出、新层从下方淡入。外层的裁剪盒由使用方给。只动 opacity 和 transform。 */
export function SwapLayer({
  value,
  children,
  rise,
  reducedSwap,
  className,
  layerData
}: SwapLayerProps): React.JSX.Element {
  const m = useSharedMotion()
  if (m.reduced && reducedSwap === 'replace') return <>{children}</>
  const dy = m.reduced ? 0 : rise
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      <motion.span
        key={value}
        {...layerData}
        className={className}
        initial={{ opacity: 0, y: dy }}
        animate={{ opacity: 1, y: typeof dy === 'string' ? '0%' : 0 }}
        exit={{ opacity: 0, y: negate(dy) }}
        transition={m.reduced ? m.fade : m.spring('swap')}
      >
        {children}
      </motion.span>
    </AnimatePresence>
  )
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
  const metaCls = useCjkMonoSwap('text-meta')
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
      <SwapLayer
        value={text}
        rise={rise}
        reducedSwap="fade"
        className={cn('block max-w-full truncate', TONE[tone])}
      >
        {text}
      </SwapLayer>
    </span>
  )
}
