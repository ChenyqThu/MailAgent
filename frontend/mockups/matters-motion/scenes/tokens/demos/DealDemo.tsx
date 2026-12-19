// deal：发牌入场。layout 弹簧，每张错开 deal.stagger；只有前 deal.maxStagger 张做入场，其余直接到位。
// 减少动效：全部一起 120 ms 淡入，不错开、不位移。

import { motion } from 'motion/react'

import { cn } from '@shared/lib/cn'

import { useLabMotion } from '../../../lab'

const COUNT = 7

export function DealDemo({ playKey }: { playKey: number }): React.JSX.Element {
  const m = useLabMotion()
  return (
    // key 换掉整组：每次重播都重新入场
    <div key={playKey} className="flex flex-col items-center gap-2">
      <div className="flex gap-1.5">
        {Array.from({ length: COUNT }, (_, i) => {
          const delay = m.dealDelay(i)
          const animated = !m.reduced && delay !== null
          return (
            <motion.div
              key={i}
              initial={m.reduced ? { opacity: 0 } : animated ? { opacity: 0, y: 18 } : false}
              animate={{ opacity: 1, y: 0 }}
              transition={m.reduced ? m.fade : m.deal(i)}
              className={cn(
                'grid h-14 w-10 place-items-center rounded-[var(--r-ctl)] border text-meta tabular-nums',
                animated || m.reduced
                  ? 'border-ink-border/70 bg-ink-3 text-ink-fg'
                  : 'border-dashed border-ink-border bg-transparent text-ink-fg-3'
              )}
            >
              {i + 1}
            </motion.div>
          )
        })}
      </div>
      <div className="flex gap-1.5">
        {Array.from({ length: COUNT }, (_, i) => {
          const delay = m.dealDelay(i)
          return (
            <span
              key={i}
              className="w-10 text-center font-mono text-[10px] leading-3 text-ink-fg-3"
            >
              {m.reduced ? '0' : delay === null ? '到位' : `+${delay}`}
            </span>
          )
        })}
      </div>
    </div>
  )
}
