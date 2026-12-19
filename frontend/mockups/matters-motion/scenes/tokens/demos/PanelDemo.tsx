// panel：卡片落定、面板开合。从稍低、稍小处落到位。
// 减少动效：120 ms 淡入，不位移不缩放。

import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'

import { decisionById, formatAgo } from '../../../fixtures'
import { useLabMotion, useLabSequence } from '../../../lab'

const CARD = decisionById('dc-missing-data')!

export function PanelDemo({ playKey }: { playKey: number }): React.JSX.Element {
  const m = useLabMotion()
  const seq = useLabSequence()
  const [open, setOpen] = useState(true)

  // 重播：先收起，再落定一次。
  useEffect(() => {
    seq.run(async ({ wait }) => {
      setOpen(false)
      await wait(260)
      setOpen(true)
    })
  }, [playKey, seq])

  const t = m.reduced ? m.fade : m.spring('panel')
  return (
    <div className="h-[120px] w-full max-w-[300px]">
      <AnimatePresence>
        {open ? (
          <motion.div
            key="card"
            initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: 14, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={m.reduced ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.98 }}
            transition={t}
            className="rounded-[var(--r-card)] border border-ink-border/60 bg-ink-3 p-3 shadow-[0_6px_18px_-8px_rgb(0_0_0/0.35)]"
          >
            <p className="truncate text-micro text-ink-fg-3">
              {CARD.source.matter} · {CARD.source.via} · {formatAgo(CARD.source.minutesAgo)}
            </p>
            <p className="mt-1 text-aux font-medium text-ink-fg">{CARD.question}</p>
            <p className="mt-1 line-clamp-2 text-meta text-ink-fg-2">{CARD.context[0]}</p>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}
