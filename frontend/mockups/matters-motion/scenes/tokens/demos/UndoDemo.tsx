// undo：作答第 5 拍的撤销倒计时。进度条是一次性 CSS 动画（时长 undo.duration），
// 秒数由定时器编排（useLabSequence 的 wait，自动按慢放换算）。
// 窗口期内点「撤销」或按 Z：什么都没有发生。
// 减少动效：保留数字倒计时，去掉进度条动画。

import { useEffect, useState } from 'react'

import { useLabMotion, useLabSequence, useStageKeydown } from '../../../lab'

type Phase = 'counting' | 'sent' | 'undone'

export function UndoDemo({ playKey }: { playKey: number }): React.JSX.Element {
  const m = useLabMotion()
  const seq = useLabSequence()
  const total = m.tokens.undo.duration
  const [left, setLeft] = useState(Math.ceil(total / 1000))
  const [phase, setPhase] = useState<Phase>('counting')

  useEffect(() => {
    seq.run(async ({ wait }) => {
      setPhase('counting')
      let remaining = total
      setLeft(Math.ceil(remaining / 1000))
      while (remaining > 0) {
        // 先走掉不足一秒的零头，之后每秒一跳
        const step = remaining % 1000 || 1000
        await wait(step)
        remaining -= step
        setLeft(Math.ceil(remaining / 1000))
      }
      setPhase('sent')
    })
  }, [playKey, seq, total])

  const undo = (): void => {
    if (phase !== 'counting') return
    seq.cancel()
    setPhase('undone')
  }
  useStageKeydown((e) => {
    if (e.key === 'z' || e.key === 'Z') undo()
  })

  return (
    <div className="w-full max-w-[300px]">
      <div className="relative overflow-hidden rounded-[var(--r-ctl)] border border-ink-border/60 bg-ink-3">
        <div className="flex h-9 items-center gap-2 px-3 text-meta">
          {phase === 'counting' ? (
            <>
              <span className="text-ink-fg">已排队</span>
              <span className="text-ink-fg-3">·</span>
              <span className="tabular-nums text-ink-fg-2">{left} 秒后发送</span>
              <span className="flex-1" />
              <button
                type="button"
                onClick={undo}
                className="font-medium text-coral hover:underline"
              >
                撤销
              </button>
            </>
          ) : phase === 'sent' ? (
            <span className="text-ink-fg-2">已发送给林若溪</span>
          ) : (
            <span className="text-ink-fg-2">已撤销，什么都没有发生</span>
          )}
        </div>
        {phase === 'counting' && !m.reduced ? (
          <div
            key={playKey}
            className="tk-undo-bar absolute inset-x-0 bottom-0 h-[2px] bg-coral"
            aria-hidden
          />
        ) : null}
      </div>
      <p className="mt-2 text-micro text-ink-fg-3">按 Z 或点「撤销」</p>
    </div>
  )
}
