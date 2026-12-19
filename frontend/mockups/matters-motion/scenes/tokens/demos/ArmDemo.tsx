// arm：对外动作的第 2 拍「待确认」。主按钮原地换成「确认发送」，下方一行写明收件人和渠道。
// 再按一次才执行；Esc 或 3 秒不操作退回。曲线 standard，时长 arm.duration。
// 减少动效：直接切换，不位移。

import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'

import { decisionById } from '../../../fixtures'
import { useLabMotion, useLabSequence, useStageKeydown } from '../../../lab'

const CARD = decisionById('dc-reply-lin')!
const DRAFT = CARD.drafts![0]!

type Phase = 'idle' | 'armed' | 'queued'

export function ArmDemo({ playKey }: { playKey: number }): React.JSX.Element {
  const m = useLabMotion()
  const seq = useLabSequence()
  const [phase, setPhase] = useState<Phase>('idle')

  // 自动演示：进入待确认，停一会儿，退回。
  useEffect(() => {
    seq.run(async ({ wait }) => {
      setPhase('idle')
      await wait(500)
      setPhase('armed')
      await wait(1600)
      setPhase('idle')
    })
  }, [playKey, seq])

  const press = (): void => {
    seq.cancel()
    if (phase === 'idle') {
      setPhase('armed')
      seq.after(3000, () => setPhase('idle')) // 几秒不操作就退回
    } else if (phase === 'armed') {
      setPhase('queued')
      seq.after(1400, () => setPhase('idle'))
    }
  }

  useStageKeydown((e) => {
    if (e.key === 'Escape' && phase === 'armed') {
      seq.cancel()
      setPhase('idle')
    }
  })

  const t = m.reduced ? m.instant : m.tween('arm')
  const label = phase === 'idle' ? '发送' : phase === 'armed' ? '确认发送' : '已排队'
  const recipients = `发给 ${DRAFT.to.join('、')}${DRAFT.cc ? ` · 抄送 ${DRAFT.cc.join('、')}` : ''} · ${DRAFT.channel}`

  return (
    <div className="flex w-full max-w-[300px] flex-col items-start gap-2">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={press}
          className="relative h-8 w-[104px] overflow-hidden rounded-[var(--r-ctl)] border border-ink-border bg-ink-3 text-aux font-medium text-ink-fg"
        >
          {/* 待确认时主按钮换成强调色：底色用一层叠加做透明度过渡，不动 background-color */}
          <motion.span
            aria-hidden
            className="tk-cta absolute inset-0"
            initial={false}
            animate={{ opacity: phase === 'armed' ? 1 : 0 }}
            transition={t}
          />
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={label}
              className={`relative block ${phase === 'armed' ? 'text-[rgb(var(--c-cta-fg))]' : ''}`}
              initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={m.reduced ? { opacity: 0 } : { opacity: 0, y: -8 }}
              transition={t}
            >
              {label}
            </motion.span>
          </AnimatePresence>
        </button>
        <span className="text-meta text-ink-fg-3">编辑后发送</span>
      </div>
      <div className="h-4">
        <AnimatePresence initial={false}>
          {phase === 'armed' ? (
            <motion.p
              key="to"
              className="text-micro text-ink-fg-2"
              initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={t}
            >
              {recipients} · Esc 退回
            </motion.p>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  )
}
