// 计数跳动：数字变化时用 swap 弹簧上下滚动。变大向上滚，变小向下滚（旧数字往相反方向出去）。
// 减少动效：直接换数字，不位移不淡变——计数本身照常更新。
//
//   <CountSwap value={3} />
//   <ProgressCount done={3} remaining={2} />   // 已处理 3 · 还剩 2

import { useRef } from 'react'
import { AnimatePresence, motion, type Variants } from 'motion/react'

import { cn } from '@shared/lib/cn'

import { useLabMotion } from '../../lab'

export interface CountSwapProps {
  value: number
  /** 把数字转成文字，缺省 String(value)；例如补零、加单位 */
  format?: (n: number) => string
  className?: string
}

const VARIANTS: Variants = {
  enter: (dir: number) => ({ opacity: 0, y: dir >= 0 ? '85%' : '-85%' }),
  center: { opacity: 1, y: 0 },
  exit: (dir: number) => ({ opacity: 0, y: dir >= 0 ? '-85%' : '85%' })
}

export function CountSwap({ value, format, className }: CountSwapProps): React.JSX.Element {
  const m = useLabMotion()
  const text = format ? format(value) : String(value)

  // 方向在渲染时由「新值与上一次的值」决定；相等时沿用上一次的方向。
  const prev = useRef(value)
  const dir = useRef(1)
  if (value !== prev.current) {
    dir.current = value > prev.current ? 1 : -1
    prev.current = value
  }

  if (m.reduced) {
    return (
      <span className={cn('inline-block align-bottom tabular-nums', className)} data-count={value}>
        {text}
      </span>
    )
  }

  return (
    <span
      // 用 clip-path 裁切而不是 overflow:hidden：后者会把行内盒的基线挪到底边，数字会比旁边的字高出一截
      className={cn('relative inline-flex tabular-nums [clip-path:inset(0)]', className)}
      data-count={value}
    >
      <AnimatePresence mode="popLayout" initial={false} custom={dir.current}>
        <motion.span
          key={text}
          custom={dir.current}
          variants={VARIANTS}
          initial="enter"
          animate="center"
          exit="exit"
          transition={m.spring('swap')}
        >
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  )
}

export interface ProgressCountProps {
  /** 已处理 */
  done: number
  /** 还剩 */
  remaining: number
  className?: string
}

/** 「已处理 3 · 还剩 2」：牌堆顶部的计数。两个数字各自滚动。 */
export function ProgressCount({
  done,
  remaining,
  className
}: ProgressCountProps): React.JSX.Element {
  return (
    <span className={cn('whitespace-nowrap', className)}>
      已处理 <CountSwap value={done} /> · 还剩 <CountSwap value={remaining} />
    </span>
  )
}
