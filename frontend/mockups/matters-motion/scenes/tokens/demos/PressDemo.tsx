// press：作答第 1 拍。按下的选项缩到 press.scale 再弹回，其余选项压暗。
// 减少动效：不缩放，只有压暗（120 ms 淡变）。

import { useEffect, useState } from 'react'
import { motion } from 'motion/react'

import { cn } from '@shared/lib/cn'

import { useLabMotion, useLabSequence } from '../../../lab'

const OPTIONS = [
  { id: 'send', label: '发送', primary: true },
  { id: 'edit', label: '编辑后发送', primary: false },
  { id: 'no', label: '不发', primary: false }
]

export function PressDemo({ playKey }: { playKey: number }): React.JSX.Element {
  const m = useLabMotion()
  const seq = useLabSequence()
  const [pressed, setPressed] = useState<string | null>(null)

  // 自动演示：按下「发送」，停一下，松开。
  useEffect(() => {
    seq.run(async ({ wait }) => {
      setPressed(null)
      await wait(240)
      setPressed('send')
      await wait(220)
      setPressed(null)
    })
  }, [playKey, seq])

  const t = m.reduced ? m.fade : m.spring('press')

  return (
    <div className="flex items-center gap-2">
      {OPTIONS.map((o) => {
        const isPressed = pressed === o.id
        const dimmed = pressed !== null && !isPressed
        return (
          <motion.button
            key={o.id}
            type="button"
            onPointerDown={() => setPressed(o.id)}
            onPointerUp={() => setPressed(null)}
            onPointerLeave={() => setPressed((p) => (p === o.id ? null : p))}
            animate={{
              scale: isPressed && !m.reduced ? m.tokens.press.scale : 1,
              opacity: dimmed ? 0.45 : 1
            }}
            transition={t}
            className={cn(
              'h-8 rounded-[var(--r-ctl)] px-3.5 text-aux font-medium',
              o.primary ? 'tk-cta' : 'border border-ink-border bg-ink-3 text-ink-fg'
            )}
          >
            {o.label}
          </motion.button>
        )
      })}
    </div>
  )
}
