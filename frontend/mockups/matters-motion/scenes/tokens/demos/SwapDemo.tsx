// swap：标记状态切换、文案替换、计数跳动。旧内容上移淡出，新内容上移淡入。
// 减少动效：原地 120 ms 淡入淡出，不位移。

import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'

import { type AssistantState, AssistantMark } from '@shared/agent-activity'

import { useLabMotion, useLabSequence } from '../../../lab'

const BEATS: Array<{ state: AssistantState; label: string; done: number }> = [
  { state: 'running', label: '正在读相关邮件', done: 2 },
  { state: 'drafting', label: '正在写草稿', done: 3 },
  { state: 'waiting', label: '2 件事需要我', done: 4 }
]
const TOTAL = 5

function Num({ value }: { value: number }): React.JSX.Element {
  const m = useLabMotion()
  const t = m.reduced ? m.fade : m.spring('swap')
  return (
    <span className="relative inline-grid overflow-hidden tabular-nums">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={value}
          initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: '70%' }}
          animate={{ opacity: 1, y: 0 }}
          exit={m.reduced ? { opacity: 0 } : { opacity: 0, y: '-70%' }}
          transition={t}
        >
          {value}
        </motion.span>
      </AnimatePresence>
    </span>
  )
}

export function SwapDemo({ playKey }: { playKey: number }): React.JSX.Element {
  const seq = useLabSequence()
  const [i, setI] = useState(0)

  useEffect(() => {
    seq.run(async ({ wait }) => {
      setI(0)
      await wait(700)
      setI(1)
      await wait(1100)
      setI(2)
    })
  }, [playKey, seq])

  const beat = BEATS[i]!
  return (
    <div className="flex w-full max-w-[280px] flex-col gap-3">
      <AssistantMark
        state={beat.state}
        size={22}
        label={beat.label}
        count={beat.state === 'waiting' ? 2 : undefined}
      />
      <div className="flex items-center gap-1 text-meta text-ink-fg-2">
        已处理 <Num value={beat.done} /> · 还剩 <Num value={TOTAL - beat.done} />
      </div>
    </div>
  )
}
