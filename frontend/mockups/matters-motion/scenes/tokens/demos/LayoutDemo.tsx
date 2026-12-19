// layout：列表重排、牌堆补位。motion 的 layout 动画，弹簧取 layout 令牌。
// 减少动效：直接到位。

import { useEffect, useState } from 'react'
import { motion } from 'motion/react'

import { TASKS } from '../../../fixtures'
import { AssistantMark } from '../../../parts/AssistantMark'
import { useLabMotion, useLabSequence } from '../../../lab'

const ROWS = TASKS.slice(0, 4)

export function LayoutDemo({ playKey }: { playKey: number }): React.JSX.Element {
  const m = useLabMotion()
  const seq = useLabSequence()
  const [order, setOrder] = useState(ROWS.map((r) => r.id))

  // 重播：把第一行移到最后，停一下再移一次。
  useEffect(() => {
    seq.run(async ({ wait }) => {
      setOrder(ROWS.map((r) => r.id))
      await wait(400)
      setOrder((o) => [...o.slice(1), o[0]!])
      await wait(1000)
      setOrder((o) => [...o.slice(1), o[0]!])
    })
  }, [playKey, seq])

  const t = m.reduced ? m.instant : m.spring('layout')
  return (
    <ul className="flex w-full max-w-[320px] flex-col gap-1">
      {order.map((id) => {
        const task = ROWS.find((r) => r.id === id)!
        return (
          <motion.li
            key={id}
            layout="position"
            transition={t}
            className="flex h-7 items-center gap-2 rounded-[var(--r-row)] bg-ink-3 px-2"
          >
            <AssistantMark state={task.mark} size={16} />
            <span className="truncate text-meta text-ink-fg">{task.title}</span>
          </motion.li>
        )
      })}
    </ul>
  )
}
