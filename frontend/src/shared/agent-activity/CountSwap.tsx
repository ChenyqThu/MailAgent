// 计数跳动：数字变了，旧的滚出去、新的滚进来。变大向上滚，变小向下滚。弹簧取 swap 令牌。
// 只动位移：数字在自己的裁切框里滚，不靠变淡遮边。
// 减少动效：直接换数字，结构上没有第二层。

import { useState } from 'react'
import { AnimatePresence, motion, type Variants } from 'motion/react'

import { cn } from '@shared/lib/cn'

import { useSharedMotion } from './motion-env'

export interface CountSwapProps {
  value: number
  className?: string
}

const ROLL: Variants = {
  enter: (dir: number) => ({ y: dir > 0 ? '100%' : '-100%' }),
  center: { y: '0%' },
  exit: (dir: number) => ({ y: dir > 0 ? '-100%' : '100%' })
}

export function CountSwap({ value, className }: CountSwapProps): React.JSX.Element {
  const m = useSharedMotion()
  // 方向由新值和上一个值比出来；值没变的重渲沿用上一次的方向。
  const [last, setLast] = useState({ value, dir: 1 })
  if (last.value !== value) setLast({ value, dir: value > last.value ? 1 : -1 })

  if (m.reduced) {
    return <span className={cn('tabular-nums', className)}>{value}</span>
  }

  return (
    <span
      // 用 clip-path 裁切而不是 overflow-hidden：后者会把行内盒的基线挪到底边，数字会比旁边的字高出一截。
      className={cn('relative inline-flex tabular-nums [clip-path:inset(0)]', className)}
    >
      <AnimatePresence mode="popLayout" initial={false} custom={last.dir}>
        <motion.span
          key={value}
          custom={last.dir}
          variants={ROLL}
          initial="enter"
          animate="center"
          exit="exit"
          transition={m.spring('swap')}
        >
          {value}
        </motion.span>
      </AnimatePresence>
    </span>
  )
}
